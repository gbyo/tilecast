package demo

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/playbackplan"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
)

func TestStateHistoryIsContiguousDeterministicAndMostlyUp(t *testing.T) {
	screen := uuid.MustParse("de300003-0000-4000-8000-000000000001")
	until := time.Date(2026, 9, 30, 12, 0, 0, 0, time.UTC)
	from := until.Add(-historyDays * 24 * time.Hour)

	for _, silent := range []bool{false, true} {
		history := stateHistory(screen, from, until, silent)
		if len(history) < 3 {
			t.Fatalf("silent=%v: want a varied timeline, got %d intervals", silent, len(history))
		}
		if !history[0].Start.Equal(from) {
			t.Fatalf("silent=%v: history starts at %s, want %s", silent, history[0].Start, from)
		}
		var up, total time.Duration
		for i, interval := range history {
			last := i == len(history)-1
			if interval.End == nil {
				if !silent || !last {
					t.Fatalf("silent=%v: interval %d is open; only a silent screen's last one may be", silent, i)
				}
				if interval.State != "healthy" || !interval.Start.Before(until) {
					t.Fatalf("silent screen must end on a healthy interval opened before its last contact, got %+v", interval)
				}
				continue
			}
			if !interval.End.After(interval.Start) {
				t.Fatalf("silent=%v: interval %d is empty or reversed", silent, i)
			}
			if !last && !history[i+1].Start.Equal(*interval.End) {
				t.Fatalf("silent=%v: gap or overlap after interval %d", silent, i)
			}
			if interval.End.After(until) {
				t.Fatalf("silent=%v: interval %d runs past %s", silent, i, until)
			}
			if interval.State == "healthy" {
				up += interval.End.Sub(interval.Start)
			}
			total += interval.End.Sub(interval.Start)
		}
		if !silent && !history[len(history)-1].End.Equal(until) {
			t.Fatalf("a simulated screen's history must end exactly at the seed")
		}
		if share := float64(up) / float64(total); share < 0.95 || share >= 1 {
			t.Fatalf("silent=%v: healthy share %.3f, want high but imperfect", silent, share)
		}
	}

	first := stateHistory(screen, from, until, false)
	again := stateHistory(screen, from, until, false)
	if len(first) != len(again) || !first[len(first)/2].Start.Equal(again[len(again)/2].Start) {
		t.Fatal("the same screen must get the same history on every reset")
	}
	other := stateHistory(uuid.MustParse("de300003-0000-4000-8000-000000000002"), from, until, false)
	if len(other) == len(first) && other[1].Start.Equal(first[1].Start) {
		t.Fatal("different screens should not share one identical timeline")
	}
}

func TestShowcaseHistoryEndsHealthyWithVisibleRecentFaults(t *testing.T) {
	until := time.Date(2026, 9, 30, 12, 0, 0, 0, time.UTC)
	from := until.Add(-historyDays * 24 * time.Hour)
	dayAgo := until.Add(-24 * time.Hour)
	for _, screen := range []uuid.UUID{IDs.MainHallway, IDs.CafeteriaWest, IDs.Library, IDs.StadiumConcourse} {
		history := showcaseHistory(screen, from, until)
		if !history[0].Start.Equal(from) || !history[len(history)-1].End.Equal(until) {
			t.Fatalf("%s: history spans %s to %s", screen, history[0].Start, *history[len(history)-1].End)
		}
		if last := history[len(history)-1]; last.State != "healthy" {
			t.Fatalf("%s: a showcase screen must be healthy now, got %s", screen, last.State)
		}
		recent := 0
		for i, interval := range history {
			if !interval.End.After(interval.Start) {
				t.Fatalf("%s: interval %d is empty or reversed", screen, i)
			}
			if i > 0 && !history[i-1].End.Equal(interval.Start) {
				t.Fatalf("%s: gap or overlap before interval %d", screen, i)
			}
			if i > 0 && history[i-1].State == interval.State && history[i-1].Reason == interval.Reason {
				t.Fatalf("%s: intervals %d and %d should be one", screen, i-1, i)
			}
			if interval.State != "healthy" && !interval.Start.Before(dayAgo) {
				recent++
			}
		}
		if recent != len(showcaseRecentFaults[screen]) {
			t.Fatalf("%s: %d faults in the last day, want %d", screen, recent, len(showcaseRecentFaults[screen]))
		}
		faults := replayedFaults(history, until)
		if len(faults) != recent {
			t.Fatalf("%s: the replay honors %d faults, want %d", screen, len(faults), recent)
		}
	}
}

