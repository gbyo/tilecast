package playbackplan

import (
	"context"
	"encoding/json"
	"os"
	"reflect"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/scheduling"
)

type forecastFixture struct {
	Name               string                `json:"name"`
	From               time.Time             `json:"from"`
	FallbackPlaylistID uuid.UUID             `json:"fallbackPlaylistId"`
	Schedules          []scheduling.Schedule `json:"schedules"`
	Segments           []forecastSegment     `json:"segments"`
}

type forecastSegment struct {
	Start      time.Time  `json:"start"`
	End        time.Time  `json:"end"`
	ScheduleID *uuid.UUID `json:"scheduleId,omitempty"`
	PlaylistID uuid.UUID  `json:"playlistId"`
}

// The Browser forecast and native local selection walk the same schedules to
// the same timeline. Native Players resolve these fixtures in
// crates/player-core/tests/schedule_contract.rs, and the Browser Host accepts
// them in apps/player-web/src/agenda.test.ts.
func TestBrowserForecastMatchesTheSharedScheduleTimeline(t *testing.T) {
	raw, err := os.ReadFile("../../../../packages/manifest-schema/schedule-forecast-fixtures.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures []forecastFixture
	if err = json.Unmarshal(raw, &fixtures); err != nil {
		t.Fatal(err)
	}
	for _, f := range fixtures {
		t.Run(f.Name, func(t *testing.T) {
			selectAt := func(_ context.Context, at time.Time) (CurrentPlan, error) {
				resolved := scheduling.Resolve(at, f.Schedules)
				plan := CurrentPlan{NextEvaluationAt: resolved.NextTransition}
				if resolved.Winner != nil {
					id := resolved.Winner.Schedule.ID
					plan.Selected = &Selection{Source: "schedule", ContentType: "playlist", ContentID: resolved.Winner.Schedule.PlaylistID, SelectionID: &id}
				} else {
					plan.Selected = &Selection{Source: "assignment", ContentType: "playlist", ContentID: f.FallbackPlaylistID}
				}
				return plan, nil
			}
			current, _ := selectAt(t.Context(), f.From)
			if current.NextEvaluationAt == nil {
				t.Fatal("fixture has no boundary inside the horizon")
			}
			upcoming, err := upcomingSelections(t.Context(), f.From, *current.NextEvaluationAt, selectAt)
			if err != nil {
				t.Fatal(err)
			}
			got := []forecastSegment{{Start: f.From, End: *current.NextEvaluationAt, ScheduleID: current.Selected.SelectionID, PlaylistID: current.Selected.ContentID}}
			for _, segment := range upcoming {
				got = append(got, forecastSegment{Start: segment.Start, End: segment.End, ScheduleID: segment.Selected.SelectionID, PlaylistID: segment.Selected.ContentID})
			}
			if !got[len(got)-1].End.Equal(f.From.Add(BrowserForecastHorizon)) {
				t.Fatalf("forecast ends at %s", got[len(got)-1].End)
			}
			if os.Getenv("TILECAST_PRINT_FORECAST") != "" {
				out, _ := json.Marshal(got)
				t.Logf("%s", out)
			}
			if !reflect.DeepEqual(normalize(got), normalize(f.Segments)) {
				t.Fatalf("forecast = %+v\nwant %+v", got, f.Segments)
			}
		})
	}
}

func normalize(segments []forecastSegment) []forecastSegment {
	out := make([]forecastSegment, len(segments))
	for i, s := range segments {
		out[i] = forecastSegment{Start: s.Start.UTC(), End: s.End.UTC(), ScheduleID: s.ScheduleID, PlaylistID: s.PlaylistID}
	}
	return out
}
