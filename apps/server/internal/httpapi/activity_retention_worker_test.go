package httpapi

import (
	"context"
	"testing"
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
	if retry := s.cleanupActivityBounded(context.Background(), 500); !retry {
		t.Fatal("overlapping sweep should request a later retry")
	}
}
