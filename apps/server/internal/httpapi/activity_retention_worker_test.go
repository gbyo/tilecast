package httpapi

import (
	"context"
	"testing"
	"time"
)

func TestActivityRetentionRequestsCoalesce(t *testing.T) {
	s := &server{activityRetentionWake: make(chan struct{}, 1)}
	for i := 0; i < 100; i++ {
		s.requestActivityRetention()
	}
	if got := len(s.activityRetentionWake); got != 1 {
		t.Fatalf("queued retention requests = %d, want 1", got)
	}
	<-s.activityRetentionWake
	s.requestActivityRetention()
	if got := len(s.activityRetentionWake); got != 1 {
		t.Fatalf("queued retention requests after drain = %d, want 1", got)
	}
}

func TestActivityRetentionSkipsOverlappingSweep(t *testing.T) {
	// No database is configured: touching it while another sweep owns the
	// mutex would panic. An overlapping caller must instead return promptly.
	s := &server{}
	s.activityRetentionMu.Lock()
	defer s.activityRetentionMu.Unlock()
	if result := s.cleanupActivityBounded(context.Background(), 500); result != activitySweepFailed {
		t.Fatal("overlapping sweep should request a later retry")
	}
}

func TestActivityRetentionDelaysFailuresLongerThanABacklog(t *testing.T) {
	for result, want := range map[activitySweep]time.Duration{
		activitySweepDone:    activityRetentionInterval,
		activitySweepBacklog: activityRetentionCooldown,
		activitySweepFailed:  activityRetentionRetry,
	} {
		if next, _ := activityRetentionDelay(result); next != want {
			t.Errorf("delay after %d = %s, want %s", result, next, want)
		}
	}
}
