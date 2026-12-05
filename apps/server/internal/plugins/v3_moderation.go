package plugins

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/durable"
	"github.com/tilecast/tilecast/apps/server/internal/media"
	"github.com/tilecast/tilecast/apps/server/internal/plugindelivery"
	"github.com/tilecast/tilecast/packages/config-schema/go/configschema"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// Host-owned moderation (docs/plugin-moderation.md). The host stores the
// items of each declared queue, imports their images as private plugin
// assets, and records a decision only after the plugin's hook accepts it. A
// takedown is recorded first: it revokes every asset promoted from the item
// at once, and the delivery engine retries the hook until it succeeds.

// Moderation errors.
var (
	ErrModerationInvalid     = errors.New("invalid moderation request")
	ErrModerationNotFound    = errors.New("moderation item not found")
	ErrModerationQueueFull   = errors.New("moderation queue is full")
	ErrModerationNotPending  = errors.New("moderation item is not pending")
	ErrModerationNotApproved = errors.New("moderation item is not approved")
	ErrModerationNoHook      = errors.New("plugin has no moderation hook")
	errPublicWebhookDisabled = errors.New("public webhook is disabled")
)

func moderationInvalid(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrModerationInvalid, fmt.Sprintf(format, args...))
}

const (
	// moderationHookTimeout is the time limit of a decision hook: the limit
	// of handle_ui_request (wasm.UICallTimeout).
	moderationHookTimeout = 5 * time.Second
	// moderationRecordRetention is how long the host keeps the decision of
	// an item after its content is gone. An approved item with a live
	// promoted asset stays, so it can still be taken down.
	moderationRecordRetention = 90 * 24 * time.Hour
	// moderationReasonTakenDown is the revocation reason of a taken-down
	// item's assets.
	moderationReasonTakenDown = "taken_down"
	moderationReasonRejected  = "rejected"
	// deliveryKindModeration carries a takedown to the plugin's hook.
	deliveryKindModeration = "moderation"
)

var moderationImportQueue = durable.Queue{Table: "plugin_moderation_imports"}

// ModerationReviewer is the person who decides, with the capabilities of
// the live role, which the hook's service calls act with.
type ModerationReviewer struct {
	UserID       uuid.UUID
	Role         string
	Capabilities []string
}

// ModerationDecisionInput is one decision of a Studio request.
type ModerationDecisionInput struct {
	ItemID   string `json:"itemId"`
	Decision string `json:"decision"`
	Note     string `json:"note,omitempty"`
}

// ModerationDecisionResult is the outcome of one decision. Code is empty
// when the host recorded it.
type ModerationDecisionResult struct {
	ItemID string `json:"itemId"`
	State  string `json:"state"`
	Code   string `json:"code,omitempty"`
}

// Stable codes of a decision the host did not record.
const (
	ModerationCodeNotPending = "item_not_pending"
	ModerationCodeNotFound   = "item_not_found"
	ModerationCodeHookFailed = "hook_failed"
)

// ModerationQueueSummary is one queue as Studio lists it.
type ModerationQueueSummary struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Description string `json:"description,omitempty"`
	Reviewer    string `json:"reviewer"`
	Pending     int    `json:"pending"`
	MaxPending  int    `json:"maxPending"`
	// TakedownsPending counts taken-down items whose hook has not yet
	// succeeded.
	TakedownsPending int                  `json:"takedownsPending"`
	Fields           []configschema.Field `json:"fields"`
	HasMedia         bool                 `json:"hasMedia"`
}

// ModerationItemView is one item as Studio shows it. Fields and media are
// empty after the content retention.
type ModerationItemView struct {
	ItemID          string                `json:"itemId"`
	State           string                `json:"state"`
	Source          string                `json:"source,omitempty"`
	InstanceID      *uuid.UUID            `json:"instanceId,omitempty"`
	Fields          map[string]any        `json:"fields,omitempty"`
	Media           []ModerationMediaView `json:"media"`
	SubmittedAt     time.Time             `json:"submittedAt"`
	ExpiresAt       time.Time             `json:"expiresAt"`
	DecidedAt       *time.Time            `json:"decidedAt,omitempty"`
	DecidedBy       *uuid.UUID            `json:"decidedBy,omitempty"`
	Note            string                `json:"note,omitempty"`
	ContentPurged   bool                  `json:"contentPurged"`
	TakedownPending bool                  `json:"takedownPending"`
}

// ModerationMediaView is one image of an item: imported, failed with a
// stable code, or still being fetched.
type ModerationMediaView struct {
	Position int    `json:"position"`
	Status   string `json:"status"`
	Failure  string `json:"failure,omitempty"`
}

// moderationQueue returns a hosted API 3 plugin and one of its queues.
func (s *Service) moderationQueue(pluginID, queueID string) (hostedPlugin, plugin.ModerationQueue, error) {
	hosted, ok := s.hostedPlugin(pluginID)
	if !ok || hosted.manifest.APIVersion < 3 {
		return hostedPlugin{}, plugin.ModerationQueue{}, ErrPluginNotFound
	}
	queue, ok := hosted.manifest.ModerationQueueByID(queueID)
	if !ok {
		return hostedPlugin{}, plugin.ModerationQueue{}, moderationInvalid("the plugin declares no moderation queue %q", queueID)
	}
	return hosted, queue, nil
}

