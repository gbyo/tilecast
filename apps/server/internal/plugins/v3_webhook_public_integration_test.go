package plugins

import (
	"errors"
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
			"not JSON":      `caption=hi`,
			"an array":      `[1]`,
			"an extra key":  `{"caption":"hi","photo":"https://photos.example.com/a.png"}`,
			"two documents": `{"caption":"hi"} {}`,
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
		for i := 0; i < plugin.PublicWebhookAddressLimit-5; i++ {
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
		limited := 0
		for i := 0; i < plugin.PublicWebhookTotalLimit+1; i++ {
			if post("198.51.100."+string(rune('0'+i%10))+"0", `{"caption":"x"}`).Status == http.StatusTooManyRequests {
				limited++
			}
		}
		if limited == 0 {
			t.Fatal("the total limit never applied")
		}

		if _, err := service.SetPublicWebhook(env.ctx, samplemoderation.ID, "submit", false, env.userID); err != nil {
			t.Fatal(err)
		}
		clock.Set(clock.Now().Add(time.Minute))
		if response := post("192.0.2.3", valid); response.Status != http.StatusNotFound {
			t.Fatalf("after disabling = %+v", response)
		}
		var audited int
		if err := env.pool.QueryRow(env.ctx, `SELECT count(*) FROM audit_logs WHERE action LIKE 'plugin.webhook.public_%'`).Scan(&audited); err != nil || audited != 2 {
			t.Fatalf("audit events = %d, %v", audited, err)
		}
	})
}
