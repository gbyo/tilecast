package installer

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

// InUseResource is one kind of package-contributed content that still
// exists. Resolution tells Studio what the operator does about it. The
// shape matches the plugin removal-blocker contract so Studio renders
// both the same way.
type InUseResource struct {
	Kind       string `json:"kind"`
	Count      int    `json:"count"`
	Label      string `json:"label"`
	Resolution string `json:"resolution"`
}

// InUseError answers a removal, update, or rollback while contributed
// content still exists. The operation deletes only installation state,
// never the content itself, so any remaining row blocks. Action names
// the blocked operation: "removed", "updated", or "rolled back".
type InUseError struct {
	PackageID string
	Name      string
	Action    string
	// Reason says what the operation would change, when the resources alone
	// do not.
	Reason    string
	Resources []InUseResource
}

func (e *InUseError) Error() string {
	action := e.Action
	if action == "" {
		action = "removed"
	}
	if len(e.Resources) == 0 {
		return e.Name + " cannot be " + action + " while it is in use."
	}
	first := e.Resources[0]
	if e.Reason != "" {
		return fmt.Sprintf("%s cannot be %s while %d %s remain. %s", e.Name, action, first.Count, first.Label, e.Reason)
	}
	return fmt.Sprintf("%s cannot be %s while %d %s remain.", e.Name, action, first.Count, first.Label)
}

