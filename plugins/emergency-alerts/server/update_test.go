package server_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

// update renders an NWS "Update": a new message that replaces earlier ones.
func update(id, severity, headline string, end time.Time, replaces ...string) string {
	return edited(feature(id, "Tornado Warning", severity, headline, end), func(properties map[string]any) {
		references := []map[string]string{}
		for _, replaced := range replaces {
			references = append(references, map[string]string{"@id": "https://api.weather.gov/alerts/" + replaced, "identifier": replaced})
		}
		properties["messageType"], properties["references"] = "Update", references
	})
}

func edited(raw string, edit func(properties map[string]any)) string {
	var document map[string]any
	_ = json.Unmarshal([]byte(raw), &document)
	edit(document["properties"].(map[string]any))
	encoded, _ := json.Marshal(document)
	return string(encoded)
}

func (e *env) activeTakeovers() int {
	e.t.Helper()
	return e.queryInt(`SELECT count(*) FROM takeovers WHERE class='emergency' AND status='active'`)
}

// The NWS replaces a warning that stays in force with an update under a new
// identifier. The response continues: with the same end the same Takeover
// stays, and with a later end a successor takes over at once.
func TestUpdatedWarningKeepsItsTakeover(t *testing.T) {
	e := newEnv(t)
	e.install()
	lobby := e.h.Screen("Lobby")
	e.monitor("OH")
	rule := e.rule("Built-in", "screens", []uuid.UUID{lobby}, nil)
	end := e.clock.Now().Add(time.Hour)
	e.nws.set(feature("alert-1", "Tornado Warning", "Extreme", "Tornado observed near Columbus", end))
	e.settle()
	first := e.takeover("alert-1", rule)

	e.nws.set(update("alert-2", "Extreme", "Tornado now near Dublin", end, "alert-1"))
	e.poll()
	if e.takeover("alert-2", rule) != first || e.h.ShownTakeover(lobby) != first {
		t.Fatal("an update with the same end replaced the takeover")
	}
	var dataSource uuid.UUID
	if err := e.h.Pool.QueryRow(e.h.Ctx, `SELECT data_source_id FROM alert_rule_presentations WHERE rule_id=$1`, rule).Scan(&dataSource); err != nil {
		t.Fatal(err)
	}
	if payload := string(e.h.DataSourcePayload(dataSource)); !strings.Contains(payload, "Tornado now near Dublin") {
		t.Fatalf("the screen does not show the update: %s", payload)
	}

	later := end.Add(time.Hour)
	e.nws.set(update("alert-3", "Extreme", "Warning extended", later, "alert-2", "alert-1"))
	e.poll()
	extended := e.takeover("alert-3", rule)
	if extended == first || e.h.ShownTakeover(lobby) != extended || e.activeTakeovers() != 1 {
		t.Fatalf("extended takeover = %s (first %s), active %d", extended, first, e.activeTakeovers())
	}
	if n := e.queryInt(`SELECT count(*) FROM takeovers WHERE id=$1 AND expires_at=$2`, extended, later); n != 1 {
		t.Fatal("the takeover does not end with the extended warning")
	}
	if n := e.queryInt(`SELECT count(*) FROM alert_activations`); n != 1 {
		t.Fatalf("activations = %d, want the one that carried over", n)
	}

	e.nws.set()
	e.poll()
	if e.h.ShownTakeover(lobby) != uuid.Nil || e.activeTakeovers() != 0 {
		t.Fatal("the takeover outlived the warning")
	}
}

// A warning first seen as an update is answered like any other.
func TestUpdateStartsAResponse(t *testing.T) {
	e := newEnv(t)
	e.install()
	lobby := e.h.Screen("Lobby")
	e.monitor("OH")
	e.rule("Built-in", "screens", []uuid.UUID{lobby}, nil)
	e.nws.set(update("alert-2", "Extreme", "Still in force", e.clock.Now().Add(time.Hour), "alert-never-seen"))
	e.settle()
	if e.activeTakeovers() != 1 || e.h.ShownTakeover(lobby) == uuid.Nil {
		t.Fatal("an update did not raise a takeover")
	}
}

// An update does not undo an operator's decision to end the Takeover, unless
// the warning became more severe.
func TestUpdateRespectsAnEndedTakeover(t *testing.T) {
	e := newEnv(t)
	e.install()
	lobby := e.h.Screen("Lobby")
	e.monitor("OH")
	e.rule("Built-in", "screens", []uuid.UUID{lobby}, nil)
	end := e.clock.Now().Add(time.Hour)
	e.nws.set(feature("alert-1", "Tornado Warning", "Severe", "Tornado possible", end))
	e.settle()
	if _, err := e.h.Pool.Exec(e.h.Ctx, `UPDATE takeovers SET status='cancelled',cancelled_at=now()`); err != nil {
		t.Fatal(err)
	}
	e.nws.set(update("alert-2", "Severe", "Extended", end.Add(time.Hour), "alert-1"))
	e.poll()
	if e.activeTakeovers() != 0 {
		t.Fatal("an update raised a takeover an operator had ended")
	}
	e.nws.set(update("alert-3", "Extreme", "Tornado on the ground", end.Add(time.Hour), "alert-2"))
	e.poll()
	if e.activeTakeovers() != 1 {
		t.Fatal("a more severe update did not raise a takeover")
	}
}

