package server_test

import (
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/pluginharness"
)

// The plugin's own routes, the host's settings and rule routes, and the
// installation gate.
func TestRoutes(t *testing.T) {
	e := newEnv(t)
	lobby := e.h.Screen("Lobby")

	if r := e.h.Serve("owner", http.MethodPost, "/alerts/nws/poll", ""); r.Status != http.StatusConflict || r.ErrorCode() != "plugin_not_installed" {
		t.Fatalf("poll while uninstalled = %d %v", r.Status, r.Body)
	}
	if r := e.h.Serve("owner", http.MethodPost, rulesPath, ruleDocument("Rule", "screens", []uuid.UUID{lobby}, nil)); r.Status != http.StatusConflict {
		t.Fatalf("rule create while uninstalled = %d %v", r.Status, r.Body)
	}
	if e.nws.count() != 0 {
		t.Fatalf("an uninstalled plugin made %d NWS requests", e.nws.count())
	}

	e.install()
	if r := e.h.Serve("viewer", http.MethodGet, "/alerts/nws/zones?area=OH&connection="+e.connection.String(), ""); r.Status != http.StatusOK {
		t.Fatalf("zones before first settings save = %d %v", r.Status, r.Body)
	}
	for name, values := range map[string]map[string]any{
		"nothing to watch":   {"enabled": true, "areas": []string{}, "zones": []string{}, "pollIntervalSeconds": 120, "connection": e.connection.String()},
		"no connection":      {"enabled": true, "areas": []string{"OH"}, "pollIntervalSeconds": 120},
		"short interval":     {"enabled": true, "areas": []string{"OH"}, "pollIntervalSeconds": 30, "connection": e.connection.String()},
		"invalid area":       {"enabled": true, "areas": []string{"O!"}, "pollIntervalSeconds": 120, "connection": e.connection.String()},
		"unknown setting":    {"enabled": false, "pollIntervalSeconds": 120, "bogus": 1},
		"unknown connection": {"enabled": true, "areas": []string{"OH"}, "pollIntervalSeconds": 120, "connection": uuid.NewString()},
	} {
		if r := e.putSettings(values); r.Status != http.StatusBadRequest {
			t.Errorf("%s: settings = %d %v, want 400", name, r.Status, r.Body)
		}
	}
	if r := e.h.Serve("viewer", http.MethodPut, settingsPath, `{"values":{"enabled":false},"expectedRevision":0}`); r.Status != http.StatusForbidden {
		t.Fatalf("viewer settings = %d", r.Status)
	}
	e.monitor("OH")
	if e.h.AuditCount("nws_monitor.updated", "singleton") != 1 {
		t.Fatal("monitor settings update lost its legacy audit action")
	}
	e.settle()

	// The poll identifies Tilecast to the NWS and asks only for actual
	// alerts and alert updates of the monitored area.
	request := e.nws.last()
	if request == nil || request.URL.Path != "/alerts/active" {
		t.Fatalf("no poll after the settings were saved: %v", request)
	}
	query := request.URL.Query()
	if query.Get("area") != "OH" || query.Get("status") != "actual" || query.Get("message_type") != "alert,update" {
		t.Fatalf("poll query = %s", request.URL.RawQuery)
	}
	if !strings.HasPrefix(request.Header.Get("User-Agent"), "Tilecast/1.0 (") || request.Header.Get("Accept") != "application/geo+json" {
		t.Fatalf("poll headers User-Agent=%q Accept=%q", request.Header.Get("User-Agent"), request.Header.Get("Accept"))
	}

	overview := e.h.Serve("viewer", http.MethodGet, "/alerts/nws", "")
	if overview.Status != http.StatusOK {
		t.Fatalf("overview = %d %v", overview.Status, overview.Body)
	}
	monitor, _ := overview.Data()["monitor"].(map[string]any)
	if monitor["enabled"] != true || fmt.Sprint(monitor["areas"]) != "[OH]" || monitor["lastSuccessAt"] == nil || monitor["monitoring"] != true {
		t.Fatalf("overview monitor = %v", monitor)
	}
	if alerts, _ := overview.Data()["activeAlerts"].([]any); alerts == nil || len(alerts) != 0 {
		t.Fatalf("overview alerts = %v", overview.Data()["activeAlerts"])
	}

	e.nws.mu.Lock()
	e.nws.county = `{"features":[{"id":"https://api.weather.gov/zones/county/OHC049","properties":{"name":"Franklin","state":"OH"}}]}`
	e.nws.forecast = `{"features":[{"properties":{"id":"OHZ055","name":"Franklin","state":"OH"}}]}`
	e.nws.mu.Unlock()
	zones := e.h.Serve("viewer", http.MethodGet, "/alerts/nws/zones?area=oh", "")
	if items, _ := zones.Data()["items"].([]any); zones.Status != http.StatusOK || len(items) != 2 {
		t.Fatalf("zones = %d %v", zones.Status, zones.Body)
	} else if first, _ := items[0].(map[string]any); first["id"] != "OHC049" || first["type"] != "county" {
		t.Fatalf("first zone = %v", first)
	}
	if r := e.h.Serve("viewer", http.MethodGet, "/alerts/nws/zones?area=O!", ""); r.Status != http.StatusUnprocessableEntity || r.ErrorCode() != "alert_area_invalid" {
		t.Fatalf("invalid area = %d %v", r.Status, r.Body)
	}

	if r := e.h.Serve("viewer", http.MethodPost, "/alerts/nws/poll", ""); r.Status != http.StatusForbidden {
		t.Fatalf("viewer poll = %d", r.Status)
	}
	if r := e.h.Serve("owner", http.MethodPost, "/alerts/nws/poll", ""); r.Status != http.StatusOK || r.Data()["monitor"] == nil {
		t.Fatalf("poll = %d %v", r.Status, r.Body)
	}
	e.nws.fail(http.StatusInternalServerError)
	if r := e.h.Serve("owner", http.MethodPost, "/alerts/nws/poll", ""); r.Status != http.StatusBadGateway || r.ErrorCode() != "nws_poll_failed" {
		t.Fatalf("failing poll = %d %v", r.Status, r.Body)
	}
	e.nws.fail(0)

	playlist := e.h.ReadyPlaylist("Alert playlist")
	if r := e.h.Serve("viewer", http.MethodPost, rulesPath, ruleDocument("Rule", "screens", []uuid.UUID{lobby}, nil)); r.Status != http.StatusForbidden {
		t.Fatalf("viewer rule create = %d", r.Status)
	}
	for name, fields := range map[string]map[string]any{
		"missing playlist": {"presentationMode": "playlist", "playlistId": uuid.NewString()},
		"no playlist":      {"presentationMode": "playlist"},
		"bad severity":     {"minimumSeverity": "Catastrophic"},
		"too long":         {"maximumDurationMinutes": 10080},
		"unknown field":    {"bogus": 1},
	} {
		if r := e.h.Serve("owner", http.MethodPost, rulesPath, ruleDocument("Rule", "screens", []uuid.UUID{lobby}, fields)); r.Status != http.StatusBadRequest {
			t.Errorf("%s: rule create = %d %v, want 400", name, r.Status, r.Body)
		}
	}
	// Switching a custom-playlist rule to a ticker keeps its inactive
	// takeover configuration without using it.
	id := e.rule("Ticker", "screens", []uuid.UUID{lobby}, map[string]any{
		"responseMode": "ticker", "presentationMode": "playlist", "playlistId": playlist.String(),
	})
	if e.h.AuditCount("nws_alert_rule.saved", id.String()) != 1 {
		t.Fatal("rule creation lost its legacy audit action")
	}
	if r := e.h.Serve("owner", http.MethodPut, rulesPath+"/"+id.String(), ruleDocument("Ticker", "screens", []uuid.UUID{lobby}, tickerRule())); r.Status != http.StatusPreconditionRequired {
		t.Fatalf("update without a revision = %d", r.Status)
	}
	if r := e.h.Serve("owner", http.MethodDelete, rulesPath+"/"+uuid.NewString(), ""); r.Status != http.StatusNotFound {
		t.Fatalf("delete of an unknown rule = %d", r.Status)
	}
	if r := e.h.Serve("owner", http.MethodDelete, rulesPath+"/"+id.String(), ""); r.Status != http.StatusNoContent {
		t.Fatalf("delete = %d %v", r.Status, r.Body)
	}
	if e.h.AuditCount("nws_alert_rule.deleted", id.String()) != 1 {
		t.Fatal("rule deletion lost its legacy audit action")
	}
}