// ModerationReviewerCapability is the role capability key of a queue's
// reviewer.
func ModerationReviewerCapability(pluginID string, queue plugin.ModerationQueue) string {
	return plugin.PluginCapabilityKey(pluginID, queue.Reviewer)
}

func lockModerationQueue(ctx context.Context, tx pgx.Tx, pluginID, queueID string) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('plugin_moderation:' || $1 || '/' || $2, 0))`, pluginID, queueID)
	return err
}

// SubmitModeration adds one item. A repeated item ID returns the stored
// item and changes nothing.
func (s *Service) SubmitModeration(ctx context.Context, pluginID string, input plugin.ModerationSubmission) (plugin.ModerationItem, error) {
	return s.submitModeration(ctx, pluginID, input, "")
}

func (s *Service) submitModeration(ctx context.Context, pluginID string, input plugin.ModerationSubmission, webhookID string) (plugin.ModerationItem, error) {
	_, queue, err := s.moderationQueue(pluginID, input.Queue)
	if err != nil {
		return plugin.ModerationItem{}, err
	}
	if input.ItemID == "" || !utf8.ValidString(input.ItemID) || utf8.RuneCountInString(input.ItemID) > plugin.MaxModerationItemIDLength {
		return plugin.ModerationItem{}, moderationInvalid("an item ID has 1 to %d characters", plugin.MaxModerationItemIDLength)
	}
	if !utf8.ValidString(input.Source) || utf8.RuneCountInString(input.Source) > plugin.MaxModerationSourceLength {
		return plugin.ModerationItem{}, moderationInvalid("a source label has at most %d characters", plugin.MaxModerationSourceLength)
	}
	if len(input.Media) > plugin.MaxModerationMedia {
		return plugin.ModerationItem{}, moderationInvalid("an item has at most %d images", plugin.MaxModerationMedia)
	}
	if len(input.Media) > 0 && queue.Media == nil {
		return plugin.ModerationItem{}, moderationInvalid("queue %q takes no images", queue.ID)
	}
	for _, address := range input.Media {
		target, err := url.Parse(address)
		if err != nil || !strings.EqualFold(target.Scheme, plugin.SchemeHTTPS) || target.Host == "" ||
			utf8.RuneCountInString(address) > maxFeedImageURLCharacters {
			return plugin.ModerationItem{}, moderationInvalid("an image is an https address of at most %d characters", maxFeedImageURLCharacters)
		}
	}
	values := input.Fields
	if values == nil {
		values = map[string]any{}
	}
	normalized, err := configschema.Normalize(ctx, queue.Fields, values, s.configReferences())
	if err != nil {
		return plugin.ModerationItem{}, moderationInvalid("%v", err)
	}
	encoded, err := json.Marshal(normalized)
	if err != nil {
		return plugin.ModerationItem{}, err
	}
	if len(encoded)+len(input.ItemID)+len(input.Source) > plugin.MaxModerationItemBytes {
		return plugin.ModerationItem{}, moderationInvalid("an item is at most %d bytes without its images", plugin.MaxModerationItemBytes)
	}
	if len(input.Media) > 0 {
		var definition string
		err := s.db.QueryRow(ctx, `SELECT definition_id FROM plugin_connections WHERE id=$1 AND plugin_id=$2`, input.Connection, pluginID).Scan(&definition)
		if err != nil || definition != queue.Media.Connection {
			return plugin.ModerationItem{}, moderationInvalid("images need a connection record of declaration %q", queue.Media.Connection)
		}
	}
	now := s.clock.Now().UTC()
	var out plugin.ModerationItem
	_, err = s.inTx(ctx, func(tx pgx.Tx) ([]note, error) {
		if err := lockModerationQueue(ctx, tx, pluginID, queue.ID); err != nil {
			return nil, err
		}
		// Lock the enablement row through insertion. Disabling the webhook
		// either precedes this check or waits for this submission to commit.
		if webhookID != "" {
			var enabled bool
			err := tx.QueryRow(ctx, `SELECT public_enabled_at IS NOT NULL FROM plugin_webhook_status
				WHERE plugin_id=$1 AND webhook_id=$2 FOR UPDATE`, pluginID, webhookID).Scan(&enabled)
			if errors.Is(err, pgx.ErrNoRows) || (err == nil && !enabled) {
				return nil, errPublicWebhookDisabled
			}
			if err != nil {
				return nil, err
			}
		}
		existing, err := scanModerationItem(tx.QueryRow(ctx, `SELECT queue_id,item_id,state,submitted_at,decided_at FROM plugin_moderation_items
			WHERE plugin_id=$1 AND queue_id=$2 AND item_id=$3`, pluginID, queue.ID, input.ItemID))
		if err == nil {
			out = existing
			return nil, nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
		var pending int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM plugin_moderation_items WHERE plugin_id=$1 AND queue_id=$2 AND state='pending'`,
			pluginID, queue.ID).Scan(&pending); err != nil {
			return nil, err
		}
		if pending >= queue.PendingLimit() {
			return nil, ErrModerationQueueFull
		}
		if input.Instance != nil {
			var owned uuid.UUID
			err := tx.QueryRow(ctx, `SELECT id FROM plugin_instances WHERE id=$1 AND plugin_id=$2 FOR KEY SHARE`, *input.Instance, pluginID).Scan(&owned)
			if errors.Is(err, pgx.ErrNoRows) {
				return nil, moderationInvalid("the instance is not an instance of this plugin")
			}
			if err != nil {
				return nil, err
			}
		}
		id := uuid.New()
		expires := now.Add(time.Duration(queue.PendingRetentionDays) * 24 * time.Hour)
		if _, err := tx.Exec(ctx, `INSERT INTO plugin_moderation_items(id,plugin_id,queue_id,item_id,instance_id,source,state,fields,media_count,submitted_at,expires_at)
			VALUES($1,$2,$3,$4,$5,NULLIF($6,''),'pending',$7,$8,$9,$10)`,
			id, pluginID, queue.ID, input.ItemID, input.Instance, input.Source, encoded, len(input.Media), now, expires); err != nil {
			return nil, err
		}
		for position, address := range input.Media {
			if _, err := tx.Exec(ctx, `INSERT INTO plugin_moderation_media(item_id,position,url,connection_id) VALUES($1,$2,$3,$4)`,
				id, position, address, input.Connection); err != nil {
				return nil, err
			}
			if _, err := tx.Exec(ctx, `INSERT INTO plugin_moderation_imports(id,item_id,position,due_at) VALUES($1,$2,$3,$4)`,
				uuid.New(), id, position, now); err != nil {
				return nil, err
			}
		}
		out = plugin.ModerationItem{Queue: queue.ID, ItemID: input.ItemID, State: plugin.ModerationPending, SubmittedAt: now}
		return nil, nil
	})
	return out, err
}

