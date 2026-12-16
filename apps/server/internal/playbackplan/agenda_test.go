package playbackplan

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestAgendaCoalescesUnchangedSelectionAcrossCheckpoints(t *testing.T) {
	from := time.Date(2027, 3, 13, 23, 0, 0, 0, time.UTC)
	to := from.Add(7 * 24 * time.Hour)
	calls := 0
	segments, err := agendaSegments(t.Context(), from, to, func(context.Context, time.Time) (CurrentPlan, error) {
		calls++
		return CurrentPlan{}, nil
	})
	if err != nil || calls != 7 || len(segments) != 1 || segments[0].Selected != nil ||
		!segments[0].Start.Equal(from) || !segments[0].End.Equal(to) {
		t.Fatalf("segments=%#v calls=%d err=%v", segments, calls, err)
	}
}

func TestBrowserForecastBoundsAndExpiry(t *testing.T) {
	at := time.Date(2026, 11, 1, 5, 50, 0, 0, time.UTC)
	next := at.Add(5 * time.Minute)
	end := next.Add(10 * time.Minute)
	calls := 0
	read := func(_ context.Context, instant time.Time) (CurrentPlan, error) {
		calls++
		if instant.Before(end) {
			return CurrentPlan{Selected: &Selection{Source: "takeover"}, NextEvaluationAt: &end, Candidates: []SelectionCandidate{{Source: "schedule", Status: "superseded"}}}, nil
		}
		return CurrentPlan{Selected: &Selection{Source: "schedule"}}, nil
	}
	segments, err := upcomingSelections(t.Context(), at, next, read)
	if err != nil || calls != 2 || len(segments) != 2 || !segments[0].Start.Equal(next) || !segments[0].End.Equal(end) || segments[0].Selected.Source != "takeover" || len(segments[0].Superseded) != 0 || !segments[1].Start.Equal(end) || segments[1].Selected.Source != "schedule" || !segments[1].End.Equal(at.Add(BrowserForecastHorizon)) {
		t.Fatalf("forecast = %+v, %v", segments, err)
	}
	if distant, err := upcomingSelections(t.Context(), at, at.Add(BrowserForecastHorizon), read); err != nil || distant != nil || calls != 2 {
		t.Fatalf("distant forecast = %+v, %v", distant, err)
	}
}

// A schedule denser than the evaluation budget gets a shorter horizon: the
// boundaries that were evaluated, exactly, and nothing guessed past them.
func TestBrowserForecastTruncatesAtTheEvaluationBudget(t *testing.T) {
	at := time.Date(2026, 11, 1, 5, 50, 0, 0, time.UTC)
	next := at.Add(time.Minute)
	calls := 0
	dense, err := upcomingSelections(t.Context(), at, next, func(_ context.Context, instant time.Time) (CurrentPlan, error) {
		calls++
		boundary := instant.Add(time.Minute)
		source := "schedule"
		if calls%2 == 0 {
			source = "assignment"
		}
		return CurrentPlan{Selected: &Selection{Source: source}, NextEvaluationAt: &boundary}, nil
	})
	if err != nil || calls != BrowserForecastEvaluations || len(dense) != BrowserForecastEvaluations {
		t.Fatalf("dense forecast = %d segments, %d reads, %v", len(dense), calls, err)
	}
	for i, segment := range dense {
		start := next.Add(time.Duration(i) * time.Minute)
		if !segment.Start.Equal(start) || !segment.End.Equal(start.Add(time.Minute)) {
			t.Fatalf("segment %d = %+v", i, segment)
		}
	}
}

func TestAgendaRejectsExcessBoundariesWithoutPartialResults(t *testing.T) {
	from := time.Now()
	segments, err := agendaSegments(t.Context(), from, from.Add(time.Hour), func(_ context.Context, at time.Time) (CurrentPlan, error) {
		next := at.Add(time.Second)
		return CurrentPlan{NextEvaluationAt: &next}, nil
	})
	if segments != nil || !errors.Is(err, ErrAgendaTooManyChanges) {
		t.Fatalf("segments=%#v err=%v", segments, err)
	}
}