// removalBlockers counts persisted content using the package's Widget
// and Data Source contributions. The caller holds the installation row
// lock, so nothing can slip between the count and the delete. Widget
// blockers come first for a deterministic order.
func removalBlockers(ctx context.Context, tx pgx.Tx, packageID string) ([]InUseResource, error) {
	widgets, sources, err := currentContributionIDs(ctx, tx, packageID)
	if err != nil {
		return nil, err
	}
	managed, err := managedPresentationOf(ctx, tx, packageID)
	if err != nil {
		return nil, err
	}
	resources, err := countUsageExcept(ctx, tx, packageID, widgets, sources, managed)
	if err != nil || managed == nil {
		return resources, err
	}
	// Lock the playlist as playlists.Delete does, so the count and the
	// delete below see one state. An assignment row takes a key-share lock
	// on the playlist, so one that is still committing finishes before this
	// count, and the use check of a later one waits for this transaction.
	if _, err := tx.Exec(ctx, `SELECT 1 FROM playlists WHERE id=$1 FOR UPDATE`, managed.playlist); err != nil {
		return nil, err
	}
	// Composition stores the package's existing Widget in a library playlist.
	// Lock the backing asset before counting such references.
	if _, err := tx.Exec(ctx, `SELECT 1 FROM assets WHERE id=$1 FOR UPDATE`, managed.widget); err != nil {
		return nil, err
	}
	uses, err := playlists.UsesInTx(ctx, tx, managed.playlist)
	if err != nil {
		return nil, err
	}
	var widgetUses int
	if err := tx.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM playlists p WHERE p.id<>$2 AND p.deleted_at IS NULL AND
		  (EXISTS(SELECT 1 FROM playlist_items i WHERE i.playlist_id=p.id AND i.asset_id=$1)
		   OR EXISTS(SELECT 1 FROM playlist_draft_items i WHERE i.playlist_id=p.id AND i.asset_id=$1)))+
		(SELECT count(*) FROM layouts l WHERE l.deleted_at IS NULL AND
		  (EXISTS(SELECT 1 FROM layout_draft_dependencies d WHERE d.layout_id=l.id AND d.dependency_type IN ('widget','asset') AND d.dependency_id=$1)
		   OR EXISTS(SELECT 1 FROM layout_revisions r JOIN layout_revision_dependencies d ON d.revision_id=r.id WHERE r.layout_id=l.id AND d.dependency_type IN ('widget','asset') AND d.dependency_id=$1)))+
		(SELECT count(*) FROM presentation_overrides o WHERE o.content_type='asset' AND o.content_id=$1
		  AND o.stopped_at IS NULL AND (o.expires_at IS NULL OR o.expires_at>now()) AND `+playlists.LiveOverrideTargetSQL("o")+`)`, managed.widget, managed.playlist).Scan(&widgetUses); err != nil {
		return nil, err
	}
	uses += widgetUses
	if uses > 0 {
		resources = append(resources, InUseResource{Kind: "managed_playlist", Count: uses,
			Label: pluralize(uses, "use of its playlist", "uses of its playlist"), Resolution: "delete"})
	}
	return resources, nil
}

// packageManaged is the managed presentation a package created through
// managed-presentations.manage@1.
type packageManaged struct {
	dataSource, widget, playlist uuid.UUID
}

func managedPresentationOf(ctx context.Context, tx pgx.Tx, packageID string) (*packageManaged, error) {
	var managed packageManaged
	err := tx.QueryRow(ctx, `SELECT data_source_id,widget_id,playlist_id FROM external_package_managed_presentations
		WHERE organization_id=(SELECT id FROM organization_settings WHERE singleton) AND package_id=$1 FOR UPDATE`, packageID).
		Scan(&managed.dataSource, &managed.widget, &managed.playlist)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &managed, nil
}

// deleteManagedPresentation removes the package's managed presentation with
// the package. Its rows are package-owned and hidden from Studio, so no
// operator could delete them, and a Data Source that names a removed
// package's definition cannot be read. The caller has checked that no
// screen, schedule, Layout, takeover, or override uses the playlist.
func deleteManagedPresentation(ctx context.Context, tx pgx.Tx, packageID string, managed *packageManaged) error {
	if managed == nil {
		return nil
	}
	for _, statement := range []struct {
		sql string
		id  uuid.UUID
	}{
		{`UPDATE playlists SET deleted_at=now(),updated_at=now() WHERE id=$1 AND system_managed AND deleted_at IS NULL`, managed.playlist},
		{`UPDATE assets SET deleted_at=now(),updated_at=now() WHERE id=$1 AND system_managed AND deleted_at IS NULL`, managed.widget},
		{`UPDATE data_sources SET deleted_at=now(),updated_at=now() WHERE id=$1 AND system_managed AND deleted_at IS NULL`, managed.dataSource},
	} {
		if _, err := tx.Exec(ctx, statement.sql, statement.id); err != nil {
			return err
		}
	}
	_, err := tx.Exec(ctx, `DELETE FROM external_package_managed_presentations
		WHERE organization_id=(SELECT id FROM organization_settings WHERE singleton) AND package_id=$1`, packageID)
	return err
}

// droppedInUse counts persisted content using contributions the next
// activation drops or redefines. Updates and rollbacks never strand content:
// dropping an in-use contribution blocks like a removal. So does changing a
// Data Source's definition while saved sources use it, because a source keeps
// its stored configuration and would be read against a contract it no longer
// matches. A digest the database or the snapshot does not know is not compared.
func droppedInUse(ctx context.Context, tx pgx.Tx, packageID string, next []Contribution) ([]InUseResource, error) {
	widgets, sources, err := currentContributionIDs(ctx, tx, packageID)
	if err != nil {
		return nil, err
	}
	stored, err := storedDefinitionDigests(ctx, tx, packageID)
	if err != nil {
		return nil, err
	}
	nextDigests := make(map[string]string, len(next))
	for _, contribution := range next {
		nextDigests[contribution.Kind+"\x00"+contribution.ID] = contribution.Digest
	}
	var droppedWidgets, droppedSources []string
	for _, id := range widgets {
		if _, ok := nextDigests[packagemanifest.ContributionWidget+"\x00"+id]; !ok {
			droppedWidgets = append(droppedWidgets, id)
		}
	}
	for _, id := range sources {
		key := packagemanifest.ContributionDataSource + "\x00" + id
		nextDigest, ok := nextDigests[key]
		if !ok || redefined(stored[key], nextDigest) {
			droppedSources = append(droppedSources, id)
		}
	}
	return countUsage(ctx, tx, packageID, droppedWidgets, droppedSources)
}

// redefined reports a definition change that both sides can prove. An empty
// digest on either side means the definition was never recorded.
func redefined(previous, next string) bool {
	return previous != "" && next != "" && previous != next
}

// storedDefinitionDigests answers the installed definition digest of every
// contribution of one package, keyed by kind and identity.
func storedDefinitionDigests(ctx context.Context, tx pgx.Tx, packageID string) (map[string]string, error) {
	rows, err := tx.Query(ctx, `SELECT kind,contribution_id,definition_digest
		FROM installed_package_contributions WHERE package_id=$1`, packageID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	digests := map[string]string{}
	for rows.Next() {
		var kind, id, digest string
		if err := rows.Scan(&kind, &id, &digest); err != nil {
			return nil, err
		}
		digests[kind+"\x00"+id] = digest
	}
	return digests, rows.Err()
}

// currentContributionIDs lists the packaged Widget and Data Source
// definitions of a package. A feed is not one: its Data Source is host-owned,
// exists without any content, and goes with the package.
func currentContributionIDs(ctx context.Context, tx pgx.Tx, packageID string) (widgets, sources []string, err error) {
	rows, err := tx.Query(ctx, `SELECT kind,contribution_id FROM installed_package_contributions
		WHERE package_id=$1 AND contribution_path NOT LIKE 'feed:%' ORDER BY kind,contribution_id`, packageID)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var kind, id string
		if err := rows.Scan(&kind, &id); err != nil {
			return nil, nil, err
		}
		switch kind {
		case packagemanifest.ContributionWidget:
			widgets = append(widgets, id)
		case packagemanifest.ContributionDataSource:
			sources = append(sources, id)
		}
	}
	return widgets, sources, rows.Err()
}

func countUsage(ctx context.Context, tx pgx.Tx, packageID string, widgets, sources []string) ([]InUseResource, error) {
	return countUsageExcept(ctx, tx, packageID, widgets, sources, nil)
}

// countUsageExcept counts like countUsage but leaves out the package's own
// managed presentation, which removal deletes with the package.
func countUsageExcept(ctx context.Context, tx pgx.Tx, packageID string, widgets, sources []string, managed *packageManaged) ([]InUseResource, error) {
	resources := []InUseResource{}
	ownWidget, ownSource := uuid.Nil, uuid.Nil
	if managed != nil {
		ownWidget, ownSource = managed.widget, managed.dataSource
	}
	if len(widgets) > 0 {
		var count int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM widgets widget
			JOIN assets asset ON asset.id=widget.asset_id AND asset.deleted_at IS NULL
			WHERE widget.provider=ANY($1) AND widget.asset_id<>$2`, widgets, ownWidget).Scan(&count); err != nil {
			return nil, fmt.Errorf("package %s: contributed Widget usage: %w", packageID, err)
		}
		if count > 0 {
			resources = append(resources, InUseResource{Kind: "widget", Count: count, Label: pluralize(count, "Widget", "Widgets"), Resolution: "delete"})
		}
	}
	if len(sources) > 0 {
		var count int
		// A feed dataset is not contributed content, even when its provider
		// has the name of a dropped contribution: an adopted legacy Data
		// Source keeps its provider name when a feed of the same ID takes it.
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM data_sources source WHERE source.provider=ANY($1) AND source.deleted_at IS NULL AND source.id<>$2
			AND NOT EXISTS(SELECT 1 FROM plugin_feed_datasets dataset WHERE dataset.id=source.id AND dataset.plugin_id=$3)`, sources, ownSource, packageID).Scan(&count); err != nil {
			return nil, fmt.Errorf("package %s: contributed Data Source usage: %w", packageID, err)
		}
		if count > 0 {
			resources = append(resources, InUseResource{Kind: "data_source", Count: count, Label: pluralize(count, "Data Source", "Data Sources"), Resolution: "delete"})
		}
	}
	return resources, nil
}

func pluralize(count int, singular, plural string) string {
	if count == 1 {
		return singular
	}
	return plural
}

// LockPackageContribution is the content-creation gate for package-owned
// Widgets and Data Sources. Inside the caller's transaction it share-locks
// the installation row, which Remove, Activate, and Rollback lock for update
// before they count persisted content, and then rechecks the contribution.
// Either the lifecycle change commits first and creation sees the package
// gone, replaced, or without the contribution, or creation commits first and
// the lifecycle change counts the new row as content in use.
//
// An empty digest skips the activation comparison. A non-empty digest must
// still be the installed activation, so a definition resolved from a
// replaced activation is refused.
func (s *Service) LockPackageContribution(ctx context.Context, tx pgx.Tx, packageID, kind, contributionID, digest string) (bool, error) {
	var installed string
	err := tx.QueryRow(ctx, `SELECT digest FROM installed_packages WHERE package_id=$1 FOR SHARE`, packageID).Scan(&installed)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if digest != "" && digest != installed {
		return false, nil
	}
	var present bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM installed_package_contributions
		WHERE package_id=$1 AND kind=$2 AND contribution_id=$3)`, packageID, kind, contributionID).Scan(&present); err != nil {
		return false, err
	}
	return present, nil
}