func scanModerationItem(row pgx.Row) (plugin.ModerationItem, error) {
	var item plugin.ModerationItem
	err := row.Scan(&item.Queue, &item.ItemID, &item.State, &item.SubmittedAt, &item.DecidedAt)
	return item, err
}

// WithdrawModeration withdraws a pending item of the plugin.
func (s *Service) WithdrawModeration(ctx context.Context, pluginID string, ref plugin.ModerationItemRef) (plugin.ModerationItem, error) {
	if _, _, err := s.moderationQueue(pluginID, ref.Queue); err != nil {
		return plugin.ModerationItem{}, err
	}
	now := s.clock.Now().UTC()
	item, err := scanModerationItem(s.db.QueryRow(ctx, `UPDATE plugin_moderation_items SET state='withdrawn',decided_at=$4
		WHERE plugin_id=$1 AND queue_id=$2 AND item_id=$3 AND state='pending'
		RETURNING queue_id,item_id,state,submitted_at,decided_at`, pluginID, ref.Queue, ref.ItemID, now))
	if errors.Is(err, pgx.ErrNoRows) {
		var exists bool
		if err := s.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM plugin_moderation_items WHERE plugin_id=$1 AND queue_id=$2 AND item_id=$3)`,
			pluginID, ref.Queue, ref.ItemID).Scan(&exists); err != nil {
			return plugin.ModerationItem{}, err
		}
		if exists {
			return plugin.ModerationItem{}, ErrModerationNotPending
		}
		return plugin.ModerationItem{}, ErrModerationNotFound
	}
	return item, err
}

// moderationScope is how an invocation names the item its hook approves.
func moderationScope(queueID, itemID string) string { return queueID + "/" + itemID }

// PromoteModeration returns the plugin asset of one imported image of an
// approved item, or of the item that scope names while the hook approves
// it. The asset records the item it came from.
func (s *Service) PromoteModeration(ctx context.Context, pluginID string, input plugin.ModerationPromotion, scope string) (plugin.PluginAsset, error) {
	if _, _, err := s.moderationQueue(pluginID, input.Queue); err != nil {
		return plugin.PluginAsset{}, err
	}
	var out plugin.PluginAsset
	notes, err := s.inTx(ctx, func(tx pgx.Tx) ([]note, error) {
		var id uuid.UUID
		var state string
		var purged bool
		err := tx.QueryRow(ctx, `SELECT id,state,content_purged_at IS NOT NULL FROM plugin_moderation_items
			WHERE plugin_id=$1 AND queue_id=$2 AND item_id=$3 FOR UPDATE`, pluginID, input.Queue, input.ItemID).Scan(&id, &state, &purged)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrModerationNotFound
		}
		if err != nil {
			return nil, err
		}
		approving := state == plugin.ModerationPending && scope == moderationScope(input.Queue, input.ItemID)
		if (state != plugin.ModerationApproved && !approving) || purged {
			return nil, ErrModerationNotApproved
		}
		var asset *uuid.UUID
		err = tx.QueryRow(ctx, `SELECT asset_id FROM plugin_moderation_media WHERE item_id=$1 AND position=$2`, id, input.Media).Scan(&asset)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, moderationInvalid("the item has no image %d", input.Media)
		}
		if err != nil {
			return nil, err
		}
		if asset == nil {
			return nil, moderationInvalid("image %d is not imported", input.Media)
		}
		var digest string
		err = tx.QueryRow(ctx, `SELECT encode(sha256,'hex') FROM plugin_feed_blobs WHERE asset_id=$1 AND plugin_id=$2 AND revoked_at IS NULL`, *asset, pluginID).Scan(&digest)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, moderationInvalid("image %d is no longer available", input.Media)
		}
		if err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO plugin_moderation_promotions(item_id,asset_id,promoted_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,
			id, *asset, s.clock.Now().UTC()); err != nil {
			return nil, err
		}
		out = plugin.PluginAsset{AssetID: *asset, SHA256: digest}
		if state == plugin.ModerationApproved {
			return s.releaseModerationAssets(ctx, tx, id)
		}
		return nil, nil
	})
	if err == nil {
		s.notify(notes)
	}
	return out, err
}

// An image is released only in a transaction with a recorded approval.
func (s *Service) releaseModerationAssets(ctx context.Context, tx pgx.Tx, item uuid.UUID) ([]note, error) {
	tag, err := tx.Exec(ctx, `UPDATE plugin_feed_blobs SET moderation_only=false
		WHERE moderation_only AND revoked_at IS NULL AND asset_id IN (SELECT asset_id FROM plugin_moderation_promotions WHERE item_id=$1)`, item)
	if err != nil || tag.RowsAffected() == 0 {
		return nil, err
	}
	// The hook may reference the image in either a feed or projected state.
	// Invalidate once, when it first becomes available to Players.
	return bumpAllScreens(ctx, tx, "plugin.moderation.approved")
}

// ModerationQueues lists the plugin's queues with their pending counts.
func (s *Service) ModerationQueues(ctx context.Context, pluginID string) ([]ModerationQueueSummary, error) {
	hosted, ok := s.hostedPlugin(pluginID)
	if !ok || hosted.manifest.APIVersion < 3 {
		return nil, ErrPluginNotFound
	}
	out := make([]ModerationQueueSummary, 0, len(hosted.manifest.Moderation))
	for _, queue := range hosted.manifest.Moderation {
		summary := ModerationQueueSummary{ID: queue.ID, Title: queue.Title, Description: queue.Description, Reviewer: queue.Reviewer,
			MaxPending: queue.PendingLimit(), Fields: queue.Fields, HasMedia: queue.Media != nil}
		if err := s.db.QueryRow(ctx, `SELECT count(*) FILTER (WHERE state='pending'), count(*) FILTER (WHERE takedown_pending)
			FROM plugin_moderation_items WHERE plugin_id=$1 AND queue_id=$2`, pluginID, queue.ID).Scan(&summary.Pending, &summary.TakedownsPending); err != nil {
			return nil, err
		}
		out = append(out, summary)
	}
	return out, nil
}

// ModerationItems lists at most 50 items of one queue in one state, oldest
// pending first or newest decision first, after the given item.
func (s *Service) ModerationItems(ctx context.Context, pluginID, queueID, state, after string) ([]ModerationItemView, error) {
	if _, _, err := s.moderationQueue(pluginID, queueID); err != nil {
		return nil, err
	}
	switch state {
	case "":
		state = plugin.ModerationPending
	case plugin.ModerationPending, plugin.ModerationApproved, plugin.ModerationRejected, plugin.ModerationExpired,
		plugin.ModerationWithdrawn, plugin.ModerationTakenDown:
	default:
		return nil, moderationInvalid("unknown state %q", state)
	}
	order := `ORDER BY i.submitted_at, i.id`
	cursor := `AND (i.submitted_at, i.id) > (SELECT submitted_at, id FROM plugin_moderation_items WHERE plugin_id=$1 AND queue_id=$2 AND item_id=$4)`
	if state != plugin.ModerationPending {
		order = `ORDER BY i.decided_at DESC, i.id DESC`
		cursor = `AND (i.decided_at, i.id) < (SELECT decided_at, id FROM plugin_moderation_items WHERE plugin_id=$1 AND queue_id=$2 AND item_id=$4)`
	}
	if after == "" {
		cursor = `AND $4=''`
	}
	rows, err := s.db.Query(ctx, `SELECT i.id,i.item_id,i.state,coalesce(i.source,''),i.instance_id,i.fields,i.submitted_at,i.expires_at,i.decided_at,i.decided_by,
			coalesce(i.note,''),i.content_purged_at IS NOT NULL,i.takedown_pending,
			coalesce((SELECT json_agg(json_build_object('position',m.position,'imported',m.asset_id IS NOT NULL,'failure',coalesce(m.failure,'')) ORDER BY m.position)
				FROM plugin_moderation_media m WHERE m.item_id=i.id),'[]')
		FROM plugin_moderation_items i WHERE i.plugin_id=$1 AND i.queue_id=$2 AND i.state=$3 `+cursor+` `+order+` LIMIT 50`,
		pluginID, queueID, state, after)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (ModerationItemView, error) {
		var view ModerationItemView
		var id uuid.UUID
		var fields []byte
		var media []byte
		if err := row.Scan(&id, &view.ItemID, &view.State, &view.Source, &view.InstanceID, &fields, &view.SubmittedAt, &view.ExpiresAt,
			&view.DecidedAt, &view.DecidedBy, &view.Note, &view.ContentPurged, &view.TakedownPending, &media); err != nil {
			return view, err
		}
		if len(fields) > 0 {
			if err := json.Unmarshal(fields, &view.Fields); err != nil {
				return view, err
			}
		}
		var images []struct {
			Position int    `json:"position"`
			Imported bool   `json:"imported"`
			Failure  string `json:"failure"`
		}
		if err := json.Unmarshal(media, &images); err != nil {
			return view, err
		}
		view.Media = make([]ModerationMediaView, 0, len(images))
		for _, image := range images {
			status := "importing"
			switch {
			case image.Imported:
				status = "ready"
			case image.Failure != "":
				status = "failed"
			}
			view.Media = append(view.Media, ModerationMediaView{Position: image.Position, Status: status, Failure: image.Failure})
		}
		return view, nil
	})
}

// ModerationMediaAsset returns the private asset of one image of an item
// whose content the host still keeps, for the reviewer's page.
func (s *Service) ModerationMediaAsset(ctx context.Context, pluginID, queueID, itemID string, position int) (uuid.UUID, error) {
	var asset *uuid.UUID
	err := s.db.QueryRow(ctx, `SELECT m.asset_id FROM plugin_moderation_media m JOIN plugin_moderation_items i ON i.id=m.item_id
		WHERE i.plugin_id=$1 AND i.queue_id=$2 AND i.item_id=$3 AND m.position=$4 AND i.content_purged_at IS NULL`,
		pluginID, queueID, itemID, position).Scan(&asset)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && asset == nil) {
		return uuid.Nil, ErrModerationNotFound
	}
	if err != nil {
		return uuid.Nil, err
	}
	return *asset, nil
}

// ModerationMediaDelivery returns the best variant of one image of an
// item for the reviewer's page.
func (s *Service) ModerationMediaDelivery(ctx context.Context, pluginID string, asset uuid.UUID) (media.Delivery, error) {
	if s.attachments == nil {
		return media.Delivery{}, ErrModerationNotFound
	}
	return s.attachments.PrivateAssetDelivery(ctx, pluginID, asset)
}

// DecideModeration approves or rejects at most 50 pending items of a queue.
// Each decision runs the plugin's hook as the reviewer and is recorded only
// when the hook succeeds; one failed decision does not stop the others.
func (s *Service) DecideModeration(ctx context.Context, pluginID, queueID string, reviewer ModerationReviewer, decisions []ModerationDecisionInput) ([]ModerationDecisionResult, error) {
	hosted, queue, err := s.moderationQueue(pluginID, queueID)
	if err != nil {
		return nil, err
	}
	handler, ok := hosted.plugin.(plugin.ModerationHandler)
	if !ok {
		return nil, ErrModerationNoHook
	}
	if len(decisions) == 0 || len(decisions) > plugin.MaxModerationDecisions {
		return nil, moderationInvalid("a request decides 1 to %d items", plugin.MaxModerationDecisions)
	}
	for _, decision := range decisions {
		if decision.Decision != plugin.ModerationApproved && decision.Decision != plugin.ModerationRejected {
			return nil, moderationInvalid("a decision is approved or rejected")
		}
		if !utf8.ValidString(decision.Note) || utf8.RuneCountInString(decision.Note) > plugin.MaxModerationNoteLength {
			return nil, moderationInvalid("a note has at most %d characters", plugin.MaxModerationNoteLength)
		}
	}
	results := make([]ModerationDecisionResult, 0, len(decisions))
	for _, decision := range decisions {
		result, err := s.decideOne(ctx, hosted, handler, queue, reviewer, decision)
		if err != nil {
			return results, err
		}
		results = append(results, result)
	}
	return results, nil
}

type moderationRow struct {
	id         uuid.UUID
	state      string
	instance   *uuid.UUID
	source     string
	fields     map[string]any
	mediaCount int
}

func loadModerationItem(ctx context.Context, q queryer, pluginID, queueID, itemID string) (moderationRow, error) {
	var row moderationRow
	var fields []byte
	err := q.QueryRow(ctx, `SELECT id,state,instance_id,coalesce(source,''),fields,media_count FROM plugin_moderation_items
		WHERE plugin_id=$1 AND queue_id=$2 AND item_id=$3`, pluginID, queueID, itemID).
		Scan(&row.id, &row.state, &row.instance, &row.source, &fields, &row.mediaCount)
	if err != nil {
		return row, err
	}
	if len(fields) > 0 {
		err = json.Unmarshal(fields, &row.fields)
	}
	return row, err
}

func (s *Service) decideOne(ctx context.Context, hosted hostedPlugin, handler plugin.ModerationHandler, queue plugin.ModerationQueue,
	reviewer ModerationReviewer, input ModerationDecisionInput) (ModerationDecisionResult, error) {
	pluginID := hosted.manifest.ID
	result := ModerationDecisionResult{ItemID: input.ItemID}
	item, err := loadModerationItem(ctx, s.db, pluginID, queue.ID, input.ItemID)
	if errors.Is(err, pgx.ErrNoRows) {
		result.Code = ModerationCodeNotFound
		return result, nil
	}
	if err != nil {
		return result, err
	}
	result.State = item.state
	if item.state != plugin.ModerationPending {
		result.Code = ModerationCodeNotPending
		return result, nil
	}
	decision := plugin.Decision{Queue: queue.ID, ItemID: input.ItemID, Instance: item.instance, Source: item.source,
		Decision: input.Decision, Note: input.Note, Fields: item.fields, Media: item.mediaCount, ReviewerID: reviewer.UserID}
	scope := ""
	if input.Decision == plugin.ModerationApproved {
		scope = moderationScope(queue.ID, input.ItemID)
	}
	if err := s.runModerationHook(ctx, pluginID, handler, decision, reviewer, scope); err != nil {
		s.logger.Warn("plugin moderation hook failed", "plugin", pluginID, "queue", queue.ID, "error", err)
		result.Code = ModerationCodeHookFailed
		return result, nil
	}
	now := s.clock.Now().UTC()
	notes, err := s.inTx(ctx, func(tx pgx.Tx) ([]note, error) {
		tag, err := tx.Exec(ctx, `UPDATE plugin_moderation_items SET state=$2,decided_at=$3,decided_by=$4,note=NULLIF($5,'')
			WHERE id=$1 AND state='pending'`, item.id, input.Decision, now, reviewer.UserID, input.Note)
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			// The item expired or was withdrawn while the hook ran.
			result.Code = ModerationCodeNotPending
			return nil, nil
		}
		var notes []note
		if input.Decision == plugin.ModerationRejected {
			// An approval whose hook failed may have promoted an image and
			// published it. A rejection takes it back.
			if notes, err = s.revokeModerationAssets(ctx, tx, item.id, moderationReasonRejected, now); err != nil {
				return nil, err
			}
		} else {
			// Release provisional images only with the committing decision.
			if notes, err = s.releaseModerationAssets(ctx, tx, item.id); err != nil {
				return nil, err
			}
		}
		result.State = input.Decision
		return notes, s.auditModeration(ctx, tx, "plugin.moderation."+input.Decision, pluginID, queue, item.id, input.ItemID, reviewer.UserID)
	})
	if err != nil {
		return result, err
	}
	s.notify(notes)
	return result, nil
}

// runModerationHook calls the hook in a studio invocation of the reviewer
// with the time limit of a Studio request.
func (s *Service) runModerationHook(ctx context.Context, pluginID string, handler plugin.ModerationHandler, decision plugin.Decision,
	reviewer ModerationReviewer, scope string) (err error) {
	ctx, cancel := context.WithTimeout(ctx, moderationHookTimeout)
	defer cancel()
	ctx, done := s.invocations.issue(ctx, &invocation{pluginID: pluginID, context: invocationStudio, moderation: scope,
		actor: &BundledActor{UserID: reviewer.UserID, Role: reviewer.Role, Capabilities: append([]string(nil), reviewer.Capabilities...)}})
	defer done()
	defer func() {
		if recovered := recover(); recovered != nil {
			err = fmt.Errorf("moderation hook panicked: %v", recovered)
		}
	}()
	if err = handler.HandleModeration(ctx, decision); err != nil {
		return err
	}
	return ctx.Err()
}

// TakeDownModeration takes down an approved item. The host records the
// takedown, revokes every asset promoted from the item, withdraws their
// screen grants, and queues the hook in the same transaction, so a failed
// hook cannot keep a revoked asset on a screen.
func (s *Service) TakeDownModeration(ctx context.Context, pluginID, queueID, itemID string, reviewer ModerationReviewer, noteText string) (ModerationDecisionResult, error) {
	hosted, queue, err := s.moderationQueue(pluginID, queueID)
	if err != nil {
		return ModerationDecisionResult{}, err
	}
	if _, ok := hosted.plugin.(plugin.ModerationHandler); !ok {
		return ModerationDecisionResult{}, ErrModerationNoHook
	}
	if !utf8.ValidString(noteText) || utf8.RuneCountInString(noteText) > plugin.MaxModerationNoteLength {
		return ModerationDecisionResult{}, moderationInvalid("a note has at most %d characters", plugin.MaxModerationNoteLength)
	}
	now := s.clock.Now().UTC()
	result := ModerationDecisionResult{ItemID: itemID}
	notes, err := s.inTx(ctx, func(tx pgx.Tx) ([]note, error) {
		item, err := loadModerationItem(ctx, tx, pluginID, queue.ID, itemID)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrModerationNotFound
		}
		if err != nil {
			return nil, err
		}
		tag, err := tx.Exec(ctx, `UPDATE plugin_moderation_items SET state='taken_down',decided_at=$2,decided_by=$3,
			note=CASE WHEN content_purged_at IS NULL THEN NULLIF($4,'') END,takedown_pending=true
			WHERE id=$1 AND state='approved'`, item.id, now, reviewer.UserID, noteText)
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			return nil, ErrModerationNotApproved
		}
		notes, err := s.revokeModerationAssets(ctx, tx, item.id, moderationReasonTakenDown, now)
		if err != nil {
			return nil, err
		}
		if err := s.queueTakedown(ctx, tx, hosted, queue.ID, itemID, item, now); err != nil {
			return nil, err
		}
		result.State = plugin.ModerationTakenDown
		return notes, s.auditModeration(ctx, tx, "plugin.moderation.taken_down", pluginID, queue, item.id, itemID, reviewer.UserID)
	})
	if err != nil {
		return result, err
	}
	s.notify(notes)
	return result, nil
}

// queueTakedown queues the takedown hook on the delivery engine. The
// delivery ID follows the item, so a second queueing of the same takedown
// while one waits changes nothing.
func (s *Service) queueTakedown(ctx context.Context, tx pgx.Tx, hosted hostedPlugin, queueID, itemID string, item moderationRow, now time.Time) error {
	payload, err := json.Marshal(plugin.ModerationItemRef{Queue: queueID, ItemID: itemID})
	if err != nil {
		return err
	}
	var waiting bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM plugin_deliveries WHERE plugin_id=$1 AND kind=$2 AND subject=$3)`,
		hosted.manifest.ID, deliveryKindModeration, plugindelivery.StoredSubject(deliveryKindModeration, item.id.String())).Scan(&waiting); err != nil {
		return err
	}
	if waiting {
		return nil
	}
	_, err = plugindelivery.Enqueue(ctx, tx, plugindelivery.Item{PluginID: hosted.manifest.ID, DefinitionVersion: hosted.manifest.DefinitionVersion,
		Kind: deliveryKindModeration, Source: queueID, Subject: item.id.String(), Payload: payload, DueAt: now})
	return err
}

