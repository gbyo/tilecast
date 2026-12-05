package plugins

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// Public webhooks (docs/plugin-webhooks.md#public-webhooks). An Owner
// enables one. The host limits its requests for each address and in total,
// and submits each request body to the declared moderation queue. The
// plugin never receives the request; it receives the reviewer's decision.

var ErrWebhookNotPublic = errors.New("the webhook does not take public input")

const (
	RefusalPublicDisabled    = "public_disabled"
	RefusalInvalidSubmission = "invalid_submission"
)

// publicWebhookSource is the moderation source label of a public request.
func publicWebhookSource(webhookID string) string { return "webhook:" + webhookID }

func (s *Service) publicLimiters() (*addressLimiter, *addressLimiter) {
	s.publicLimiterOnce.Do(func() {
		s.publicAddressLimiter = &addressLimiter{limit: plugin.PublicWebhookAddressLimit, window: plugin.PublicWebhookWindow}
		s.publicTotalLimiter = &addressLimiter{limit: plugin.PublicWebhookTotalLimit, window: plugin.PublicWebhookWindow}
	})
	return s.publicAddressLimiter, s.publicTotalLimiter
}

// receivePublic submits one anonymous request to moderation. The body is a
// JSON object of the queue's field values; the queue's own validation and
// pending bound apply. Nothing else of the request is kept.
func (r webhookReceiver) receivePublic(ctx context.Context, body []byte) WebhookResponse {
	s, d := r.service, r.declaration
	pluginID := r.hosted.manifest.ID
	var enabled bool
	if err := s.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM plugin_webhook_status WHERE plugin_id=$1 AND webhook_id=$2 AND public_enabled_at IS NOT NULL)`,
		pluginID, d.ID).Scan(&enabled); err != nil {
		return webhookUnavailable("The webhook is temporarily unavailable.")
	}
	if !enabled {
		return r.refuse(ctx, RefusalPublicDisabled, webhookNotFound)
	}
	now := s.clock.Now()
	perAddress, total := s.publicLimiters()
	key := pluginID + "/" + d.ID
	if !perAddress.allow(key+"/"+directAddress(r.request.RemoteAddr), now) || !total.allow(key, now) {
		response := webhookError(http.StatusTooManyRequests, "rate_limited", "Too many submissions. Try again later.")
		response.RetryAfter = int(plugin.PublicWebhookWindow / time.Second)
		return r.refuse(ctx, RefusalRateLimited, response)
	}
	var fields map[string]any
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.UseNumber()
	if err := decoder.Decode(&fields); err != nil || fields == nil || decoder.Decode(new(any)) != io.EOF {
		return r.refuse(ctx, RefusalInvalidSubmission, webhookError(http.StatusBadRequest, "invalid_submission", "The body must be a JSON object of the submission's fields."))
	}
	_, err := s.submitModeration(ctx, pluginID, plugin.ModerationSubmission{Queue: d.Queue, ItemID: "public-" + uuid.NewString(),
		Source: publicWebhookSource(d.ID), Fields: fields}, d.ID)
	switch {
	case errors.Is(err, errPublicWebhookDisabled):
		return r.refuse(ctx, RefusalPublicDisabled, webhookNotFound)
	case errors.Is(err, ErrModerationInvalid):
		return r.refuse(ctx, RefusalInvalidSubmission, webhookError(http.StatusBadRequest, "invalid_submission", "The submission does not match the form."))
	case errors.Is(err, ErrModerationQueueFull):
		return r.refuse(ctx, RefusalQueueFull, webhookUnavailable("Too many submissions wait for review. Try again later."))
	case err != nil:
		s.logger.Error("public plugin webhook could not submit", "plugin", pluginID, "webhook", d.ID, "error", err)
		return webhookUnavailable("The webhook is temporarily unavailable.")
	}
	if _, err := s.db.Exec(ctx, `INSERT INTO plugin_webhook_status(plugin_id,webhook_id,accepted_count,last_accepted_at) VALUES($1,$2,1,$3)
		ON CONFLICT (plugin_id,webhook_id) DO UPDATE SET accepted_count=plugin_webhook_status.accepted_count+1, last_accepted_at=EXCLUDED.last_accepted_at`,
		pluginID, d.ID, now.UTC()); err != nil {
		s.logger.Warn("public plugin webhook status was not recorded", "plugin", pluginID, "webhook", d.ID, "error", err)
	}
	return WebhookResponse{Status: d.Ack()}
}

// SetPublicWebhook enables or disables a public webhook. Only an Owner
// calls it; the route checks plugins.public.manage.
func (s *Service) SetPublicWebhook(ctx context.Context, pluginID, webhookID string, enabled bool, userID uuid.UUID) (WebhookState, error) {
	hosted, err := s.v3Plugin(pluginID)
	if err != nil {
		return WebhookState{}, err
	}
	declaration, ok := hosted.manifest.WebhookByID(webhookID)
	if !ok {
		return WebhookState{}, ErrWebhookNotFound
	}
	if declaration.Authentication != plugin.WebhookAuthPublic {
		return WebhookState{}, ErrWebhookNotPublic
	}
	installed, _, err := s.installations(ctx)
	if err != nil {
		return WebhookState{}, err
	}
	if !installed[pluginID] {
		return WebhookState{}, ErrPluginNotInstalled
	}
	var at *time.Time
	action := "plugin.webhook.public_disabled"
	if enabled {
		now := s.clock.Now().UTC()
		at, action = &now, "plugin.webhook.public_enabled"
	}
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		statement := `UPDATE plugin_webhook_status SET public_enabled_at=NULL WHERE plugin_id=$1 AND webhook_id=$2 AND public_enabled_at IS NOT NULL AND $3::timestamptz IS NULL`
		if enabled {
			statement = `INSERT INTO plugin_webhook_status(plugin_id,webhook_id,public_enabled_at) VALUES($1,$2,$3)
				ON CONFLICT (plugin_id,webhook_id) DO UPDATE SET public_enabled_at=EXCLUDED.public_enabled_at
				WHERE plugin_webhook_status.public_enabled_at IS NULL`
		}
		tag, err := tx.Exec(ctx, statement, pluginID, webhookID, at)
		if err != nil || tag.RowsAffected() == 0 {
			return err
		}
		return s.auditPluginResource(ctx, tx, action, "plugin_webhook", pluginID, uuid.Nil, declaration.Title, userID,
			map[string]any{"webhook": webhookID})
	})
	if err != nil {
		return WebhookState{}, err
	}
	states, err := s.webhookStates(ctx, pluginID, false)
	if err != nil {
		return WebhookState{}, err
	}
	for _, state := range states {
		if state.ID == webhookID {
			return state, nil
		}
	}
	return WebhookState{}, ErrWebhookNotFound
}
