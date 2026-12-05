package plugins

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/tilecast/tilecast/apps/server/internal/manifestchanges"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// Personal data rights (docs/plugin-api-v3.md#personal-data). Retention of
// host-stored personal fields is PurgePersonalData; this file adds the daily
// PurgeExpired call for a plugin's own tables and an Owner's export and
// erasure of one subject.

var (
	ErrPersonalDataInvalid     = errors.New("invalid personal data request")
	ErrPersonalDataUnsupported = errors.New("the plugin declares no personal data subject")
	// ErrPersonalDataHook is a failed PersonalDataHandler call. Nothing
	// the host holds was changed.
	ErrPersonalDataHook = errors.New("the plugin could not handle the personal data request")
)

const (
	personalPurgeInterval = 24 * time.Hour
	auditPersonalExpired  = "plugin.personal_data.expired"
)

// PersonalDataExport is everything the host and the plugin hold for one
// subject.
type PersonalDataExport struct {
	Moderation []PersonalModerationItem `json:"moderation"`
	Feeds      []PersonalFeedRecord     `json:"feeds"`
	Plugin     map[string]any           `json:"plugin,omitempty"`
}

// PersonalModerationItem is one moderation item that names the subject.
type PersonalModerationItem struct {
	Queue       string         `json:"queue"`
	ItemID      string         `json:"itemId"`
	State       string         `json:"state"`
	SubmittedAt time.Time      `json:"submittedAt"`
	Fields      map[string]any `json:"fields"`
}

// PersonalFeedRecord is one feed record that names the subject.
type PersonalFeedRecord struct {
	Feed      string         `json:"feed"`
	RecordID  string         `json:"recordId"`
	Values    map[string]any `json:"values"`
	Overrides map[string]any `json:"overrides,omitempty"`
}

// An override without a separate subject inherits the upstream subject.
// If both stores name different people, do not disclose or erase the
// other person's personal values.
func personalFeedSides(upstream, overrides map[string]any, key, subject string) (bool, bool) {
	up, local := upstream[key], overrides[key]
	return up == subject || (up == nil && local == subject),
		local == subject || (local == nil && up == subject)
}

const personalFeedOverrides = `COALESCE((SELECT jsonb_object_agg(o.field_key,o.value)
	FROM plugin_feed_overrides o WHERE o.dataset_id=r.dataset_id AND o.record_id=r.record_id),'{}'::jsonb)`

const personalFeedMatch = `(r.upstream->$3::text=to_jsonb($4::text) OR EXISTS (
	SELECT 1 FROM plugin_feed_overrides o WHERE o.dataset_id=r.dataset_id AND o.record_id=r.record_id
	AND o.field_key=$3 AND o.value=to_jsonb($4::text)))`

// PersonalDataErased counts what an erasure removed.
type PersonalDataErased struct {
	Moderation int `json:"moderation"`
	Feeds      int `json:"feeds"`
	Plugin     int `json:"plugin"`
}

func (s *Service) personalSubject(pluginID, subject string) (hostedPlugin, *plugin.PersonalSubject, error) {
	hosted, ok := s.hostedPlugin(pluginID)
	if !ok || hosted.manifest.APIVersion < 3 {
		return hostedPlugin{}, nil, ErrNotFound
	}
	declaration := hosted.manifest.PersonalData
	if declaration == nil || declaration.Subject == nil {
		return hostedPlugin{}, nil, ErrPersonalDataUnsupported
	}
	if strings.TrimSpace(subject) == "" || !utf8.ValidString(subject) || utf8.RuneCountInString(subject) > plugin.MaxPersonalSubjectLength {
		return hostedPlugin{}, nil, fmt.Errorf("%w: the subject has 1 to %d characters", ErrPersonalDataInvalid, plugin.MaxPersonalSubjectLength)
	}
	return hosted, declaration.Subject, nil
}

// personalFeeds lists the feeds whose subject field is personal.
func personalFeeds(m plugin.Manifest, key string) []plugin.Feed {
	var out []plugin.Feed
	for _, feed := range m.Feeds {
		for _, field := range feed.Fields {
			if field.Key == key && field.Personal != nil {
				out = append(out, feed)
				break
			}
		}
	}
	return out
}

func personalQueues(m plugin.Manifest, key string) []string {
	var out []string
	for _, queue := range m.Moderation {
		for _, field := range queue.Fields {
			if field.Key == key && field.Personal != nil {
				out = append(out, queue.ID)
				break
			}
		}
	}
	return out
}

