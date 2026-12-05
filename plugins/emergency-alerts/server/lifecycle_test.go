package server_test

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
	emergencyalerts "github.com/tilecast/tilecast/plugins/emergency-alerts"
	"github.com/tilecast/tilecast/plugins/emergency-alerts/server"
)

// A custom-playlist rule raises one emergency Takeover through repeated
// polls. A built-in rule makes its hidden presentation on first use and
// fills it with the live alert. Clearing ends only the NWS Takeovers.
func TestAlertTakeoverLifecycle(t *testing.T) {
	e := newEnv(t)
	e.install()
	lobby := e.h.Screen("Lobby")
	playlist := e.h.ReadyPlaylist("Alert playlist")
	e.monitor("OH")
	rule := e.rule("Tornado rule", "screens", []uuid.UUID{lobby}, playlistRule(playlist))

	end := e.clock.Now().Add(2 * time.Hour)
	e.nws.set(feature("alert-1", "Tornado Warning", "Extreme", "Take shelter now", end))
	e.settle()
	e.poll()

	takeover := e.takeover("alert-1", rule)
	if n := e.queryInt(`SELECT count(*) FROM takeovers WHERE id=$1 AND status='active' AND class='emergency'`, takeover); n != 1 {
		t.Fatalf("active emergency takeovers = %d", n)
	}
	if n := e.queryInt(`SELECT count(*) FROM takeovers WHERE status='active'`); n != 1 {
		t.Fatalf("a repeated poll raised another takeover: %d active", n)
	}
	if n := e.queryInt(`SELECT count(*) FROM takeover_targets WHERE takeover_id=$1 AND screen_id=$2`, takeover, lobby); n != 1 {
		t.Fatalf("takeover targets = %d", n)
	}
	if e.h.ShownTakeover(lobby) != takeover {
		t.Fatal("the lobby does not show the alert takeover")
	}
	if e.h.AuditCount("takeover.activated_by_nws", takeover.String()) != 1 {
		t.Fatal("the activation was not audited")
	}

	// A built-in rule makes a system-managed Data Source, Widget, and
	// Playlist that ordinary lists do not show.
	builtin := e.rule("Built-in alert", "screens", []uuid.UUID{lobby}, nil)
	e.nws.set(feature("alert-1", "Tornado Warning", "Extreme", "Take shelter now", end),
		feature("alert-builtin", "Tornado Warning", "Extreme", "Tornado observed near Columbus", end))
	e.poll()
	var dataSource, managedPlaylist uuid.UUID
	if err := e.h.Pool.QueryRow(e.h.Ctx, `SELECT data_source_id,playlist_id FROM alert_rule_presentations WHERE rule_id=$1`, builtin).
		Scan(&dataSource, &managedPlaylist); err != nil {
		t.Fatalf("built-in presentation: %v", err)
	}
	if n := e.queryInt(`SELECT count(*) FROM playlists WHERE deleted_at IS NULL AND system_managed=FALSE`); n != 1 {
		t.Fatalf("ordinary playlists = %d, want only the custom one", n)
	}
	if n := e.queryInt(`SELECT count(*) FROM playlists WHERE id=$1 AND system_managed`, managedPlaylist); n != 1 {
		t.Fatal("the built-in playlist is not system-managed")
	}
	payload := string(e.h.DataSourcePayload(dataSource))
	for _, want := range []string{"Tornado observed near Columbus", "Franklin County", "Move to an interior room", "NWS Wilmington OH"} {
		if !strings.Contains(payload, want) {
			t.Fatalf("built-in payload does not contain %q: %s", want, payload)
		}
	}
	builtinTakeover := e.takeover("alert-builtin", builtin)
	if n := e.queryInt(`SELECT count(*) FROM takeovers WHERE id=$1 AND playlist_id=$2`, builtinTakeover, managedPlaylist); n != 1 {
		t.Fatal("the built-in takeover does not show the built-in playlist")
	}

	// Clearing the feed cancels the NWS takeovers and nothing else.
	manual := e.h.OperatorTakeover(plugin.TakeoverAutomation, playlist, e.h.Screen("Gym"))
	e.nws.set()
	e.poll()
	for _, id := range []uuid.UUID{takeover, builtinTakeover} {
		if status := e.queryString(`SELECT status FROM takeovers WHERE id=$1`, id); status != "cancelled" {
			t.Fatalf("cleared NWS takeover status = %q", status)
		}
	}
	if status := e.queryString(`SELECT status FROM takeovers WHERE id=$1`, manual); status != "active" {
		t.Fatalf("operator takeover status = %q", status)
	}
	// Both rules answered both alerts: four activations, all ended.
	if n := e.queryInt(`SELECT count(*) FROM alert_activations WHERE cleared_at IS NOT NULL AND clear_reason='no_longer_active'`); n != 4 {
		t.Fatalf("cleared activations = %d, want 4", n)
	}
	if n := e.queryInt(`SELECT count(*) FROM takeovers WHERE class='emergency' AND status='active'`); n != 0 {
		t.Fatalf("active emergency takeovers after clearing = %d", n)
	}
}

