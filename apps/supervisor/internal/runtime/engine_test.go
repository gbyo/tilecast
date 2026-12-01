package runtime

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestPullWithDeadlineDetectsInterruptedPullReturningNil(t *testing.T) {
	err := pullWithDeadline(context.Background(), time.Millisecond, func(ctx context.Context) error {
		<-ctx.Done()
		return nil
	})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("pull = %v, want deadline exceeded", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := pullWithDeadline(ctx, time.Minute, func(context.Context) error { return nil }); !errors.Is(err, context.Canceled) {
		t.Fatalf("pull = %v, want cancellation", err)
	}
}

func TestPullWithDeadlinePreservesPullResult(t *testing.T) {
	failure := errors.New("registry unavailable")
	if err := pullWithDeadline(context.Background(), time.Minute, func(context.Context) error { return failure }); !errors.Is(err, failure) {
		t.Fatalf("pull = %v, want original error", err)
	}
	if err := pullWithDeadline(context.Background(), time.Minute, func(context.Context) error { return nil }); err != nil {
		t.Fatal(err)
	}
}
