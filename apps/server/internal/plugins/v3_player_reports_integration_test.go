package plugins

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugintest/samplereport"
)

func TestPlayerReportsReachTheHookOnlyFromAHoldingScreen(t *testing.T) {
	withInstallationDatabase(t, func(env installationEnvironment) {
		if _, err := env.pool.Exec(env.ctx, `TRUNCATE plugin_deliveries`); err != nil {
			t.Fatal(err)
		}
		clock := &steppedClock{now: time.Now().UTC().Truncate(time.Second)}
		sample := samplereport.New()
		service := NewService(env.pool, nil, WithPlugins(sample), WithClock(clock))
		report := []byte(`{"home": 3, "away": 1}`)

		if err := service.AcceptPlayerReport(env.ctx, env.screenID, samplereport.ID, report); !errors.Is(err, ErrPlayerReportNotHeld) {
			t.Fatalf("before installation = %v", err)
		}
		if _, _, err := service.Install(env.ctx, samplereport.ID, env.userID); err != nil {
			t.Fatal(err)
		}
		if err := service.AcceptPlayerReport(env.ctx, env.screenID, samplereport.ID, report); !errors.Is(err, ErrPlayerReportNotHeld) {
			t.Fatalf("from a screen without the state = %v", err)
		}
		if err := service.AcceptPlayerReport(env.ctx, env.screenID, "missing", report); !errors.Is(err, ErrPlayerReportNotHeld) {
			t.Fatalf("for an unknown plugin = %v", err)
		}
		sample.Assign(env.screenID, true)
		for _, bad := range []string{``, `[]`, `"text"`, `{"a":1} {"b":2}`, `{"a":"` + strings.Repeat("x", plugin.MaxPlayerReportBytes) + `"}`} {
			if err := service.AcceptPlayerReport(env.ctx, env.screenID, samplereport.ID, []byte(bad)); !errors.Is(err, ErrPlayerReportInvalid) {
				t.Fatalf("report %.20q = %v", bad, err)
			}
		}
		if err := service.AcceptPlayerReport(env.ctx, env.screenID, samplereport.ID, report); err != nil {
			t.Fatal(err)
		}
		if ran, err := service.RunDeliveries(env.ctx); err != nil || ran != 1 {
			t.Fatalf("deliveries = %d, %v", ran, err)
		}
		reports := sample.Reports()
		if len(reports) != 1 || reports[0].ScreenID != env.screenID.String() || string(reports[0].Body) != `{"home":3,"away":1}` ||
			reports[0].Attempt != 1 || reports[0].ID == "" || !reports[0].ReceivedAt.Equal(clock.Now()) {
			t.Fatalf("reports = %+v", reports)
		}

		// A failed hook retries the report through the delivery engine.
		sample.SetFail(true)
		if err := service.AcceptPlayerReport(env.ctx, env.screenID, samplereport.ID, []byte(`{"home":4}`)); err != nil {
			t.Fatal(err)
		}
		if _, err := service.RunDeliveries(env.ctx); err != nil {
			t.Fatal(err)
		}
		sample.SetFail(false)
		clock.Set(clock.Now().Add(10 * time.Minute))
		if _, err := service.RunDeliveries(env.ctx); err != nil {
			t.Fatal(err)
		}
		if reports := sample.Reports(); len(reports) != 2 || reports[1].Attempt != 2 || string(reports[1].Body) != `{"home":4}` {
			t.Fatalf("after the retry = %+v", reports)
		}

		// The limit applies to each plugin and screen. The clock moved past
		// the earlier window.
		other := uuid.New()
		accepted := 0
		for range plugin.PlayerReportLimit + 5 {
			if err := service.AcceptPlayerReport(env.ctx, env.screenID, samplereport.ID, report); errors.Is(err, ErrPlayerReportLimited) {
				break
			} else if err != nil {
				t.Fatal(err)
			}
			accepted++
		}
		if accepted != plugin.PlayerReportLimit {
			t.Fatalf("accepted %d reports in one window", accepted)
		}
		if err := service.AcceptPlayerReport(env.ctx, other, samplereport.ID, report); !errors.Is(err, ErrPlayerReportNotHeld) {
			t.Fatalf("another screen has its own limit: %v", err)
		}

		// A screen that loses the state stops reporting once the cached
		// answer ends.
		sample.Assign(env.screenID, false)
		clock.Set(clock.Now().Add(2 * time.Minute))
		if err := service.AcceptPlayerReport(env.ctx, env.screenID, samplereport.ID, report); !errors.Is(err, ErrPlayerReportNotHeld) {
			t.Fatalf("after the state was withdrawn = %v", err)
		}
	})
}