// An operator Takeover during a live alert does not hide it. When the
// alert clears, the operator Takeover is shown.
func TestOperatorTakeoverDoesNotHideAlert(t *testing.T) {
	e := newEnv(t)
	e.install()
	lobby, gym := e.h.Screen("Lobby"), e.h.Screen("Gym")
	playlist := e.h.ReadyPlaylist("Alert playlist")
	e.monitor("OH")
	rule := e.rule("Tornado rule", "screens", []uuid.UUID{lobby, gym}, playlistRule(playlist))
	e.nws.set(feature("alert-1", "Tornado Warning", "Extreme", "Take shelter now", e.clock.Now().Add(2*time.Hour)))
	e.settle()
	alert := e.takeover("alert-1", rule)

	operator := e.h.OperatorTakeover(plugin.TakeoverOperator, playlist, lobby)
	if e.h.ShownTakeover(lobby) != alert || e.h.ShownTakeover(gym) != alert {
		t.Fatal("an operator takeover hid the alert")
	}
	e.poll()
	if n := e.queryInt(`SELECT count(*) FROM takeovers WHERE class='emergency' AND status='active'`); n != 1 {
		t.Fatalf("active emergency takeovers = %d, want 1", n)
	}
	e.nws.set()
	e.poll()
	if shown := e.h.ShownTakeover(lobby); shown != operator {
		t.Fatalf("lobby shows %s after the alert, want the operator takeover", shown)
	}
	if shown := e.h.ShownTakeover(gym); shown != uuid.Nil {
		t.Fatalf("gym shows %s after the alert, want playback", shown)
	}
}

// The plugin may raise emergency Takeovers and nothing stronger.
func TestMaximumTakeoverClass(t *testing.T) {
	if got := emergencyalerts.New().(*server.Plugin).MaximumTakeoverClass(); got != plugin.TakeoverEmergency {
		t.Fatalf("MaximumTakeoverClass = %q", got)
	}
}

// Clearing still marks an alert whose Takeover an operator already ended.
func TestClearToleratesCancelledTakeover(t *testing.T) {
	e := newEnv(t)
	e.install()
	lobby := e.h.Screen("Lobby")
	playlist := e.h.ReadyPlaylist("Alert playlist")
	e.monitor("OH")
	rule := e.rule("Tornado rule", "screens", []uuid.UUID{lobby}, playlistRule(playlist))
	e.nws.set(feature("alert-1", "Tornado Warning", "Extreme", "Take shelter now", e.clock.Now().Add(2*time.Hour)))
	e.settle()
	takeover := e.takeover("alert-1", rule)
	// An operator ends the alert's Takeover out from under the activation.
	if _, err := e.h.Pool.Exec(e.h.Ctx, `UPDATE takeovers SET status='cancelled',cancelled_at=now() WHERE id=$1`, takeover); err != nil {
		t.Fatal(err)
	}
	e.nws.set()
	e.poll()
	if n := e.queryInt(`SELECT count(*) FROM alert_activations WHERE alert_id='alert-1' AND cleared_at IS NOT NULL`); n != 1 {
		t.Fatal("the activation of a cancelled takeover was not cleared")
	}
	if n := e.queryInt(`SELECT count(*) FROM alert_monitor WHERE last_error_code IS NULL AND last_success_at IS NOT NULL`); n != 1 {
		t.Fatal("clearing past a cancelled takeover failed the poll")
	}
}

