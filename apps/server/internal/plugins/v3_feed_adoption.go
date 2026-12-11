package plugins

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/manifestchanges"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// Adoption of a legacy managed Data Source by a package feed
// (docs/packages.md#legacy-managed-presentations). The feed takes the Data
// Source ID as its dataset ID, so every Widget that binds it keeps working
// without an edit. Only the data changes owner: the legacy Widget and
// Playlist keep their IDs, protection, approvals, assignments, and schedules.

// ManagedAdoption names the legacy Data Source a feed takes over.
type ManagedAdoption struct {
	Feed           string
	DataSourceID   uuid.UUID
	LegacyProvider string
	// UserID is the operator who confirmed the update, uuid.Nil for none.
	UserID uuid.UUID
}

// AdoptionError refuses an adoption. The installation keeps its current
// activation and its legacy content. Reason tells the operator what to do.
type AdoptionError struct {
	Reason string
}

func (e *AdoptionError) Error() string { return e.Reason }

func adoptionRefused(format string, args ...any) error {
	return &AdoptionError{Reason: fmt.Sprintf(format, args...)}
}

// AdoptManagedDataSourceInTx hands a legacy managed Data Source to a feed of
// the package activation next, inside the installer's transaction, which
// holds the activation fence and the installation row:
//
//  1. The Data Source must exist with the declared legacy provider. Each of
//     its fields must be a feed field with the same key and type.
//  2. The Data Source changes its provider to the feed provider and becomes
//     the feed's dataset, with the same ID.
//  3. The last legacy records, normalized through the feed fields, are the
//     first revision. They stay valid for twice the feed's refresh interval,
//     at most the package limit and never past the legacy data's own expiry.
//  4. The projection replaces the legacy payload and invalidates the
//     manifests that show it; the caller notifies them after the commit.
//
// A record that does not normalize refuses the adoption with AdoptionError.
func (s *Service) AdoptManagedDataSourceInTx(ctx context.Context, tx pgx.Tx, next packagemanifest.Manifest, adoption ManagedAdoption) ([]manifestchanges.Change, error) {
	hosted := packageHostedPlugin(next)
	feed, ok := hosted.manifest.FeedByID(adoption.Feed)
	if !ok {
		return nil, adoptionRefused("This version declares no feed %q to take the data.", adoption.Feed)
	}
	var provider, name string
	var configuration []byte
	err := tx.QueryRow(ctx, `SELECT provider,name,configuration FROM data_sources WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, adoption.DataSourceID).
		Scan(&provider, &name, &configuration)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, adoptionRefused("The legacy Data Source no longer exists.")
	}
	if err != nil {
		return nil, err
	}
	if provider != adoption.LegacyProvider {
		return nil, adoptionRefused("The legacy Data Source %q uses %q, not the declared %q.", name, provider, adoption.LegacyProvider)
	}
	changes, err := s.clearUnusedFeedDataset(ctx, tx, next.PackageID, feed, name)
	if err != nil {
		return nil, err
	}
	var payload []byte
	var legacyExpiry *time.Time
	err = tx.QueryRow(ctx, `SELECT cached_payload,cache_expires_at FROM data_source_refresh_states WHERE data_source_id=$1`, adoption.DataSourceID).
		Scan(&payload, &legacyExpiry)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	now := s.clock.Now().UTC()
	records, err := legacyRecords(feed, configuration, payload)
	if err != nil {
		return nil, err
	}
	if legacyExpiry != nil && !legacyExpiry.After(now) {
		// The legacy data has expired already. The feed starts empty rather
		// than make old values valid again.
		records = nil
	}
	canonical, err := s.canonicalRecords(ctx, feed, records)
	if err != nil {
		return nil, adoptionRefused("A record of %q does not fit the feed %q: %v", name, feed.Title, err)
	}
	validUntil := now.Add(min(2*feed.ExpectedRefresh(), packagemanifest.MaxFeedValidity))
	if legacyExpiry != nil && legacyExpiry.Before(validUntil) && legacyExpiry.After(now) {
		validUntil = legacyExpiry.UTC()
	}

	feedConfiguration, _ := json.Marshal(map[string]string{"plugin": next.PackageID, "feed": feed.ID})
	if _, err := tx.Exec(ctx, `UPDATE data_sources SET provider=$2,config_version=1,configuration=$3::jsonb,system_managed=FALSE,updated_at=now() WHERE id=$1`,
		adoption.DataSourceID, feed.ProviderID(next.PackageID), string(feedConfiguration)); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO data_source_refresh_states(data_source_id,next_refresh_at) VALUES($1,now()+interval '100 years')
		ON CONFLICT(data_source_id) DO NOTHING`, adoption.DataSourceID); err != nil {
		return nil, err
	}
	dataset, err := scanFeedDataset(tx.QueryRow(ctx, `INSERT INTO plugin_feed_datasets(id,plugin_id,feed_id,feed_version,instance_id,expected_refresh_seconds,created_at)
		VALUES($1,$2,$3,$4,NULL,$5,$6) RETURNING `+feedDatasetColumns,
		adoption.DataSourceID, next.PackageID, feed.ID, feed.Version, feed.ExpectedRefreshSeconds, now))
	if err != nil {
		return nil, err
	}
	if _, err := s.applyPublication(ctx, tx, hosted, feed, dataset, canonical); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `UPDATE plugin_feed_datasets SET revision=1,published_at=$2,valid_until=$3 WHERE id=$1`,
		dataset.id, now, validUntil); err != nil {
		return nil, err
	}
	projected, err := s.projectFeedDataset(ctx, tx, dataset.id, "package.feed.adopted")
	if err != nil {
		return nil, err
	}
	if err := s.auditFeed(ctx, tx, "package.feed.adopted", next.PackageID, feed, dataset.id, adoption.UserID,
		map[string]any{"records": len(canonical), "legacy_provider": adoption.LegacyProvider}); err != nil {
		return nil, err
	}
	return append(changes, projected...), nil
}

