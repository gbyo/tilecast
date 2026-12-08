package installer

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/manifestchanges"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

// Adoption of a legacy managed presentation (docs/packages.md#legacy-managed-presentations).
// A version 6 package can declare that one of its feeds takes over the data
// of the presentation an earlier version created through
// managed-presentations.manage@1. The operator confirms it in the update
// review. The update then hands the data to the feed in its own transaction;
// the legacy Widget and Playlist stay read-only with their approvals,
// assignments, and schedules.

// AdoptionTargets checks the screens that show legacy content. The playlist
// service implements it.
type AdoptionTargets interface {
	ScreensWithoutDataExpiryInTx(ctx context.Context, tx pgx.Tx, dataSourceID uuid.UUID) ([]string, error)
}

// WithAdoptionTargets sets the screen check of an adoption. An installer
// without one refuses every adoption.
func WithAdoptionTargets(targets AdoptionTargets) Option {
	return func(s *Service) { s.adoptionTargets = targets }
}

// ErrLegacyAfterAdoption refuses an activation that requests
// managed-presentations.manage@1 after a feed took over the package's
// managed presentation. The service cannot write the adopted presentation.
var ErrLegacyAfterAdoption = errors.New("a feed took over this package's managed presentation, so a version that uses managed-presentations.manage cannot be activated")

// AdoptionRequiredError answers an update that would hand the legacy managed
// presentation to a feed without the operator's confirmation. Nothing changes.
type AdoptionRequiredError struct {
	PackageID string
	Name      string
	Plan      AdoptionPlan
}

func (e *AdoptionRequiredError) Error() string {
	return fmt.Sprintf("Updating %s moves the data of %q to the feed %q. Confirm the move to update.", e.Name, e.Plan.Playlist.Name, e.Plan.FeedTitle)
}

// AdoptionError refuses an adoption the host cannot perform. The package keeps
// its current version and its legacy content. Reason tells the operator what
// to change.
type AdoptionError struct {
	PackageID string
	Name      string
	Reason    string
}

func (e *AdoptionError) Error() string {
	return fmt.Sprintf("%s cannot be updated. %s", e.Name, e.Reason)
}

// AdoptionResource is one row of a legacy managed presentation.
type AdoptionResource struct {
	ID   uuid.UUID `json:"id"`
	Name string    `json:"name"`
}

// AdoptionPlan says what an update moves and what stays. Studio shows it in
// the update review.
type AdoptionPlan struct {
	Feed       string           `json:"feed"`
	FeedTitle  string           `json:"feedTitle"`
	DataSource AdoptionResource `json:"dataSource"`
	Widget     AdoptionResource `json:"widget"`
	Playlist   AdoptionResource `json:"playlist"`
	// Uses counts the places that show the legacy Playlist or Widget:
	// screens, Display Groups, schedules, Layouts, and other Playlists.
	Uses int `json:"uses"`
	// Blocked names the screens that would show the feed and cannot remove
	// its values at their expiry. A plan with any cannot be applied.
	Blocked []string `json:"blocked"`
}

// legacyManaged is the managed presentation row of a package, locked.
type legacyManaged struct {
	packageManaged
	adoptedFeed *string
}

func lockLegacyManaged(ctx context.Context, tx pgx.Tx, packageID string) (*legacyManaged, error) {
	var row legacyManaged
	err := tx.QueryRow(ctx, `SELECT data_source_id,widget_id,playlist_id,adopted_feed_id FROM external_package_managed_presentations
		WHERE organization_id=(SELECT id FROM organization_settings WHERE singleton) AND package_id=$1 FOR UPDATE`, packageID).
		Scan(&row.dataSource, &row.widget, &row.playlist, &row.adoptedFeed)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &row, nil
}

func requestsManagedPresentations(manifest packagemanifest.Manifest) bool {
	return manifest.Capabilities != nil && slices.ContainsFunc(manifest.Capabilities.Services, func(grant packagemanifest.ServiceGrant) bool {
		return grant.ID == packagemanifest.ManagedPresentationService
	})
}

// refuseLegacyAfterAdoption refuses an activation of next when it requests
// managed-presentations.manage@1 and a feed already took over the package's
// managed presentation. The caller holds the installation row.
func refuseLegacyAfterAdoption(ctx context.Context, tx pgx.Tx, next packagemanifest.Manifest) error {
	if !requestsManagedPresentations(next) {
		return nil
	}
	managed, err := lockLegacyManaged(ctx, tx, next.PackageID)
	if err != nil {
		return err
	}
	if managed != nil && managed.adoptedFeed != nil {
		return ErrLegacyAfterAdoption
	}
	return nil
}

// pendingAdoption returns the managed presentation that next declares a
// migration for and that no feed has taken over yet, or nil.
func pendingAdoption(ctx context.Context, tx pgx.Tx, next packagemanifest.Manifest) (*legacyManaged, *packagemanifest.ManagedPresentationMigration, error) {
	if next.Migrations == nil || next.Migrations.ManagedPresentation == nil {
		return nil, nil, nil
	}
	managed, err := lockLegacyManaged(ctx, tx, next.PackageID)
	if err != nil || managed == nil || managed.adoptedFeed != nil {
		return nil, nil, err
	}
	return managed, next.Migrations.ManagedPresentation, nil
}