// A ticker rule shows the alert as Player state and a Plugin API 1 entry
// without a Takeover. Only a changed display sends new state.
func TestTickerLifecycle(t *testing.T) {
	e := newEnv(t)
	e.install()
	lobby, gym := e.h.Screen("Lobby"), e.h.Screen("Gym")
	e.monitor("OH")
	rule := e.rule("Ticker", "screens", []uuid.UUID{lobby}, tickerRule())

	end := e.clock.Now().Add(time.Hour)
	before := e.h.ManifestVersion(lobby)
	e.nws.set(feature("alert-ticker", "Tornado Warning", "Extreme", "Tornado observed near Columbus", end))
	e.settle()
	if n := e.queryInt(`SELECT count(*) FROM alert_activations WHERE rule_id=$1 AND takeover_id IS NULL AND response_mode='ticker' AND cleared_at IS NULL`, rule); n != 1 {
		t.Fatalf("ticker activations = %d", n)
	}
	if n := e.queryInt(`SELECT count(*) FROM takeovers`); n != 0 {
		t.Fatalf("a ticker raised %d takeovers", n)
	}
	bar := e.ticker(lobby)
	if bar == nil || bar.Event != "Tornado Warning" || bar.Severity != "Extreme" || bar.HeightPX != 120 || bar.Speed != "fast" ||
		bar.DisplayMode != "push" || !strings.Contains(bar.Message, "Tornado observed near Columbus") || !bar.ExpiresAt.Equal(end) {
		t.Fatalf("lobby bar = %+v", bar)
	}
	if !e.legacyTicker(lobby) {
		t.Fatal("the Plugin API 1 manifest has no bar")
	}
	if e.ticker(gym) != nil {
		t.Fatal("an untargeted screen shows the bar")
	}
	shown := e.h.ManifestVersion(lobby)
	if shown <= before {
		t.Fatal("the bar did not revise the manifest")
	}

	// An extended warning reaches the bar through its new end alone.
	extended := end.Add(45 * time.Minute)
	e.nws.set(feature("alert-ticker", "Tornado Warning", "Extreme", "Tornado observed near Columbus", extended))
	e.poll()
	if bar := e.ticker(lobby); bar == nil || !bar.ExpiresAt.Equal(extended) {
		t.Fatalf("extended bar = %+v", bar)
	}
	revised := e.h.ManifestVersion(lobby)
	if revised <= shown {
		t.Fatal("the extension did not revise the manifest")
	}
	e.poll()
	if e.h.ManifestVersion(lobby) != revised {
		t.Fatal("an unchanged bar revised the manifest")
	}

	e.nws.set()
	e.poll()
	if e.ticker(lobby) != nil || e.legacyTicker(lobby) {
		t.Fatal("a cleared bar is still shown")
	}
	if e.h.ManifestVersion(lobby) <= revised {
		t.Fatal("clearing the bar did not revise the manifest")
	}
	if n := e.queryInt(`SELECT count(*) FROM alert_activations WHERE rule_id=$1 AND clear_reason='no_longer_active'`, rule); n != 1 {
		t.Fatal("the ticker activation was not cleared")
	}
}

// A rule may target Display Groups. The Takeover takes the groups, and a
// bar reaches every member.
func TestSyncGroupTargets(t *testing.T) {
	e := newEnv(t)
	e.install()
	lobby, cafe, gym := e.h.Screen("Lobby"), e.h.Screen("Cafeteria"), e.h.Screen("Gym")
	group := e.h.SyncGroup("Downstairs", lobby, cafe)
	playlist := e.h.ReadyPlaylist("Alert playlist")
	e.monitor("OH")
	takeoverRule := e.rule("Groups takeover", "sync_groups", []uuid.UUID{group}, playlistRule(playlist))
	tickerID := e.rule("Groups ticker", "sync_groups", []uuid.UUID{group}, tickerRule())
	e.nws.set(feature("alert-1", "Tornado Warning", "Extreme", "Take shelter now", e.clock.Now().Add(2*time.Hour)))
	e.settle()

	takeover := e.takeover("alert-1", takeoverRule)
	if n := e.queryInt(`SELECT count(*) FROM takeover_targets WHERE takeover_id=$1 AND target_type='group' AND screen_group_id=$2`, takeover, group); n != 1 {
		t.Fatalf("group targets = %d", n)
	}
	if n := e.queryInt(`SELECT count(*) FROM takeover_screen_states WHERE takeover_id=$1`, takeover); n != 2 {
		t.Fatalf("takeover screens = %d, want 2", n)
	}
	for _, screen := range []uuid.UUID{lobby, cafe} {
		if e.ticker(screen) == nil {
			t.Fatalf("group member %s shows no bar", screen)
		}
	}
	if e.ticker(gym) != nil || e.h.ShownTakeover(gym) != uuid.Nil {
		t.Fatal("a screen outside the group shows the alert")
	}
	_ = tickerID
}