// An NWS outage keeps the alerts that are live and reports the failure.
// When the NWS answers again, the monitor recovers on its own.
func TestOutageKeepsLiveAlertsAndRecovers(t *testing.T) {
	e := newEnv(t)
	e.install()
	lobby := e.h.Screen("Lobby")
	playlist := e.h.ReadyPlaylist("Alert playlist")
	e.monitor("OH")
	rule := e.rule("Tornado rule", "screens", []uuid.UUID{lobby}, playlistRule(playlist))
	end := e.clock.Now().Add(3 * time.Hour)
	e.nws.set(feature("alert-1", "Tornado Warning", "Extreme", "Take shelter now", end))
	e.settle()
	takeover := e.takeover("alert-1", rule)

	for _, outage := range []struct {
		code  string
		apply func()
	}{
		{"nws_http_503", func() { e.nws.fail(http.StatusServiceUnavailable) }},
		{"nws_invalid_response", func() { e.nws.fail(0); e.nws.mu.Lock(); e.nws.alerts = `<html>maintenance</html>`; e.nws.mu.Unlock() }},
	} {
		outage.apply()
		e.poll()
		if code := e.queryString(`SELECT COALESCE(last_error_code,'') FROM alert_monitor`); code != outage.code {
			t.Fatalf("last error = %q, want %q", code, outage.code)
		}
		if e.h.ShownTakeover(lobby) != takeover {
			t.Fatalf("an outage (%s) ended the live alert", outage.code)
		}
		if !slices.Contains(e.h.Status().Attention, "poll_failing") {
			t.Fatalf("status during an outage = %+v", e.h.Status())
		}
	}

	// The NWS answers again with the same alert: one Takeover, no error.
	e.nws.set(feature("alert-1", "Tornado Warning", "Extreme", "Take shelter now", end))
	e.poll()
	if code := e.queryString(`SELECT COALESCE(last_error_code,'') FROM alert_monitor`); code != "" {
		t.Fatalf("last error after recovery = %q", code)
	}
	if slices.Contains(e.h.Status().Attention, "poll_failing") {
		t.Fatal("status still reports a failing poll")
	}
	if n := e.queryInt(`SELECT count(*) FROM takeovers WHERE status='active'`); n != 1 || e.takeover("alert-1", rule) != takeover {
		t.Fatalf("active takeovers after recovery = %d", n)
	}
	e.nws.set()
	e.poll()
	if e.h.ShownTakeover(lobby) != uuid.Nil {
		t.Fatal("the alert did not clear after recovery")
	}
}

