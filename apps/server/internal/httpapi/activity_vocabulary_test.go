package httpapi

import (
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/activityreport"
)

// The database holds its own copy of the closed vocabularies. A name that only
// Go knows passes validation and then fails the whole batch, which the Player
// sends again without end.
func TestDatabaseAcceptsEveryTerminalReason(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		start := time.Now().UTC().Add(-time.Hour).Truncate(time.Microsecond)
		for index, reason := range activityreport.TerminalReasons() {
			at, id := start.Add(time.Duration(index)*time.Minute), uuid.NewString()
			event := func(kind, result string, sequence int, at time.Time) playerActivityEventInput {
				return playerActivityEventInput{
					ID: uuid.New(), Sequence: int64(index*2 + sequence), EventType: kind, OccurredAt: at, Result: result,
					ActivitySessionID: id, SessionType: sessionTypePlaylistItem, ContentType: "widget", ContentID: "item", PlaylistItemID: "item",
				}
			}
			ended := event("content.completed", "partial", 2, at.Add(30*time.Second))
			ended.TerminalReason, ended.DurationMS = reason, int64Pointer(30_000)
			t.Run(reason, func(t *testing.T) {
				postActivityBatch(t, env, playerActivityBatchInput{Events: []playerActivityEventInput{event("content.started", "playing", 1, at), ended}}, http.StatusAccepted)
			})
		}
	})
}
