package plugins

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugintest/samplemoderation"
)

func TestPublicWebhookSubmitsToModeration(t *testing.T) {
	withInstallationDatabase(t, func(env installationEnvironment) {
		if _, err := env.pool.Exec(env.ctx, `TRUNCATE plugin_moderation_items, plugin_webhook_status CASCADE`); err != nil {
			t.Fatal(err)
		}
		clock := &steppedClock{now: time.Now().UTC().Truncate(time.Second)}
		service := NewService(env.pool, nil, WithPlugins(samplemoderation.New()), WithClock(clock))
		post := func(address, body string) WebhookResponse {
			return service.ReceiveWebhook(env.ctx, WebhookRequest{PluginID: samplemoderation.ID, WebhookID: "submit", Method: http.MethodPost,
				Header: http.Header{}, ContentLength: int64(len(body)), Body: strings.NewReader(body), RemoteAddr: address})
		}
		valid := `{"caption":"Spring fair","email":"parent@example.org"}`
		if response := post("192.0.2.1", valid); response.Status != http.StatusNotFound {
			t.Fatalf("before installation = %+v", response)
		}
		if _, _, err := service.Install(env.ctx, samplemoderation.ID, env.userID); err != nil {
			t.Fatal(err)
		}
		if response := post("192.0.2.1", valid); response.Status != http.StatusNotFound {
			t.Fatalf("before an Owner enabled it = %+v", response)
		}
		if _, err := service.SetPublicWebhook(env.ctx, samplemoderation.ID, "missing", true, env.userID); !errors.Is(err, ErrWebhookNotFound) {
			t.Fatalf("enable an unknown webhook = %v", err)
		}
		state, err := service.SetPublicWebhook(env.ctx, samplemoderation.ID, "submit", true, env.userID)
		if err != nil || state.PublicEnabledAt == nil || state.Queue != "photos" || state.LastRefusal != RefusalPublicDisabled {
			t.Fatalf("enable = %+v, %v", state, err)
		}

		if response := post("192.0.2.1", valid); response.Status != http.StatusAccepted {
			t.Fatalf("submission = %+v", response)
		}
		for name, body := range map[string]string{
			"not JSON":           `caption=hi`,
			"an array":           `[1]`,
			"an extra key":       `{"caption":"hi","photo":"https://photos.example.com/a.png"}`,
			"two documents":      `{"caption":"hi"} {}`,
			"trailing delimiter": `{"caption":"hi"}}`,
		} {
			if response := post("192.0.2.1", body); response.Status != http.StatusBadRequest || response.Code != "invalid_submission" {
				t.Fatalf("%s = %+v", name, response)
			}
		}
		var source, state2 string
		var pending int
		if err := env.pool.QueryRow(env.ctx, `SELECT source,state,(SELECT count(*) FROM plugin_moderation_items) FROM plugin_moderation_items`).
			Scan(&source, &state2, &pending); err != nil || source != "webhook:submit" || state2 != plugin.ModerationPending || pending != 1 {
			t.Fatalf("item = %s %s %d, %v", source, state2, pending, err)
		}

		// The address limit, then the queue's pending bound (3).
		for i := 0; i < plugin.PublicWebhookAddressLimit-6; i++ {
			post("192.0.2.1", `{"caption":"again"}`)
		}
		if response := post("192.0.2.1", valid); response.Status != http.StatusTooManyRequests || response.RetryAfter != 60 {
			t.Fatalf("over the address limit = %+v", response)
		}
		if response := post("192.0.2.2", valid); response.Status != http.StatusServiceUnavailable {
			t.Fatalf("full queue = %+v", response)
		}

		// The total limit holds across addresses.
		clock.Set(clock.Now().Add(time.Minute))
		if _, err := env.pool.Exec(env.ctx, `DELETE FROM plugin_moderation_items`); err != nil {
			t.Fatal(err)
		}
		for i := 0; i < plugin.PublicWebhookTotalLimit; i++ {
			if response := post(fmt.Sprintf("198.51.100.%d", i+1), `{"caption":"x"}`); response.Status == http.StatusTooManyRequests {
				t.Fatalf("total limit applied early at %d", i)
			}
		}
		if response := post("203.0.113.1", valid); response.Status != http.StatusTooManyRequests {
			t.Fatalf("the total limit never applied: %+v", response)
		}

		if _, err := service.SetPublicWebhook(env.ctx, samplemoderation.ID, "submit", false, env.userID); err != nil {
			t.Fatal(err)
		}
		clock.Set(clock.Now().Add(time.Minute))
		if response := post("192.0.2.3", valid); response.Status != http.StatusNotFound {
			t.Fatalf("after disabling = %+v", response)
		}
		// A request already through receivePublic's initial check must
		// still be refused at the transactional submission boundary.
		if _, err := service.submitModeration(env.ctx, samplemoderation.ID, plugin.ModerationSubmission{
			Queue: "photos", ItemID: "already-in-flight", Fields: map[string]any{"caption": "Late"},
		}, "submit"); !errors.Is(err, errPublicWebhookDisabled) {
			t.Fatalf("disabled webhook accepted in-flight submission: %v", err)
		}
		var audited int
		if err := env.pool.QueryRow(env.ctx, `SELECT count(*) FROM audit_logs WHERE action LIKE 'plugin.webhook.public_%'`).Scan(&audited); err != nil || audited != 2 {
			t.Fatalf("audit events = %d, %v", audited, err)
		}
	})
}