// Two live alerts for the same screens: each takeover rule raises one
// Takeover per alert, and a bar shows the most severe alert.
func TestOverlappingAlerts(t *testing.T) {
	e := newEnv(t)
	e.install()
	lobby := e.h.Screen("Lobby")
	playlist := e.h.ReadyPlaylist("Alert playlist")
	e.monitor("OH")
	rule := e.rule("Takeover", "screens", []uuid.UUID{lobby}, playlistRule(playlist))
	e.rule("Ticker", "screens", []uuid.UUID{lobby}, tickerRule())
	end := e.clock.Now().Add(2 * time.Hour)
	severe := feature("alert-severe", "Tornado Warning", "Severe", "Tornado possible", end)
	extreme := feature("alert-extreme", "Tornado Warning", "Extreme", "Tornado on the ground", end)
	e.nws.set(severe)
	e.settle()
	e.nws.set(severe, extreme)
	e.poll()

	first, second := e.takeover("alert-severe", rule), e.takeover("alert-extreme", rule)
	if first == second {
		t.Fatal("two alerts share a takeover")
	}
	if n := e.queryInt(`SELECT count(*) FROM takeovers WHERE status='active' AND class='emergency'`); n != 2 {
		t.Fatalf("active emergency takeovers = %d, want 2", n)
	}
	if shown := e.h.ShownTakeover(lobby); shown != first && shown != second {
		t.Fatalf("the lobby shows %s, not an alert", shown)
	}
	if bar := e.ticker(lobby); bar == nil || bar.Severity != "Extreme" || !strings.Contains(bar.Message, "Tornado on the ground") {
		t.Fatalf("bar = %+v, want the extreme alert", bar)
	}

	// The extreme alert ends: its Takeover ends and the bar falls back.
	e.nws.set(severe)
	e.poll()
	if status := e.queryString(`SELECT status FROM takeovers WHERE id=$1`, second); status != "cancelled" {
		t.Fatalf("ended alert's takeover = %q", status)
	}
	if e.h.ShownTakeover(lobby) != first {
		t.Fatal("the remaining alert is not shown")
	}
	if bar := e.ticker(lobby); bar == nil || bar.Severity != "Severe" {
		t.Fatalf("bar after the extreme alert ended = %+v", bar)
	}
}

