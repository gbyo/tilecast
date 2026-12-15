package installer

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/manifestchanges"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

// Feeds of a version 6 package. A feed is a Data Source provider of the
// package like a declared Data Source contribution, so it takes a row in the
// same ownership table and one identity can never have two owners. The feed
// host owns the dataset behind it.

// feedPathPrefix marks the contribution path of a feed. A path inside a
// package always starts with "./", so the two cannot collide.
const feedPathPrefix = "feed:"

// FeedHost applies the feeds of an activation inside its transaction. The
// plugin service implements it.
type FeedHost interface {
	ActivatePackageFeedsInTx(ctx context.Context, tx pgx.Tx, previous *packagemanifest.Manifest, next packagemanifest.Manifest) ([]manifestchanges.Change, error)
	PackageFeedUseInTx(ctx context.Context, tx pgx.Tx, packageID string, except plugins.FeedUseExcept) (plugins.FeedUse, error)
	RemovePackageFeedsInTx(ctx context.Context, tx pgx.Tx, packageID string) ([]manifestchanges.Change, error)
	AdoptManagedDataSourceInTx(ctx context.Context, tx pgx.Tx, next packagemanifest.Manifest, adoption plugins.ManagedAdoption) ([]manifestchanges.Change, error)
	NotifyFeedChanges(changes []manifestchanges.Change)
}

// WithFeeds sets the feed host. An installer without one refuses a package
// that declares feeds.
func WithFeeds(host FeedHost) Option {
	return func(s *Service) { s.feeds = host }
}

// errNoFeedHost refuses a package with feeds on an installer without one.
var errNoFeedHost = errors.New("this server cannot host package feeds")

// feedContributions derives the ownership rows of a manifest's feeds.
func feedContributions(manifest packagemanifest.Manifest) ([]Contribution, error) {
	out := make([]Contribution, 0, len(manifest.Feeds))
	for _, feed := range manifest.Feeds {
		raw, err := json.Marshal(feed)
		if err != nil {
			return nil, err
		}
		sum := sha256.Sum256(raw)
		out = append(out, Contribution{Kind: packagemanifest.ContributionDataSource, ID: feed.ProviderID(manifest.PackageID),
			Path: feedPathPrefix + feed.ID, Digest: hex.EncodeToString(sum[:])})
	}
	return out, nil
}

// withFeeds checks the derived contributions of a manifest and adds its
// feeds.
func withFeeds(manifest packagemanifest.Manifest, contributions []Contribution) ([]Contribution, error) {
	if err := checkContributions(manifest, contributions); err != nil {
		return nil, err
	}
	feeds, err := feedContributions(manifest)
	if err != nil {
		return nil, err
	}
	taken := map[string]bool{}
	for _, contribution := range contributions {
		if contribution.Kind == packagemanifest.ContributionDataSource {
			taken[contribution.ID] = true
		}
	}
	for _, feed := range feeds {
		if taken[feed.ID] {
			return nil, &CollisionError{Kind: feed.Kind, ID: feed.ID, Owner: "a Data Source of the same package"}
		}
	}
	return append(append([]Contribution{}, contributions...), feeds...), nil
}

// activateFeeds applies the feeds of an activation. action names the blocked
// operation for an InUseError.
func (s *Service) activateFeeds(ctx context.Context, tx pgx.Tx, previous []byte, next packagemanifest.Manifest, action string) ([]manifestchanges.Change, error) {
	if s.feeds == nil {
		if len(next.Feeds) > 0 {
			return nil, errNoFeedHost
		}
		return nil, nil
	}
	var before *packagemanifest.Manifest
	if previous != nil {
		var manifest packagemanifest.Manifest
		if err := json.Unmarshal(previous, &manifest); err != nil {
			return nil, err
		}
		before = &manifest
	}
	changes, err := s.feeds.ActivatePackageFeedsInTx(ctx, tx, before, next)
	var inUse *plugins.FeedsInUseError
	if errors.As(err, &inUse) {
		return nil, &InUseError{PackageID: next.PackageID, Name: next.Name, Action: action, Reason: inUse.Reason, Resources: feedResources(inUse.Use)}
	}
	return changes, err
}

// feedResources are the blockers of content that shows feed records.
func feedResources(use plugins.FeedUse) []InUseResource {
	resources := []InUseResource{}
	if use.Widgets > 0 {
		resources = append(resources, InUseResource{Kind: "feed_widget", Count: use.Widgets,
			Label: pluralize(use.Widgets, "Widget that shows its records", "Widgets that show its records"), Resolution: "delete"})
	}
	if use.Layouts > 0 {
		resources = append(resources, InUseResource{Kind: "feed_layout", Count: use.Layouts,
			Label: pluralize(use.Layouts, "Layout that shows its records", "Layouts that show its records"), Resolution: "delete"})
	}
	return resources
}

// feedBlockers counts the content that shows the feeds of a package and that
// no other removal blocker counts already.
func (s *Service) feedBlockers(ctx context.Context, tx pgx.Tx, packageID string) ([]InUseResource, error) {
	if s.feeds == nil {
		return nil, nil
	}
	widgets, _, err := currentContributionIDs(ctx, tx, packageID)
	if err != nil {
		return nil, err
	}
	except := plugins.FeedUseExcept{Providers: widgets}
	managed, err := managedPresentationOf(ctx, tx, packageID)
	if err != nil {
		return nil, err
	}
	if managed != nil {
		except.Widgets = []uuid.UUID{managed.widget}
	}
	use, err := s.feeds.PackageFeedUseInTx(ctx, tx, packageID, except)
	if err != nil {
		return nil, err
	}
	return feedResources(use), nil
}

// removeFeeds deletes the feeds of a package that is being removed.
func (s *Service) removeFeeds(ctx context.Context, tx pgx.Tx, packageID string) ([]manifestchanges.Change, error) {
	if s.feeds == nil {
		return nil, nil
	}
	return s.feeds.RemovePackageFeedsInTx(ctx, tx, packageID)
}

func (s *Service) notifyFeeds(changes []manifestchanges.Change) {
	if s.feeds != nil && len(changes) > 0 {
		s.feeds.NotifyFeedChanges(changes)
	}
}
