package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
)

func visitorEvent(sequence int64, at time.Time, session string, metadata map[string]any) playerActivityEventInput {
	return playerActivityEventInput{
		ID: uuid.New(), Sequence: sequence, EventType: visitorSessionEvent, Category: "playback", OccurredAt: at, PlayerTimezone: "UTC",
		ActivitySessionID: session, SessionType: "interaction", TerminalReason: "idle_timeout", Result: "completed",
		PresentationType: "layout", PresentationID: uuid.NewString(), DurationMS: int64Pointer(60_000), Metadata: metadata,
	}
}

func TestVisitorSessionEventIsClosed(t *testing.T) {
	now := time.Now().UTC()
	layout, placement := uuid.New(), uuid.New()
	event := visitorEvent(1, now, "visit", map[string]any{
		"pages": 3, "x": 12, "note": "typed by a visitor",
		"actions": []any{
			map[string]any{"layoutId": layout.String(), "placementId": placement.String(), "count": 2, "at": "10:00", "y": 5},
			map[string]any{"layoutId": layout.String(), "placementId": placement.String(), "count": 1},
			map[string]any{"layoutId": layout.String(), "placementId": placement.String(), "count": -4},
		},
	})
	if err := normalizePlayerActivity(&event, now); err != nil {
		t.Fatal(err)
	}
	stored, err := json.Marshal(event.Metadata)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"actions":[{"layoutId":"` + layout.String() + `","placementId":"` + placement.String() + `","count":3}],"pages":3}`
	if string(stored) != want {
		t.Fatalf("metadata = %s, want %s", stored, want)
	}

	// The type and the event name each other, so a visit is never a play.
	for name, change := range map[string]func(*playerActivityEventInput){
		"a play with the visitor type":   func(event *playerActivityEventInput) { event.EventType = "content.completed" },
		"a visit with a playback type":   func(event *playerActivityEventInput) { event.SessionType = sessionTypePlaylistItem },
		"a visit without a session type": func(event *playerActivityEventInput) { event.SessionType = "" },
	} {
		wrong := visitorEvent(1, now, "visit", nil)
		change(&wrong)
		if normalizePlayerActivity(&wrong, now) == nil {
			t.Errorf("%s was accepted", name)
		}
	}

	many := make([]any, 0, maximumVisitorActions+5)
	for range maximumVisitorActions + 5 {
		many = append(many, map[string]any{"layoutId": uuid.NewString(), "placementId": uuid.NewString(), "count": 1})
	}
	if got := len(visitorSessionMetadataOf(map[string]any{"actions": many}).Actions); got != maximumVisitorActions {
		t.Fatalf("kept %d actions, want %d", got, maximumVisitorActions)
	}
}

func TestVisitorSessionsAreReportedOutsideProofOfPlay(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		ctx := context.Background()
		inScope, outOfScope, scoped := scopedActivityFixture(t, env)
		scoped = scopedAdministrator(t, env, scoped)
		if _, err := env.pool.Exec(ctx, `DELETE FROM playback_sessions`); err != nil {
			t.Fatal(err)
		}
		start := time.Now().UTC().Add(-time.Hour).Truncate(time.Microsecond)
		layout, revision, menu, removed := uuid.New(), uuid.New(), uuid.New(), uuid.New()
		document := `{"placements":[{"id":"` + menu.String() + `","interaction":{"label":"Lunch menu"}}]}`
		if _, err := env.pool.Exec(ctx, `INSERT INTO layouts(id,organization_id,name,orientation,canvas_width,canvas_height,draft_document) SELECT $1,id,'Lobby home','landscape',1920,1080,$2 FROM organization_settings`, layout, document); err != nil {
			t.Fatal(err)
		}
		if _, err := env.pool.Exec(ctx, `INSERT INTO layout_revisions(id,layout_id,revision,document,document_sha256) VALUES($1,$2,1,$3,repeat('0',64))`, revision, layout, document); err != nil {
			t.Fatal(err)
		}
		if _, err := env.pool.Exec(ctx, `UPDATE layouts SET published_revision_id=$1 WHERE id=$2`, revision, layout); err != nil {
			t.Fatal(err)
		}
		used := func(placement uuid.UUID, count int) map[string]any {
			return map[string]any{"layoutId": layout.String(), "placementId": placement.String(), "count": count}
		}
		first := visitorEvent(1, start, "visit-1", map[string]any{"pages": 4, "actions": []any{used(menu, 3), used(removed, 1)}})
		second := visitorEvent(2, start.Add(time.Minute), "visit-2", map[string]any{"pages": 1, "actions": []any{used(menu, 1)}})
		second.DurationMS = int64Pointer(20_000)
		// The same visit with another event ID, as after a lost journal position.
		repeated := visitorEvent(3, start.Add(2*time.Minute), "visit-1", map[string]any{"pages": 9})
		postActivityBatch(t, env, playerActivityBatchInput{Events: []playerActivityEventInput{first, second, repeated}}, http.StatusAccepted)
		if _, err := env.pool.Exec(ctx, `INSERT INTO visitor_sessions(id,screen_id,activity_session_id,started_at,ended_at,duration_ms,end_reason,pages) VALUES($1,$2,'other',$3,$3,1000,'idle_timeout',1)`, uuid.New(), outOfScope, start); err != nil {
			t.Fatal(err)
		}

		var plays, raw int
		if err := env.pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM playback_sessions),(SELECT count(*) FROM player_activity_events WHERE session_type='interaction' AND category='playback')`).Scan(&plays, &raw); err != nil {
			t.Fatal(err)
		}
		if plays != 0 || raw != 3 {
			t.Fatalf("plays=%d events=%d, want no play and all three events", plays, raw)
		}

		report := func(session auth.Session, query string) visitorReport {
			t.Helper()
			var data visitorReport
			decodeActivityData(t, callScopedActivity(t, env.server.activityVisitors, session, http.MethodGet, "/api/v1/activity/visitors?range=24h"+query, nil), &data)
			return data
		}
		if owner := report(env.owner, ""); owner.Sessions != 3 || len(owner.Screens) != 2 {
			t.Fatalf("owner report = %+v, want every screen", owner)
		}
		got := report(scoped, "")
		if got.Sessions != 2 || got.AverageDurationMS != 40_000 || got.AveragePages != 2.5 || got.Actions != 5 {
			t.Fatalf("scoped totals = %+v", got)
		}
		if len(got.Screens) != 1 || got.Screens[0].ScreenID != inScope || got.Screens[0].Actions != 5 {
			t.Fatalf("scoped screens = %+v, want only the in-scope screen", got.Screens)
		}
		wantActions := []visitorActionReport{
			{LayoutID: layout, LayoutName: "Lobby home", PlacementID: menu, Label: "Lunch menu", Uses: 4, Sessions: 2},
			{LayoutID: layout, LayoutName: "Lobby home", PlacementID: removed, Uses: 1, Sessions: 1},
		}
		if len(got.TopActions) != 2 || got.TopActions[0] != wantActions[0] || got.TopActions[1] != wantActions[1] {
			t.Fatalf("actions = %+v, want %+v", got.TopActions, wantActions)
		}
		if one := report(env.owner, "&screen="+outOfScope.String()); one.Sessions != 1 || one.TopActions == nil {
			t.Fatalf("screen filter = %+v", one)
		}
		if response := callScopedActivity(t, env.server.activityVisitors, env.owner, http.MethodGet, "/api/v1/activity/visitors?screen=lobby", nil); response.Code != http.StatusUnprocessableEntity {
			t.Fatalf("invalid screen filter answered %d", response.Code)
		}
	})
}