// adoptionPlan describes the adoption of managed by next.
func (s *Service) adoptionPlan(ctx context.Context, tx pgx.Tx, managed *legacyManaged, migration *packagemanifest.ManagedPresentationMigration, next packagemanifest.Manifest) (AdoptionPlan, error) {
	feed, _ := next.FeedByID(migration.Feed)
	plan := AdoptionPlan{Feed: feed.ID, FeedTitle: feed.Title,
		DataSource: AdoptionResource{ID: managed.dataSource}, Widget: AdoptionResource{ID: managed.widget},
		Playlist: AdoptionResource{ID: managed.playlist}, Blocked: []string{}}
	if err := tx.QueryRow(ctx, `SELECT
		COALESCE((SELECT name FROM data_sources WHERE id=$1),''),
		COALESCE((SELECT name FROM assets WHERE id=$2),''),
		COALESCE((SELECT name FROM playlists WHERE id=$3),'')`, managed.dataSource, managed.widget, managed.playlist).
		Scan(&plan.DataSource.Name, &plan.Widget.Name, &plan.Playlist.Name); err != nil {
		return AdoptionPlan{}, err
	}
	resources, err := removalBlockers(ctx, tx, next.PackageID)
	if err != nil {
		return AdoptionPlan{}, err
	}
	for _, resource := range resources {
		if resource.Kind == "managed_playlist" {
			plan.Uses = resource.Count
		}
	}
	if s.adoptionTargets != nil {
		blocked, err := s.adoptionTargets.ScreensWithoutDataExpiryInTx(ctx, tx, managed.dataSource)
		if err != nil {
			return AdoptionPlan{}, err
		}
		if blocked != nil {
			plan.Blocked = blocked
		}
	}
	return plan, nil
}

// adopt hands the legacy managed presentation of the installation current to
// the feed that next declares, when there is one to hand over. confirmed is
// the operator's confirmation from the update review. The caller holds the
// activation fence and the installation row, and calls adopt before it counts
// the content of dropped contributions: the adopted Data Source no longer
// uses its legacy provider.
func (s *Service) adopt(ctx context.Context, tx pgx.Tx, current *installedRow, next packagemanifest.Manifest, confirmed bool, userID uuid.UUID) ([]manifestchanges.Change, error) {
	managed, migration, err := pendingAdoption(ctx, tx, next)
	if err != nil || managed == nil {
		return nil, err
	}
	refuse := func(format string, args ...any) error {
		return &AdoptionError{PackageID: next.PackageID, Name: next.Name, Reason: fmt.Sprintf(format, args...)}
	}
	if !migration.Applies(current.version) {
		return nil, refuse("Version %s cannot take over the content of the installed version %s. Install a version between them first.", next.PackageVersion, current.version)
	}
	if s.feeds == nil || s.adoptionTargets == nil {
		return nil, errNoFeedHost
	}
	plan, err := s.adoptionPlan(ctx, tx, managed, migration, next)
	if err != nil {
		return nil, err
	}
	if !confirmed {
		return nil, &AdoptionRequiredError{PackageID: next.PackageID, Name: next.Name, Plan: plan}
	}
	if len(plan.Blocked) > 0 {
		return nil, refuse("%s cannot remove the data of %q when it expires. Update the Player or change what the screen shows, then update again.", screenList(plan.Blocked), plan.Playlist.Name)
	}
	changes, err := s.feeds.AdoptManagedDataSourceInTx(ctx, tx, next, plugins.ManagedAdoption{
		Feed: migration.Feed, DataSourceID: managed.dataSource, LegacyProvider: migration.DataSource, UserID: userID})
	var refused *plugins.AdoptionError
	if errors.As(err, &refused) {
		return nil, refuse("%s", refused.Reason)
	}
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `UPDATE external_package_managed_presentations SET adopted_at=now(),adopted_feed_id=$2,adopted_by=$3,updated_at=now()
		WHERE organization_id=(SELECT id FROM organization_settings WHERE singleton) AND package_id=$1`,
		next.PackageID, migration.Feed, nullableUser(userID)); err != nil {
		return nil, err
	}
	return changes, nil
}

// PreviewAdoption describes what an update to next would move, for the update
// review. It changes nothing.
func (s *Service) PreviewAdoption(ctx context.Context, next packagemanifest.Manifest) (*AdoptionPlan, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	managed, migration, err := pendingAdoption(ctx, tx, next)
	if err != nil || managed == nil {
		return nil, err
	}
	plan, err := s.adoptionPlan(ctx, tx, managed, migration, next)
	if err != nil {
		return nil, err
	}
	return &plan, nil
}

func screenList(names []string) string {
	const shown = 3
	if len(names) == 1 {
		return "The screen “" + names[0] + "”"
	}
	quoted := make([]string, 0, shown)
	for _, name := range names[:min(shown, len(names))] {
		quoted = append(quoted, "“"+name+"”")
	}
	list := strings.Join(quoted, ", ")
	if len(names) > shown {
		list += fmt.Sprintf(" and %d more", len(names)-shown)
	}
	return "The screens " + list
}