type fakePlanner struct {
	schedule  uuid.UUID
	from, end time.Time
}

// At selects the schedule between from and end and the direct assignment
// otherwise, with a reevaluation boundary every hour and at each edge.
func (p fakePlanner) At(_ context.Context, screen uuid.UUID, at time.Time) (playbackplan.CurrentPlan, error) {
	next := at.Truncate(time.Hour).Add(time.Hour)
	for _, edge := range []time.Time{p.from, p.end} {
		if edge.After(at) && edge.Before(next) {
			next = edge
		}
	}
	selected := &playbackplan.Selection{Source: "assignment", ContentType: "playlist", ContentID: uuid.New()}
	if !at.Before(p.from) && at.Before(p.end) {
		selected = &playbackplan.Selection{Source: "schedule", ContentType: "layout", ContentID: uuid.New(), SelectionID: &p.schedule}
	}
	return playbackplan.CurrentPlan{ScreenID: screen, At: at, Selected: selected, NextEvaluationAt: &next}, nil
}

func TestExpectedWindowsFollowSelectionChangesOnly(t *testing.T) {
	until := time.Date(2026, 9, 30, 12, 0, 0, 0, time.UTC)
	from := until.Add(-historyWindow)
	planner := fakePlanner{schedule: uuid.New(), from: until.Add(-5*time.Hour + 15*time.Minute), end: until.Add(-3 * time.Hour)}
	windows, err := expectedWindows(context.Background(), planner, uuid.New(), from, until)
	if err != nil {
		t.Fatal(err)
	}
	if len(windows) != 3 {
		t.Fatalf("hourly reevaluation must not split one selection: got %d windows", len(windows))
	}
	if !windows[0].Start.Equal(from) || !windows[2].End.Equal(until) {
		t.Fatalf("windows span %s to %s", windows[0].Start, windows[2].End)
	}
	if windows[1].ScheduleID == nil || *windows[1].ScheduleID != planner.schedule || windows[1].Trigger != "schedule" ||
		!windows[1].Start.Equal(planner.from) || !windows[1].End.Equal(planner.end) {
		t.Fatalf("schedule window = %+v", windows[1])
	}
	if windows[0].Trigger != "direct_fallback" || windows[0].ScheduleID != nil {
		t.Fatalf("assignment window = %+v", windows[0])
	}
	if got := supersedeReason(windows[0].ScheduleID, windows[1].ScheduleID); got != "schedule_started" {
		t.Fatalf("reason into the schedule = %s", got)
	}
	if got := supersedeReason(windows[1].ScheduleID, windows[2].ScheduleID); got != "schedule_ended" {
		t.Fatalf("reason out of the schedule = %s", got)
	}
}

func TestFaultEventsEndOpenSessionsWithTheFaultsReason(t *testing.T) {
	at := time.Date(2026, 9, 30, 3, 0, 0, 0, time.UTC)
	open := func() *screenState {
		item := playlists.ManifestItem{ID: uuid.New(), AssetType: "image"}
		return &screenState{
			sequence: 10, presentationSession: uuid.New(), presentationKey: "p", presentationStart: at.Add(-time.Hour),
			contentSession: uuid.New(), contentStart: at.Add(-time.Minute), playing: nowPlaying{Item: &item},
		}
	}
	for _, test := range []struct {
		state, content, contentResult, reason string
	}{
		{"offline", "content.completed", "partial", "player_restart"},
		{"degraded", "content.failed", "failed", "renderer_failure"},
	} {
		state := open()
		events := faultEvents(state, historyInterval{State: test.state, Start: at}, 4, at)
		if len(events) != 2 || events[0]["eventType"] != test.content || events[0]["result"] != test.contentResult ||
			events[1]["eventType"] != "presentation.stopped" || events[1]["result"] != "partial" {
			t.Fatalf("%s: events = %v", test.state, events)
		}
		for _, event := range events {
			if event["terminalReason"] != test.reason {
				t.Fatalf("%s: terminal reason %v, want %s", test.state, event["terminalReason"], test.reason)
			}
		}
		if state.presentationSession != uuid.Nil || state.contentSession != uuid.Nil || state.playing.Item != nil || state.sequence != 12 {
			t.Fatalf("%s: the fault must leave nothing open, state = %+v", test.state, state)
		}
	}
}