// The poll chain is a durable timer, so it outlives a restart: the next
// poll is a row in the database, not a goroutine. Background-job and
// installation gates stop NWS traffic without breaking the chain.
func TestPollingIsDurableAndGated(t *testing.T) {
	e := newEnv(t, pluginharness.BackgroundJobsAllowed(false))
	e.install()
	e.monitor("OH")
	e.settle()
	if e.nws.count() != 0 {
		t.Fatalf("a disallowed background poll made %d requests", e.nws.count())
	}
	due := e.queryString(`SELECT to_char(due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS') FROM plugin_deliveries
		WHERE plugin_id='emergency_alerts' AND kind='timer' AND source='poll' AND state='pending'`)
	if want := e.clock.Now().Add(118 * time.Second).UTC().Format("2006-01-02T15:04:05"); due < want {
		t.Fatalf("next poll due %s, want about two minutes after %s", due, e.clock.Now())
	}
	// An operator's poll still runs.
	if r := e.h.Serve("owner", http.MethodPost, "/alerts/nws/poll", ""); r.Status != http.StatusOK || e.nws.count() == 0 {
		t.Fatalf("manual poll = %d, requests %d", r.Status, e.nws.count())
	}
}

// Removal waits while monitoring is on and while an alert is live. With
// monitoring off, a live alert stays until its end, and then removal can
// proceed. A removed plugin makes no NWS request.
func TestRemovalWaitsForMonitorAndAlerts(t *testing.T) {
	e := newEnv(t)
	e.install()
	lobby := e.h.Screen("Lobby")
	e.monitor("OH")
	e.rule("Ticker", "screens", []uuid.UUID{lobby}, tickerRule())
	e.nws.set(feature("alert-1", "Tornado Warning", "Extreme", "Take shelter now", e.clock.Now().Add(time.Hour)))
	e.settle()
	if err := e.h.Remove(); err == nil {
		t.Fatal("removal succeeded while monitoring")
	}

	e.monitor()
	e.settle()
	if e.queryString(`SELECT monitoring::text FROM alert_monitor`) != "false" {
		t.Fatal("health does not show monitoring off")
	}
	if e.ticker(lobby) == nil {
		t.Fatal("turning monitoring off withdrew a live alert")
	}
	if err := e.h.Remove(); err == nil {
		t.Fatal("removal succeeded with a live alert")
	}

	e.clock.Advance(time.Hour)
	e.poll()
	if e.ticker(lobby) != nil {
		t.Fatal("the bar outlived its alert")
	}
	if reason := e.queryString(`SELECT clear_reason FROM alert_activations WHERE alert_id='alert-1'`); reason != "expired" {
		t.Fatalf("clear reason = %q", reason)
	}
	// The host still holds the rule: delete it, then remove.
	for _, item := range e.h.Serve("viewer", http.MethodGet, rulesPath, "").Data()["items"].([]any) {
		id := item.(map[string]any)["id"].(string)
		if r := e.h.Serve("owner", http.MethodDelete, rulesPath+"/"+id, ""); r.Status != http.StatusNoContent {
			t.Fatalf("delete rule = %d", r.Status)
		}
	}
	if err := e.h.Remove(); err != nil {
		t.Fatalf("removal = %v", err)
	}
	requests := e.nws.count()
	e.poll()
	e.poll()
	if e.nws.count() != requests {
		t.Fatal("a removed plugin polled the NWS")
	}
}
