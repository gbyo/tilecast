package plugins

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/execution"
	"github.com/tilecast/tilecast/apps/server/internal/manifestchanges"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// Feed activation (docs/plugin-feeds.md#activation). An organization feed is
// one Data Source that exists from the activation of its owner, before any
// publication. For a bundled plugin, activation is installation; for a
// package, it is the installer's activation transaction. Both use
// materializeFeeds, so a Widget can bind a feed before its first publication.

// ErrActivationChanged answers a publication of a package activation that an
// update, a rollback, or a removal replaced.
var ErrActivationChanged = execution.ErrChanged

// FeedUse counts the content that shows a set of feed datasets.
type FeedUse struct {
	Widgets int
	Layouts int
}

// Any reports whether any content shows the datasets.
func (u FeedUse) Any() bool { return u.Widgets > 0 || u.Layouts > 0 }

// FeedUseExcept leaves content out of a count: the Widgets of a package that
// another blocker already counts.
type FeedUseExcept struct {
	Widgets   []uuid.UUID
	Providers []string
}

// feedUse counts the Widgets and Layouts that name one of the datasets. A
// Widget names a Data Source anywhere in its configuration, as manifest
// invalidation reads it; a Layout names one in its draft or a revision.
func feedUse(ctx context.Context, q queryer, datasets []uuid.UUID, except FeedUseExcept) (FeedUse, error) {
	var use FeedUse
	if len(datasets) == 0 {
		return use, nil
	}
	if except.Widgets == nil {
		except.Widgets = []uuid.UUID{}
	}
	if except.Providers == nil {
		except.Providers = []string{}
	}
	err := q.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM widgets w JOIN assets a ON a.id=w.asset_id AND a.deleted_at IS NULL
		 WHERE NOT w.asset_id=ANY($2) AND NOT w.provider=ANY($3)
		   AND EXISTS(SELECT 1 FROM unnest($1::uuid[]) d(id) WHERE w.managed_data_source_id=d.id
		     OR jsonb_path_exists(w.configuration,'$.** ? (@ == $id)',jsonb_build_object('id',d.id::text)))),
		(SELECT count(*) FROM layouts l WHERE l.deleted_at IS NULL AND (
		   EXISTS(SELECT 1 FROM layout_draft_dependencies d WHERE d.layout_id=l.id AND d.dependency_type='data_source' AND d.dependency_id=ANY($1))
		   OR EXISTS(SELECT 1 FROM layout_revisions r JOIN layout_revision_dependencies d ON d.revision_id=r.id
		     WHERE r.layout_id=l.id AND d.dependency_type='data_source' AND d.dependency_id=ANY($1))))`,
		datasets, except.Widgets, except.Providers).Scan(&use.Widgets, &use.Layouts)
	return use, err
}

// organizationDatasets locks the organization datasets of an owner and their
// Data Source rows. Content that binds a Data Source holds a share lock on
// its row until the binding commits, so a count that follows sees it.
func organizationDatasets(ctx context.Context, tx pgx.Tx, owner string) ([]feedDataset, error) {
	rows, err := tx.Query(ctx, `SELECT `+feedDatasetColumns+` FROM plugin_feed_datasets
		WHERE plugin_id=$1 AND instance_id IS NULL ORDER BY feed_id FOR UPDATE`, owner)
	if err != nil {
		return nil, err
	}
	datasets, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (feedDataset, error) { return scanFeedDataset(row) })
	if err != nil {
		return nil, err
	}
	for _, dataset := range datasets {
		if _, err := tx.Exec(ctx, `SELECT 1 FROM data_sources WHERE id=$1 FOR UPDATE`, dataset.id); err != nil {
			return nil, err
		}
	}
	return datasets, nil
}

// materializeFeeds creates the missing organization datasets of an owner and
// projects each one with its fields and no records. It keeps a dataset that
// already exists, with its ID, records, and revision.
func (s *Service) materializeFeeds(ctx context.Context, tx pgx.Tx, hosted hostedPlugin, reason string) ([]manifestchanges.Change, error) {
	var changes []manifestchanges.Change
	for _, feed := range hosted.manifest.Feeds {
		if feed.Dataset != plugin.FeedDatasetOrganization {
			continue
		}
		dataset, created, err := s.ensureFeedDataset(ctx, tx, hosted, feed, nil, "")
		if err != nil {
			return nil, err
		}
		if !created {
			continue
		}
		projected, err := s.projectFeed(ctx, tx, feed, dataset, reason)
		if err != nil {
			return nil, err
		}
		changes = append(changes, projected...)
	}
	return changes, nil
}

// MaterializeInstalledFeeds creates the organization datasets of every
// installed bundled plugin that has none yet: a release that adds a feed to
// an installed plugin, or an installation from before datasets existed at
// activation. The Server runs it at startup.
func (s *Service) MaterializeInstalledFeeds(ctx context.Context) error {
	for _, hosted := range s.hosted {
		if len(hosted.manifest.Feeds) == 0 {
			continue
		}
		var changes []manifestchanges.Change
		err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
			err := lockInstallationRow(ctx, tx, hosted.manifest.ID)
			if errors.Is(err, ErrPluginNotInstalled) {
				return nil
			}
			if err != nil {
				return err
			}
			changes, err = s.materializeFeeds(ctx, tx, hosted, "plugin.feed.activated")
			return err
		})
		if err != nil {
			return fmt.Errorf("plugin %s: feeds: %w", hosted.manifest.ID, err)
		}
		s.notifyDataSources(changes)
	}
	return nil
}

// FeedsInUseError answers an activation that would drop or redefine a feed
// while content shows it. The installation keeps its current activation.
type FeedsInUseError struct {
	Feed string
	// Reason names the change that content cannot follow.
	Reason string
	Use    FeedUse
}

func (e *FeedsInUseError) Error() string { return e.Reason }

// ActivatePackageFeedsInTx applies the feeds of a package activation inside
// the installer's transaction, which holds the activation fence and the
// installation row. previous is the manifest of the activation it replaces,
// nil for a first install.
//
//   - A new feed gets its dataset and its pending Data Source.
//   - A feed that both manifests declare keeps its dataset, its records, and
//     its Data Source ID. A change that removes or retypes a field answers
//     FeedsInUseError while content shows that field; with no such content,
//     the dataset starts over as pending.
//   - A feed that the new manifest drops answers FeedsInUseError while
//     content shows it, and otherwise goes with its Data Source.
//
// The caller notifies the changes after the commit.
func (s *Service) ActivatePackageFeedsInTx(ctx context.Context, tx pgx.Tx, previous *packagemanifest.Manifest, next packagemanifest.Manifest) ([]manifestchanges.Change, error) {
	hosted := packageHostedPlugin(next)
	var before hostedPlugin
	if previous != nil {
		before = packageHostedPlugin(*previous)
	}
	datasets, err := organizationDatasets(ctx, tx, next.PackageID)
	if err != nil {
		return nil, err
	}
	var changes []manifestchanges.Change
	for _, dataset := range datasets {
		feed, declared := hosted.manifest.FeedByID(dataset.feedID)
		if !declared {
			use, err := feedUse(ctx, tx, []uuid.UUID{dataset.id}, FeedUseExcept{})
			if err != nil {
				return nil, err
			}
			if use.Any() {
				return nil, &FeedsInUseError{Feed: dataset.feedID, Use: use,
					Reason: fmt.Sprintf("This version no longer publishes %q, and content shows it.", s.dataSourceName(ctx, tx, dataset.id))}
			}
			removed, err := s.deleteFeedDatasets(ctx, tx, []feedDataset{dataset}, "package.feed.removed")
			if err != nil {
				return nil, err
			}
			changes = append(changes, removed...)
			continue
		}
		old, known := before.manifest.FeedByID(dataset.feedID)
		if known {
			refusal, reset, err := s.feedSchemaChange(ctx, tx, old, feed, dataset)
			if err != nil {
				return nil, err
			}
			if refusal != nil {
				return nil, refusal
			}
			if reset {
				if err := s.resetFeedDataset(ctx, tx, dataset.id); err != nil {
					return nil, err
				}
			}
		}
		// The refresh interval and the projected fields follow the active
		// declaration at once, without waiting for a publication.
		if _, err := tx.Exec(ctx, `UPDATE plugin_feed_datasets SET expected_refresh_seconds=$2,feed_version=$3 WHERE id=$1`,
			dataset.id, feed.ExpectedRefreshSeconds, feed.Version); err != nil {
			return nil, err
		}
		current, err := scanFeedDataset(tx.QueryRow(ctx, `SELECT `+feedDatasetColumns+` FROM plugin_feed_datasets WHERE id=$1`, dataset.id))
		if err != nil {
			return nil, err
		}
		projected, err := s.projectFeed(ctx, tx, feed, current, "package.feed.activated")
		if err != nil {
			return nil, err
		}
		changes = append(changes, projected...)
	}
	created, err := s.materializeFeeds(ctx, tx, hosted, "package.feed.activated")
	if err != nil {
		return nil, err
	}
	return append(changes, created...), nil
}

// NotifyFeedChanges sends the manifest changes of an activation after its
// transaction commits.
func (s *Service) NotifyFeedChanges(changes []manifestchanges.Change) { s.notifyDataSources(changes) }

// feedSchemaChange compares two versions of a feed. Removing or retyping a
// field is a change that existing content may not follow. A new field, a new
// title, and a new bound never are.
func (s *Service) feedSchemaChange(ctx context.Context, tx pgx.Tx, old, next plugin.Feed, dataset feedDataset) (*FeedsInUseError, bool, error) {
	var removed, retyped []string
	for _, field := range old.Fields {
		replacement, ok := feedField(next, field.Key)
		switch {
		case !ok:
			removed = append(removed, field.Key)
		case replacement.DocumentType() != field.DocumentType():
			retyped = append(retyped, field.Key)
		}
	}
	if len(removed) == 0 && len(retyped) == 0 {
		return nil, false, nil
	}
	use, err := feedUse(ctx, tx, []uuid.UUID{dataset.id}, FeedUseExcept{})
	if err != nil || !use.Any() {
		return nil, err == nil, err
	}
	changed := retyped
	if len(changed) == 0 {
		// A removed field matters only to content that names it.
		for _, key := range removed {
			named, err := s.feedFieldNamed(ctx, tx, dataset.id, key)
			if err != nil {
				return nil, false, err
			}
			if named {
				changed = append(changed, key)
			}
		}
		if len(changed) == 0 {
			return nil, false, nil
		}
	}
	return &FeedsInUseError{Feed: next.ID, Use: use, Reason: fmt.Sprintf(
		"This version changes the %s of %q, and content shows it.", fieldList(changed), s.dataSourceName(ctx, tx, dataset.id))}, false, nil
}

func fieldList(keys []string) string {
	if len(keys) == 1 {
		return fmt.Sprintf("field %q", keys[0])
	}
	return fmt.Sprintf("fields %s", strings.Join(keys, ", "))
}

// feedFieldNamed reports whether content that shows a dataset names one of
// its fields: a Widget whose configuration holds the key or whose definition
// requires it, or a Layout whose binding holds it.
func (s *Service) feedFieldNamed(ctx context.Context, tx pgx.Tx, dataset uuid.UUID, key string) (bool, error) {
	var named bool
	err := tx.QueryRow(ctx, `SELECT
		EXISTS(SELECT 1 FROM widgets w JOIN assets a ON a.id=w.asset_id AND a.deleted_at IS NULL
		  WHERE jsonb_path_exists(w.configuration,'$.** ? (@ == $id)',jsonb_build_object('id',$1::text))
		    AND jsonb_path_exists(w.configuration,'$.** ? (@ == $id)',jsonb_build_object('id',$2::text)))
		OR EXISTS(SELECT 1 FROM layouts l WHERE l.deleted_at IS NULL
		  AND EXISTS(SELECT 1 FROM layout_draft_dependencies d WHERE d.layout_id=l.id AND d.dependency_type='data_source' AND d.dependency_id=$1::uuid)
		  AND strpos(l.draft_document::text,to_jsonb($2::text)::text)>0)
		OR EXISTS(SELECT 1 FROM layout_revisions r JOIN layouts l ON l.id=r.layout_id AND l.deleted_at IS NULL
		  JOIN layout_revision_dependencies d ON d.revision_id=r.id AND d.dependency_type='data_source' AND d.dependency_id=$1::uuid
		  WHERE strpos(r.document::text,to_jsonb($2::text)::text)>0)`, dataset.String(), key).Scan(&named)
	if err != nil || named {
		return named, err
	}
	rows, err := tx.Query(ctx, `SELECT DISTINCT w.provider FROM widgets w JOIN assets a ON a.id=w.asset_id AND a.deleted_at IS NULL
		WHERE jsonb_path_exists(w.configuration,'$.** ? (@ == $id)',jsonb_build_object('id',$1::text))`, dataset.String())
	if err != nil {
		return false, err
	}
	providers, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return false, err
	}
	for _, provider := range providers {
		definition, ok := s.catalog().Widget(provider)
		if !ok {
			continue
		}
		for _, field := range definition.ConfigurationSchema.Fields {
			if _, required := field.RequiredFields[key]; required {
				return true, nil
			}
		}
	}
	return false, nil
}

// resetFeedDataset returns a dataset to its pending state. The revision
// still moves forward, so a publisher that read it before the reset conflicts.
func (s *Service) resetFeedDataset(ctx context.Context, tx pgx.Tx, dataset uuid.UUID) error {
	if _, err := tx.Exec(ctx, `DELETE FROM plugin_feed_records WHERE dataset_id=$1`, dataset); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `UPDATE plugin_feed_datasets SET revision=revision+1,published_at=NULL,valid_until=NULL,
		failed_at=NULL,failure_code=NULL,stale_reported_at=NULL,created_at=$2 WHERE id=$1`, dataset, s.clock.Now().UTC())
	return err
}

func (s *Service) dataSourceName(ctx context.Context, q queryer, id uuid.UUID) string {
	var name string
	if err := q.QueryRow(ctx, `SELECT name FROM data_sources WHERE id=$1`, id).Scan(&name); err != nil {
		return id.String()
	}
	return name
}

// deleteFeedDatasets deletes datasets and their host-owned Data Sources. It
// never deletes content that an operator owns; the caller counted none.
func (s *Service) deleteFeedDatasets(ctx context.Context, tx pgx.Tx, datasets []feedDataset, reason string) ([]manifestchanges.Change, error) {
	var changes []manifestchanges.Change
	for _, dataset := range datasets {
		if _, err := tx.Exec(ctx, `DELETE FROM plugin_feed_datasets WHERE id=$1`, dataset.id); err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `UPDATE data_sources SET deleted_at=now(),updated_at=now() WHERE id=$1 AND deleted_at IS NULL`, dataset.id); err != nil {
			return nil, err
		}
		if s.dsInvalidator == nil {
			continue
		}
		changed, err := s.dsInvalidator.DataSourceChangedInTx(ctx, tx, dataset.id, reason)
		if err != nil {
			return nil, err
		}
		changes = append(changes, changed...)
	}
	return changes, nil
}

// PackageFeedUseInTx locks the feed datasets of a package and counts the
// content that shows them. The installer calls it before a removal, with the
// installation row locked.
func (s *Service) PackageFeedUseInTx(ctx context.Context, tx pgx.Tx, packageID string, except FeedUseExcept) (FeedUse, error) {
	datasets, err := organizationDatasets(ctx, tx, packageID)
	if err != nil {
		return FeedUse{}, err
	}
	ids := make([]uuid.UUID, 0, len(datasets))
	for _, dataset := range datasets {
		ids = append(ids, dataset.id)
	}
	return feedUse(ctx, tx, ids, except)
}

// RemovePackageFeedsInTx deletes the feed datasets of a package with its
// installation.
func (s *Service) RemovePackageFeedsInTx(ctx context.Context, tx pgx.Tx, packageID string) ([]manifestchanges.Change, error) {
	if !isPackageID(packageID) {
		return nil, errors.New("plugins: not a package ID")
	}
	datasets, err := organizationDatasets(ctx, tx, packageID)
	if err != nil {
		return nil, err
	}
	return s.deleteFeedDatasets(ctx, tx, datasets, "package.feed.removed")
}

// checkActivation fences a publication of a package: the activation lock, the
// installation row, and the digest and epoch the guest runs under. An update,
// rollback, or removal takes the same locks first, so a guest of a replaced
// activation changes nothing.
func checkActivation(ctx context.Context, tx pgx.Tx, owner string, binding *ActivationBinding) (context.Context, error) {
	if !isPackageID(owner) {
		return ctx, nil
	}
	if binding == nil {
		return ctx, ErrActivationChanged
	}
	ctx, err := execution.Lock(ctx, tx, owner)
	if err != nil {
		return ctx, err
	}
	if err := lockPackageInstallation(ctx, tx, owner); err != nil {
		if errors.Is(err, ErrPluginNotInstalled) {
			return ctx, ErrActivationChanged
		}
		return ctx, err
	}
	_, err = execution.Check(ctx, tx, owner, binding.Digest, binding.Epoch)
	return ctx, err
}

// packageFeeds maps the feed declarations of a package onto the Plugin
// Manifest API 3 shape: organization datasets whose values always come from
// the publication.
func packageFeeds(manifest packagemanifest.Manifest) []plugin.Feed {
	out := make([]plugin.Feed, 0, len(manifest.Feeds))
	for _, declared := range manifest.Feeds {
		feed := plugin.Feed{ID: declared.ID, Version: int(declared.Version), Title: declared.Title, Description: declared.Description,
			Dataset: plugin.FeedDatasetOrganization, ExpectedRefreshSeconds: int(declared.ExpectedRefreshSeconds),
			Fields: make([]plugin.FeedField, 0, len(declared.Fields))}
		for _, field := range declared.Fields {
			feed.Fields = append(feed.Fields, plugin.FeedField{Field: field})
		}
		out = append(out, feed)
	}
	return out
}

// BundledFeedOwner answers the plugin of this release that declares the feed
// behind a Data Source provider. Installed packages answer from the effective
// content catalog instead.
func BundledFeedOwner(provider string) (string, bool) {
	index := slices.IndexFunc(registry, func(definition Definition) bool {
		return slices.ContainsFunc(definition.Feeds, func(feed FeedReview) bool { return feed.Provider == provider })
	})
	if index < 0 {
		return "", false
	}
	return registry[index].ID, true
}