// ExportPersonalData returns the subject's moderation items, feed records,
// and the plugin's own data. The audit event records counts, never the
// subject.
func (s *Service) ExportPersonalData(ctx context.Context, pluginID, subject string, userID uuid.UUID) (PersonalDataExport, error) {
	hosted, key, err := s.personalSubject(pluginID, subject)
	if err != nil {
		return PersonalDataExport{}, err
	}
	out := PersonalDataExport{Moderation: []PersonalModerationItem{}, Feeds: []PersonalFeedRecord{}}
	if queues := personalQueues(hosted.manifest, key.Key); len(queues) > 0 {
		rows, err := s.db.Query(ctx, `SELECT queue_id,item_id,state,submitted_at,fields FROM plugin_moderation_items
			WHERE plugin_id=$1 AND queue_id=ANY($2) AND fields->>$3::text=$4 ORDER BY submitted_at,id`, pluginID, queues, key.Key, subject)
		if err != nil {
			return PersonalDataExport{}, err
		}
		out.Moderation, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (PersonalModerationItem, error) {
			var item PersonalModerationItem
			return item, row.Scan(&item.Queue, &item.ItemID, &item.State, &item.SubmittedAt, &item.Fields)
		})
		if err != nil {
			return PersonalDataExport{}, err
		}
	}
	for _, feed := range personalFeeds(hosted.manifest, key.Key) {
		rows, err := s.db.Query(ctx, `SELECT r.record_id,r.upstream,`+personalFeedOverrides+` FROM plugin_feed_records r JOIN plugin_feed_datasets d ON d.id=r.dataset_id
			WHERE d.plugin_id=$1 AND d.feed_id=$2 AND `+personalFeedMatch+` ORDER BY r.dataset_id,r.position`, pluginID, feed.ID, key.Key, subject)
		if err != nil {
			return PersonalDataExport{}, err
		}
		records, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (PersonalFeedRecord, error) {
			record := PersonalFeedRecord{Feed: feed.ID}
			if err := row.Scan(&record.RecordID, &record.Values, &record.Overrides); err != nil {
				return record, err
			}
			up, local := personalFeedSides(record.Values, record.Overrides, key.Key, subject)
			if !up {
				record.Values = map[string]any{}
			}
			if !local {
				record.Overrides = nil
			}
			return record, nil
		})
		if err != nil {
			return PersonalDataExport{}, err
		}
		out.Feeds = append(out.Feeds, records...)
	}
	if handler, ok := hosted.plugin.(plugin.PersonalDataHandler); ok {
		hookCtx, cancel := context.WithTimeout(ctx, plugin.PersonalDataHookTimeout)
		hookCtx, done := s.systemInvocation(hookCtx, pluginID)
		out.Plugin, err = handler.ExportSubject(hookCtx, subject)
		done()
		cancel()
		if err != nil {
			s.logger.Warn("plugin personal data export failed", "plugin", pluginID, "error", err)
			return PersonalDataExport{}, ErrPersonalDataHook
		}
	}
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		return s.auditPluginResource(ctx, tx, "plugin.personal_data.exported", "plugin", pluginID, uuid.Nil, hosted.manifest.Name, userID,
			map[string]any{"moderation": len(out.Moderation), "feeds": len(out.Feeds)})
	})
	return out, err
}