// Updates do not restart the rule's maximum duration.
func TestUpdatesKeepTheMaximumDuration(t *testing.T) {
	e := newEnv(t)
	e.install()
	lobby := e.h.Screen("Lobby")
	e.monitor("OH")
	rule := e.rule("Short", "screens", []uuid.UUID{lobby}, map[string]any{"maximumDurationMinutes": 5})
	end := e.clock.Now().Add(6 * time.Hour)
	e.nws.set(feature("alert-1", "Tornado Warning", "Extreme", "First", end))
	e.settle()
	first := e.takeover("alert-1", rule)
	e.nws.set(update("alert-2", "Extreme", "Second", end.Add(time.Hour), "alert-1"))
	e.poll()
	if e.takeover("alert-2", rule) != first {
		t.Fatal("an update restarted the maximum duration")
	}
	e.poll()
	e.poll()
	e.nws.set(update("alert-3", "Extreme", "Third", end.Add(2*time.Hour), "alert-2"))
	e.poll()
	if n := e.queryInt(`SELECT count(*) FROM takeovers`); n != 1 {
		t.Fatalf("takeovers after the maximum duration = %d, want 1", n)
	}
}

// A bar takes the text of the update and never disappears between the two.
func TestUpdatedWarningKeepsItsBar(t *testing.T) {
	e := newEnv(t)
	e.install()
	lobby := e.h.Screen("Lobby")
	e.monitor("OH")
	e.rule("Ticker", "screens", []uuid.UUID{lobby}, tickerRule())
	end := e.clock.Now().Add(time.Hour)
	e.nws.set(feature("alert-1", "Tornado Warning", "Extreme", "First text", end))
	e.settle()
	before := e.h.ManifestVersion(lobby)
	e.nws.set(update("alert-2", "Extreme", "Second text", end.Add(time.Hour), "alert-1"))
	e.poll()
	bar := e.ticker(lobby)
	if bar == nil || !strings.Contains(bar.Message, "Second text") || !bar.ExpiresAt.Equal(end.Add(time.Hour)) {
		t.Fatalf("bar = %+v", bar)
	}
	if version := e.h.ManifestVersion(lobby); version != before+1 {
		t.Fatalf("manifest version = %d, want one change after %d", version, before)
	}
}

// The feed keeps listing cancelled and replaced alerts with their original
// end and the urgency "Past". They are not in force.
func TestPastAlertsAreNotAnswered(t *testing.T) {
	e := newEnv(t)
	e.install()
	lobby := e.h.Screen("Lobby")
	e.monitor("OH")
	e.rule("Any urgency", "screens", []uuid.UUID{lobby}, map[string]any{"minimumUrgency": "Unknown"})
	e.nws.set(edited(feature("alert-1", "Tornado Warning", "Extreme", "The Tornado Warning has been cancelled.", e.clock.Now().Add(time.Hour)),
		func(properties map[string]any) { properties["urgency"] = "Past" }))
	e.settle()
	if e.activeTakeovers() != 0 {
		t.Fatal("a cancelled alert raised a takeover")
	}
}

// When an update cannot be applied, the response to the warning it replaces
// stays: the warning is still in force.
func TestFailedUpdateKeepsTheRunningTakeover(t *testing.T) {
	e := newEnv(t)
	e.install()
	lobby := e.h.Screen("Lobby")
	playlist := e.h.ReadyPlaylist("Alert playlist")
	e.monitor("OH")
	rule := e.rule("Custom", "screens", []uuid.UUID{lobby}, playlistRule(playlist))
	end := e.clock.Now().Add(time.Hour)
	e.nws.set(feature("alert-1", "Tornado Warning", "Extreme", "First", end))
	e.settle()
	first := e.takeover("alert-1", rule)
	if _, err := e.h.Pool.Exec(e.h.Ctx, `UPDATE playlists SET deleted_at=now() WHERE id=$1`, playlist); err != nil {
		t.Fatal(err)
	}
	e.nws.set(update("alert-2", "Extreme", "Extended", end.Add(time.Hour), "alert-1"))
	e.poll()
	if status := e.queryString(`SELECT status FROM takeovers WHERE id=$1`, first); status != "active" {
		t.Fatalf("takeover after a failed update = %q", status)
	}
	if r := e.h.Serve("owner", http.MethodPost, "/alerts/nws/poll", ""); r.Status != http.StatusBadGateway {
		t.Fatalf("poll = %d, want the failure reported", r.Status)
	}
}