// A rule change applies to the alerts it answers now: a new response
// releases the old one, and disabling or deleting a rule ends its alerts.
func TestRuleChangesApplyAtOnce(t *testing.T) {
	e := newEnv(t)
	e.install()
	lobby := e.h.Screen("Lobby")
	playlist := e.h.ReadyPlaylist("Alert playlist")
	e.monitor("OH")
	rule := e.rule("Tornado rule", "screens", []uuid.UUID{lobby}, playlistRule(playlist))
	e.nws.set(feature("alert-1", "Tornado Warning", "Extreme", "Take shelter now", e.clock.Now().Add(2*time.Hour)))
	e.settle()
	takeover := e.takeover("alert-1", rule)

	// Takeover to ticker: the Takeover ends at once and the early poll
	// shows the bar.
	e.updateRule(rule, "Tornado rule", "screens", []uuid.UUID{lobby}, tickerRule())
	e.settle()
	if status := e.queryString(`SELECT status FROM takeovers WHERE id=$1`, takeover); status != "cancelled" {
		t.Fatalf("takeover status after the change = %q", status)
	}
	if e.h.AuditCount("takeover.cancelled", takeover.String()) == 0 && e.h.ShownTakeover(lobby) != uuid.Nil {
		t.Fatal("the lobby still shows the takeover")
	}
	e.settle()
	if e.ticker(lobby) == nil {
		t.Fatal("the changed rule shows no bar")
	}
	if n := e.queryInt(`SELECT count(*) FROM alert_activations WHERE rule_id=$1 AND cleared_at IS NULL AND response_mode='ticker' AND takeover_id IS NULL`, rule); n != 1 {
		t.Fatalf("live ticker activations after the change = %d", n)
	}

	// Disabled: the bar leaves without waiting for a poll.
	e.updateRule(rule, "Tornado rule", "screens", []uuid.UUID{lobby}, map[string]any{"enabled": false, "responseMode": "ticker"})
	e.settle()
	if e.ticker(lobby) != nil {
		t.Fatal("a disabled rule still shows its bar")
	}
	if n := e.queryInt(`SELECT count(*) FROM alert_activations WHERE rule_id=$1 AND cleared_at IS NULL`, rule); n != 0 {
		t.Fatalf("a disabled rule keeps %d live alerts", n)
	}

	// Deleted: its Takeover ends.
	second := e.rule("Second rule", "screens", []uuid.UUID{lobby}, playlistRule(playlist))
	e.settle()
	secondTakeover := e.takeover("alert-1", second)
	if r := e.h.Serve("owner", http.MethodDelete, rulesPath+"/"+second.String(), ""); r.Status != http.StatusNoContent {
		t.Fatalf("delete rule = %d %v", r.Status, r.Body)
	}
	e.settle()
	if status := e.queryString(`SELECT status FROM takeovers WHERE id=$1`, secondTakeover); status != "cancelled" {
		t.Fatalf("takeover of a deleted rule status = %q", status)
	}
	if reason := e.queryString(`SELECT clear_reason FROM alert_activations WHERE rule_id=$1`, second); reason != "rule_deleted" {
		t.Fatalf("clear reason of a deleted rule = %q", reason)
	}
	if e.h.ShownTakeover(lobby) != uuid.Nil {
		t.Fatal("the lobby still shows an alert")
	}
}

// A rule disabled or deleted while an NWS request is outstanding must not
// start a Takeover after its change event has been delivered.
func TestRuleChangeDuringPoll(t *testing.T) {
	for _, action := range []string{"disable", "delete"} {
		t.Run(action, func(t *testing.T) {
			e := newEnv(t)
			e.install()
			lobby := e.h.Screen("Lobby")
			playlist := e.h.ReadyPlaylist("Alert playlist")
			e.monitor("OH")
			rule := e.rule("Tornado rule", "screens", []uuid.UUID{lobby}, playlistRule(playlist))
			e.settle()
			e.nws.set(feature("alert-late", "Tornado Warning", "Extreme", "Take shelter now", e.clock.Now().Add(time.Hour)))
			entered, release := make(chan struct{}), make(chan struct{})
			e.nws.mu.Lock()
			e.nws.entered, e.nws.release = entered, release
			e.nws.mu.Unlock()
			released := false
			defer func() {
				if !released {
					close(release)
				}
			}()
			finished := make(chan int, 1)
			go func() {
				finished <- e.h.Serve("owner", http.MethodPost, "/alerts/nws/poll", "").Status
			}()
			select {
			case <-entered:
			case <-time.After(5 * time.Second):
				t.Fatal("poll never reached NWS")
			}
			if action == "disable" {
				fields := playlistRule(playlist)
				fields["enabled"] = false
				e.updateRule(rule, "Tornado rule", "screens", []uuid.UUID{lobby}, fields)
			} else if r := e.h.Serve("owner", http.MethodDelete, rulesPath+"/"+rule.String(), ""); r.Status != http.StatusNoContent {
				t.Fatalf("delete rule = %d %v", r.Status, r.Body)
			}
			e.h.Deliver()
			close(release)
			released = true
			select {
			case status := <-finished:
				if status != http.StatusOK {
					t.Fatalf("poll status = %d", status)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("poll never completed")
			}
			if n := e.queryInt(`SELECT count(*) FROM alert_activations WHERE rule_id=$1 AND cleared_at IS NULL`, rule); n != 0 {
				t.Fatalf("stale rule started %d activations", n)
			}
			if n := e.queryInt(`SELECT count(*) FROM takeovers WHERE class='emergency' AND status='active'`); n != 0 {
				t.Fatalf("stale rule started %d emergency takeovers", n)
			}
		})
	}
}