// revokeModerationAssets revokes each asset promoted from the item. It
// withdraws every current screen grant of those assets, which puts their
// digests on the purge lists at once, and invalidates those screens.
func (s *Service) revokeModerationAssets(ctx context.Context, tx pgx.Tx, item uuid.UUID, reason string, now time.Time) ([]note, error) {
	if _, err := tx.Exec(ctx, `UPDATE plugin_feed_blobs SET revoked_at=$2,revoked_reason=$3
		WHERE revoked_at IS NULL AND asset_id IN (SELECT asset_id FROM plugin_moderation_promotions WHERE item_id=$1)`, item, now, reason); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO plugin_revoked_feed_digests(plugin_id,sha256)
		SELECT plugin_id,sha256 FROM plugin_feed_blobs WHERE revoked_at IS NOT NULL
		AND asset_id IN (SELECT asset_id FROM plugin_moderation_promotions WHERE item_id=$1)
		ON CONFLICT DO NOTHING`, item); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, `UPDATE plugin_asset_screen_grants SET withdrawn_at=$2
		WHERE withdrawn_at IS NULL AND asset_id IN (SELECT asset_id FROM plugin_moderation_promotions WHERE item_id=$1)
		RETURNING screen_id`, item, now)
	if err != nil {
		return nil, err
	}
	screens, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil || len(screens) == 0 {
		return nil, err
	}
	return bumpScreens(ctx, tx, uniqueIDs(screens), "plugin.moderation.revoked")
}

func uniqueIDs(ids []uuid.UUID) []uuid.UUID {
	seen := map[uuid.UUID]bool{}
	out := ids[:0]
	for _, id := range ids {
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}

// auditModeration records a decision: the reviewer, the queue, the item ID,
// and the decision. It never records a field value.
func (s *Service) auditModeration(ctx context.Context, tx pgx.Tx, action, pluginID string, queue plugin.ModerationQueue, id uuid.UUID, itemID string, reviewer uuid.UUID) error {
	return s.auditPluginResource(ctx, tx, action, "plugin_moderation_item", pluginID, id, queue.Title, reviewer,
		map[string]any{"queue": queue.ID, "itemId": itemID})
}

// deliverTakedown runs a queued takedown hook in the system context and
// clears the item's pending takedown when the hook succeeds.
func (s *Service) deliverTakedown(ctx context.Context, hosted hostedPlugin, delivery plugindelivery.Delivery) error {
	handler, ok := hosted.plugin.(plugin.ModerationHandler)
	if !ok {
		return errNotAccepted
	}
	var ref plugin.ModerationItemRef
	if err := json.Unmarshal(delivery.Payload, &ref); err != nil {
		return err
	}
	item, err := loadModerationItem(ctx, s.db, hosted.manifest.ID, ref.Queue, ref.ItemID)
	if err != nil {
		return err
	}
	decision := plugin.Decision{Queue: ref.Queue, ItemID: ref.ItemID, Instance: item.instance, Source: item.source,
		Decision: plugin.ModerationTakenDown, Fields: item.fields, Media: item.mediaCount}
	if err := handler.HandleModeration(ctx, decision); err != nil {
		return err
	}
	_, err = s.db.Exec(ctx, `UPDATE plugin_moderation_items SET takedown_pending=false WHERE plugin_id=$1 AND queue_id=$2 AND item_id=$3`,
		hosted.manifest.ID, decision.Queue, decision.ItemID)
	return err
}

// MaintainModeration expires pending items past their queue's retention
// and queues again a takedown whose delivery is gone, for example after it
// was parked and discarded. It reports how many items expired.
func (s *Service) MaintainModeration(ctx context.Context) (int, error) {
	now := s.clock.Now().UTC()
	tag, err := s.db.Exec(ctx, `UPDATE plugin_moderation_items SET state='expired',decided_at=$1 WHERE state='pending' AND expires_at<=$1`, now)
	if err != nil {
		return 0, err
	}
	rows, err := s.db.Query(ctx, `SELECT i.plugin_id,i.queue_id,i.item_id FROM plugin_moderation_items i WHERE i.takedown_pending
		AND NOT EXISTS (SELECT 1 FROM plugin_deliveries d WHERE d.plugin_id=i.plugin_id AND d.kind=$1 AND d.subject=$1 || ':' || i.id::text)`,
		deliveryKindModeration)
	if err != nil {
		return int(tag.RowsAffected()), err
	}
	type lost struct{ pluginID, queueID, itemID string }
	items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (lost, error) {
		var item lost
		return item, row.Scan(&item.pluginID, &item.queueID, &item.itemID)
	})
	if err != nil {
		return int(tag.RowsAffected()), err
	}
	for _, item := range items {
		hosted, ok := s.hostedPlugin(item.pluginID)
		if !ok {
			continue
		}
		if _, err := s.inTx(ctx, func(tx pgx.Tx) ([]note, error) {
			row, err := loadModerationItem(ctx, tx, item.pluginID, item.queueID, item.itemID)
			if err != nil {
				return nil, err
			}
			return nil, s.queueTakedown(ctx, tx, hosted, item.queueID, item.itemID, row, now)
		}); err != nil {
			return int(tag.RowsAffected()), err
		}
	}
	return int(tag.RowsAffected()), nil
}

// PurgeModerationContent deletes the field values, note, and images of
// items decided or expired more than 7 days ago, and later the decision
// records themselves, except an approved item with a live promoted asset.
func (s *Service) PurgeModerationContent(ctx context.Context) (int, error) {
	now := s.clock.Now().UTC()
	purged := 0
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `UPDATE plugin_moderation_items SET fields=NULL,note=NULL,content_purged_at=$1
			WHERE content_purged_at IS NULL AND decided_at<$2 RETURNING id`, now, now.Add(-plugin.ModerationContentRetention))
		if err != nil {
			return err
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
		if err != nil {
			return err
		}
		purged = len(ids)
		if err := purgeModerationMedia(ctx, tx, ids); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `DELETE FROM plugin_moderation_items i WHERE content_purged_at IS NOT NULL AND decided_at<$1 AND NOT takedown_pending
			AND NOT (state='approved' AND EXISTS (SELECT 1 FROM plugin_moderation_promotions p JOIN plugin_feed_blobs b ON b.asset_id=p.asset_id
				WHERE p.item_id=i.id AND b.revoked_at IS NULL))`, now.Add(-moderationRecordRetention))
		return err
	})
	return purged, err
}

// RunModerationImports fetches due item images through the queue's
// connection with the remote image checks of feeds, and stores each as a
// private plugin asset within the plugin's image quota.
func (s *Service) RunModerationImports(ctx context.Context) (int, error) {
	if s.attachments == nil {
		return 0, nil
	}
	ran := 0
	for ran < feedImageBatch {
		claims, err := moderationImportQueue.Claim(ctx, s.db, s.clock.Now(), feedImageLease, 1, durable.Filter{})
		if err != nil {
			return ran, err
		}
		if len(claims) == 0 {
			return ran, nil
		}
		ran++
		claim := claims[0]
		var item uuid.UUID
		var position int
		job := imageJob{claim: claim}
		err = s.db.QueryRow(ctx, `SELECT q.item_id,q.position,i.plugin_id,m.url,m.connection_id FROM plugin_moderation_imports q
			JOIN plugin_moderation_items i ON i.id=q.item_id JOIN plugin_moderation_media m ON m.item_id=q.item_id AND m.position=q.position
			WHERE q.id=$1 AND q.claim_token=$2`, claim.ID, claim.Token).Scan(&item, &position, &job.pluginID, &job.address, &job.connection)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return ran, err
		}
		data, code, retry := s.fetchFeedImage(ctx, job)
		if code == "" {
			code, retry = checkFeedImage(data)
		}
		var asset uuid.UUID
		if code == "" {
			asset, code, retry = s.storePrivateFeedImage(ctx, job.pluginID, data, true)
		}
		if code != "" && retry && claim.Attempt < feedImageAttempts {
			due := s.clock.Now().Add(durable.Backoff(claim.Attempt, feedImageRetryBase, feedImageRetryMax))
			if _, err := moderationImportQueue.Retry(ctx, s.db, claim, due, code); err != nil {
				return ran, err
			}
			continue
		}
		err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
			if code == "" {
				if _, err := tx.Exec(ctx, `UPDATE plugin_moderation_media SET asset_id=$3,failure=NULL WHERE item_id=$1 AND position=$2`, item, position, asset); err != nil {
					return err
				}
				// The item holds the image now; it is no longer an orphan.
				if _, err := tx.Exec(ctx, `UPDATE plugin_feed_blobs SET orphaned_at=NULL WHERE asset_id=$1`, asset); err != nil {
					return err
				}
			} else if _, err := tx.Exec(ctx, `UPDATE plugin_moderation_media SET failure=$3 WHERE item_id=$1 AND position=$2`, item, position, code); err != nil {
				return err
			}
			_, err := moderationImportQueue.Complete(ctx, tx, claim)
			return err
		})
		if err != nil {
			return ran, err
		}
	}
	return ran, nil
}