// clearUnusedFeedDataset deletes the dataset a feed already has, so the
// legacy Data Source can take its place. An earlier version 6 activation may
// have created it. Content that shows it refuses the adoption.
func (s *Service) clearUnusedFeedDataset(ctx context.Context, tx pgx.Tx, packageID string, feed plugin.Feed, legacyName string) ([]manifestchanges.Change, error) {
	datasets, err := organizationDatasets(ctx, tx, packageID)
	if err != nil {
		return nil, err
	}
	for _, dataset := range datasets {
		if dataset.feedID != feed.ID {
			continue
		}
		use, err := feedUse(ctx, tx, []uuid.UUID{dataset.id}, FeedUseExcept{})
		if err != nil {
			return nil, err
		}
		if use.Any() {
			return nil, adoptionRefused("Content already shows the feed %q, so it cannot take over %q. Remove that content from the feed first.", feed.Title, legacyName)
		}
		return s.deleteFeedDatasets(ctx, tx, []feedDataset{dataset}, "package.feed.replaced")
	}
	return nil, nil
}

// legacyRecords reads the last records of a legacy Data Source and checks its
// fields against the feed. A manual records configuration holds typed rows;
// any other provider has only its projected payload, whose values are text.
func legacyRecords(feed plugin.Feed, configuration, payload []byte) ([]FeedRecordInput, error) {
	var document plugin.TypedDatasetPayload
	if len(payload) > 0 {
		_ = json.Unmarshal(payload, &document)
	}
	var dataset *plugin.TypedDataset
	for index := range document.Datasets {
		if kind := document.Datasets[index].Kind; kind != "records" {
			// A feed holds records. Moving a single object or a series
			// would replace its values with an empty feed.
			return nil, adoptionRefused("The legacy data is a dataset of kind %q, and the feed %q takes over records only.", kind, feed.Title)
		}
		if dataset == nil {
			dataset = &document.Datasets[index]
		}
	}
	types := map[string]string{}
	if dataset != nil {
		for _, field := range dataset.Fields {
			target, ok := feedField(feed, field.Key)
			if !ok {
				return nil, adoptionRefused("The feed %q has no field %q, which the legacy data has.", feed.Title, field.Key)
			}
			if target.DocumentType() != field.Type {
				return nil, adoptionRefused("The field %q is %s in the legacy data and %s in the feed %q.", field.Key, field.Type, target.DocumentType(), feed.Title)
			}
			types[field.Key] = field.Type
		}
	}
	var stored struct {
		Records []map[string]any `json:"records"`
	}
	if len(configuration) > 0 && json.Unmarshal(configuration, &stored) == nil && stored.Records != nil {
		out := make([]FeedRecordInput, 0, len(stored.Records))
		for index, row := range stored.Records {
			values := map[string]any{}
			for key, value := range row {
				if _, declared := feedField(feed, key); declared {
					values[key] = value
				}
			}
			out = append(out, FeedRecordInput{ID: "legacy-" + strconv.Itoa(index+1), Values: values})
		}
		return out, nil
	}
	if dataset == nil {
		return nil, nil
	}
	out := make([]FeedRecordInput, 0, len(dataset.Records))
	for index, record := range dataset.Records {
		values := map[string]any{}
		for key, text := range record.Values {
			if _, declared := types[key]; declared && text != "" {
				values[key] = legacyValue(types[key], text)
			}
		}
		id := record.ID
		if id == "" {
			id = "legacy-" + strconv.Itoa(index+1)
		}
		out = append(out, FeedRecordInput{ID: id, Values: values})
	}
	return out, nil
}

// legacyValue turns the text of a projected value back into its type. A value
// that does not parse stays text, and normalization refuses it.
func legacyValue(kind, text string) any {
	switch kind {
	case "integer", "number":
		if number, err := strconv.ParseFloat(text, 64); err == nil {
			return number
		}
	case "boolean":
		if value, err := strconv.ParseBool(text); err == nil {
			return value
		}
	}
	return text
}
