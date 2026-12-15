package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"
)

func screenStatusFor(t *testing.T, env activityTestEnvironment) screenCurrentStatus {
	t.Helper()
	request := httptest.NewRequest(http.MethodGet, "/api/v1/activity/screens/"+env.screenID.String()+"/timeline?range=24h", nil)
	request = requestWithTestPrincipal(request, env.owner)
	response := httptest.NewRecorder()
	env.server.screenTimeline(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("timeline status=%d body=%s", response.Code, response.Body.String())
	}
	var envelope struct {
		Data screenTimelineResponse `json:"data"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &envelope); err != nil {
		t.Fatal(err)
	}
	return envelope.Data.Status
}

// Guided setup reads which presentation the open root session reports. A
// child item, a closed session, or an earlier presentation must not be taken
// for it.
func TestScreenStatusReportsTheOpenRootPresentationSession(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		if status := screenStatusFor(t, env); status.PresentationSession != nil {
			t.Fatalf("session before any report = %+v", status.PresentationSession)
		}
		now := time.Now().UTC().Add(-2 * time.Minute).Truncate(time.Microsecond)
		three, four := int64(3), int64(4)
		postActivityBatch(t, env, playerActivityBatchInput{Events: []playerActivityEventInput{
			{ID: uuid.New(), Sequence: 1, EventType: "presentation.started", OccurredAt: now, PlayerTimezone: "UTC", SessionType: "presentation", PresentationType: "playlist", PresentationID: "previous", ActivitySessionID: "root-previous", ManifestVersion: &three, TriggerContext: "direct", Result: "playing"},
		}}, http.StatusAccepted)
		status := screenStatusFor(t, env)
		if status.PresentationSession == nil || status.PresentationSession.PresentationID != "previous" ||
			status.PresentationSession.ManifestVersion == nil || *status.PresentationSession.ManifestVersion != 3 ||
			status.PresentationSession.Trigger != "direct" {
			t.Fatalf("first session = %+v", status.PresentationSession)
		}

		postActivityBatch(t, env, playerActivityBatchInput{Events: []playerActivityEventInput{
			{ID: uuid.New(), Sequence: 2, EventType: "presentation.stopped", OccurredAt: now.Add(30 * time.Second), PlayerTimezone: "UTC", SessionType: "presentation", PresentationType: "playlist", PresentationID: "previous", ActivitySessionID: "root-previous", ManifestVersion: &three, TerminalReason: "direct_assignment_change", Result: "partial"},
			{ID: uuid.New(), Sequence: 3, EventType: "presentation.started", OccurredAt: now.Add(31 * time.Second), PlayerTimezone: "UTC", SessionType: "presentation", PresentationType: "playlist", PresentationID: "intended", ActivitySessionID: "root-intended", ManifestVersion: &four, TriggerContext: "direct", Result: "playing"},
			{ID: uuid.New(), Sequence: 4, EventType: "content.started", OccurredAt: now.Add(32 * time.Second), PlayerTimezone: "UTC", SessionType: "playlist_item", PresentationType: "playlist", PresentationID: "intended", ParentSessionID: "root-intended", ContentType: "image", ContentID: "photo", ActivitySessionID: "child", ManifestVersion: &four, Result: "playing"},
		}}, http.StatusAccepted)
		if _, err := env.pool.Exec(context.Background(), `
			INSERT INTO screen_player_status(screen_id,active_manifest_version,pending_manifest_version,playback_state)
			VALUES($1,5,6,'playing')
			ON CONFLICT (screen_id) DO UPDATE SET active_manifest_version=5,pending_manifest_version=6,playback_state='playing'`, env.screenID); err != nil {
			t.Fatal(err)
		}
		status = screenStatusFor(t, env)
		session := status.PresentationSession
		if session == nil || session.PresentationID != "intended" || session.PresentationType != "playlist" ||
			session.ManifestVersion == nil || *session.ManifestVersion != 4 {
			t.Fatalf("current session = %+v", session)
		}
		if status.ActiveManifestVersion == nil || *status.ActiveManifestVersion != 5 ||
			status.PendingManifestVersion == nil || *status.PendingManifestVersion != 6 {
			t.Fatalf("manifest versions active=%v pending=%v", status.ActiveManifestVersion, status.PendingManifestVersion)
		}

		postActivityBatch(t, env, playerActivityBatchInput{Events: []playerActivityEventInput{
			{ID: uuid.New(), Sequence: 5, EventType: "presentation.stopped", OccurredAt: now.Add(60 * time.Second), PlayerTimezone: "UTC", SessionType: "presentation", PresentationType: "playlist", PresentationID: "intended", ActivitySessionID: "root-intended", ManifestVersion: &four, TerminalReason: "player_restart", Result: "partial"},
		}}, http.StatusAccepted)
		if status := screenStatusFor(t, env); status.PresentationSession != nil {
			t.Fatalf("closed session still reported = %+v", status.PresentationSession)
		}
	})
}