// ErasePersonalData removes the subject's data: a matching moderation item
// loses its content (a pending one is withdrawn), a matching feed record
// loses every personal value until the upstream changes it, and the plugin
// erases its own data. Screens that show a changed feed are invalidated.
func (s *Service) ErasePersonalData(ctx context.Context, pluginID, subject string, userID uuid.UUID) (PersonalDataErased, error) {
	hosted, key, err := s.personalSubject(pluginID, subject)
	if err != nil {
		return PersonalDataErased{}, err
	}
	var out PersonalDataErased
	var changes []manifestchanges.Change
	now := s.clock.Now().UTC()
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if queues := personalQueues(hosted.manifest, key.Key); len(queues) > 0 {
			rows, err := tx.Query(ctx, `UPDATE plugin_moderation_items SET state=CASE WHEN state='pending' THEN 'withdrawn' ELSE state END,
				decided_at=COALESCE(decided_at,$5),fields=NULL,note=NULL,content_purged_at=$5
				WHERE plugin_id=$1 AND queue_id=ANY($2) AND fields->>$3::text=$4 RETURNING id`, pluginID, queues, key.Key, subject, now)
			if err != nil {
				return err
			}
			ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
			if err != nil {
				return err
			}
			if err := purgeModerationMedia(ctx, tx, ids); err != nil {
				return err
			}
			out.Moderation = len(ids)
		}
		for _, feed := range personalFeeds(hosted.manifest, key.Key) {
			// Serialize with publication and override writes before reading
			// either store, using the same dataset-first lock order.
			datasets, err := tx.Query(ctx, `SELECT id FROM plugin_feed_datasets WHERE plugin_id=$1 AND feed_id=$2 ORDER BY id FOR UPDATE`, pluginID, feed.ID)
			if err != nil {
				return err
			}
			if _, err := pgx.CollectRows(datasets, pgx.RowTo[uuid.UUID]); err != nil {
				return err
			}
			type match struct {
				dataset   uuid.UUID
				record    string
				values    map[string]any
				overrides map[string]any
			}
			rows, err := tx.Query(ctx, `SELECT r.dataset_id,r.record_id,r.upstream,`+personalFeedOverrides+` FROM plugin_feed_records r JOIN plugin_feed_datasets d ON d.id=r.dataset_id
				WHERE d.plugin_id=$1 AND d.feed_id=$2 AND `+personalFeedMatch+` ORDER BY r.dataset_id,r.record_id FOR UPDATE OF r`, pluginID, feed.ID, key.Key, subject)
			if err != nil {
				return err
			}
			matches, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (match, error) {
				var item match
				return item, row.Scan(&item.dataset, &item.record, &item.values, &item.overrides)
			})
			if err != nil {
				return err
			}
			touched := map[uuid.UUID]bool{}
			for _, item := range matches {
				up, local := personalFeedSides(item.values, item.overrides, key.Key, subject)
				for _, field := range feed.Fields {
					if field.Personal == nil {
						continue
					}
					if value, ok := item.values[field.Key]; ok && up {
						// The fingerprint keeps an identical republication from
						// restoring the value, as for retention.
						if _, err := tx.Exec(ctx, `UPDATE plugin_feed_records SET upstream=upstream-$3::text,
							purged=purged||jsonb_build_object($3::text,$4::text) WHERE dataset_id=$1 AND record_id=$2`,
							item.dataset, item.record, field.Key, purgedEntry(value)); err != nil {
							return err
						}
					}
					if _, overridden := item.overrides[field.Key]; overridden && local {
						if err := s.removeOverride(ctx, tx, pluginID, feed, item.dataset, item.record, field.Key, "erased", true); err != nil {
							return err
						}
					}
				}
				touched[item.dataset] = true
			}
			out.Feeds += len(matches)
			for dataset := range touched {
				updated, err := s.projectFeedDataset(ctx, tx, dataset, "plugin.feed.personal_erased")
				if err != nil {
					return err
				}
				changes = append(changes, updated...)
			}
		}
		if handler, ok := hosted.plugin.(plugin.PersonalDataHandler); ok {
			hookCtx, cancel := context.WithTimeout(ctx, plugin.PersonalDataHookTimeout)
			hookCtx, done := s.systemInvocation(hookCtx, pluginID)
			count, err := handler.EraseSubject(hookCtx, subject)
			done()
			cancel()
			if err != nil {
				s.logger.Warn("plugin personal data erasure failed", "plugin", pluginID, "error", err)
				return ErrPersonalDataHook
			}
			out.Plugin = count
		}
		return s.auditPluginResource(ctx, tx, "plugin.personal_data.erased", "plugin", pluginID, uuid.Nil, hosted.manifest.Name, userID,
			map[string]any{"moderation": out.Moderation, "feeds": out.Feeds, "plugin": out.Plugin})
	})
	if err != nil {
		return PersonalDataErased{}, err
	}
	s.notifyDataSources(changes)
	return out, nil
}

// purgeModerationMedia removes the images of items whose content is gone.
// Their assets are then unreferenced unless a feed or plugin state names
// them, and the 24-hour discard rule removes them.
func purgeModerationMedia(ctx context.Context, tx pgx.Tx, ids []uuid.UUID) error {
	if len(ids) == 0 {
		return nil
	}
	if _, err := tx.Exec(ctx, `DELETE FROM plugin_moderation_media WHERE item_id=ANY($1)`, ids); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `DELETE FROM plugin_moderation_imports WHERE item_id=ANY($1)`, ids)
	return err
}

// PurgeExpiredPluginData calls PurgeExpired of each installed plugin that
// keeps personal data in its own tables, at most once a day. The audit
// event is the recorded result: the count, or the failure.
func (s *Service) PurgeExpiredPluginData(ctx context.Context) (int, error) {
	installed, _, err := s.installations(ctx)
	if err != nil {
		return 0, err
	}
	now := s.clock.Now().UTC()
	ran := 0
	for _, hosted := range s.hosted {
		handler, ok := hosted.plugin.(plugin.PersonalDataHandler)
		declaration := hosted.manifest.PersonalData
		if !ok || declaration == nil || declaration.RetentionDays == 0 || !installed[hosted.manifest.ID] {
			continue
		}
		var recent bool
		if err := s.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM audit_logs WHERE action=$1 AND resource_type='plugin'
			AND metadata->>'pluginId'=$2 AND created_at>$3)`, auditPersonalExpired, hosted.manifest.ID, now.Add(-personalPurgeInterval)).Scan(&recent); err != nil {
			return ran, err
		}
		if recent {
			continue
		}
		before := now.Add(-time.Duration(declaration.RetentionDays) * 24 * time.Hour)
		hookCtx, cancel := context.WithTimeout(ctx, plugin.PersonalDataHookTimeout)
		hookCtx, done := s.backgroundInvocation(hookCtx, hosted.manifest.ID)
		count, hookErr := handler.PurgeExpired(hookCtx, before)
		done()
		cancel()
		metadata := map[string]any{"before": before, "purged": count}
		if hookErr != nil {
			s.logger.Warn("plugin personal data purge failed", "plugin", hosted.manifest.ID, "error", hookErr)
			metadata = map[string]any{"before": before, "failure": "hook_failed"}
		}
		if err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
			return s.auditPluginResource(ctx, tx, auditPersonalExpired, "plugin", hosted.manifest.ID, uuid.Nil, hosted.manifest.Name, uuid.Nil, metadata)
		}); err != nil {
			return ran, err
		}
		ran++
	}
	return ran, nil
}
