package jobs

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
)

func newManager(t *testing.T) (*Manager, *state.Store, context.CancelFunc) {
	t.Helper()
	store, err := state.Open(filepath.Join(t.TempDir(), "supervisor.db"))
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	manager := NewManager(ctx, store, slog.New(slog.NewTextHandler(io.Discard, nil)))
	t.Cleanup(func() {
		cancel()
		manager.Wait()
		store.Close()
	})
	return manager, store, cancel
}

func waitFinished(t *testing.T, store *state.Store, id string) state.Job {
	t.Helper()
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); {
		job, err := store.Job(id)
		if err != nil {
			t.Fatal(err)
		}
		if job.Finished() {
			return job
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatalf("job %s did not finish", id)
	return state.Job{}
}

// A caller that observes a finished job must be able to start the next one
// at once. The final record and the lock release happen together.
func TestFinishedJobReleasesTheLockFirst(t *testing.T) {
	manager, store, _ := newManager(t)
	for i := 0; i < 100; i++ {
		job, err := manager.Start(Request{Kind: "restart"}, func(context.Context, *Reporter) error { return nil })
		if err != nil {
			t.Fatalf("iteration %d: %v", i, err)
		}
		waitFinished(t, store, job.ID)
	}
}

func TestJobOutcomes(t *testing.T) {
	manager, store, _ := newManager(t)
	failed, _ := manager.Start(Request{Kind: "reconcile"}, func(_ context.Context, report *Reporter) error {
		report.Phase("apply", 50)
		if err := report.Checkpoint("rendered"); err != nil {
			return err
		}
		return &CodedError{Code: "apply_failed", Message: "The services did not start", Err: errors.New("pull failed")}
	})
	job := waitFinished(t, store, failed.ID)
	if job.Status != state.JobFailed || job.Error.Code != "apply_failed" || !job.Reached("rendered") || job.Phase != "apply" {
		t.Fatalf("failed job = %+v", job)
	}

	panicked, _ := manager.Start(Request{Kind: "reconcile"}, func(context.Context, *Reporter) error { panic("boom") })
	if job := waitFinished(t, store, panicked.ID); job.Status != state.JobFailed {
		t.Fatalf("panicking job = %+v", job)
	}
	if manager.Running() != "" {
		t.Fatal("a panicking job kept the lock")
	}
}

func TestShutdownInterruptsRunningJob(t *testing.T) {
	manager, store, cancel := newManager(t)
	started := make(chan struct{})
	job, err := manager.Start(Request{Kind: "reconcile"}, func(ctx context.Context, _ *Reporter) error {
		close(started)
		<-ctx.Done()
		return ctx.Err()
	})
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("job did not start")
	}
	cancel()
	manager.Wait()
	if job := waitFinished(t, store, job.ID); job.Status != state.JobInterrupted {
		t.Fatalf("job = %+v", job)
	}
}

type failingStore struct {
	*state.Store
	failAt map[int32]bool
	writes atomic.Int32
}

func (s *failingStore) UpdateJob(id string, change func(*state.Job)) (state.Job, error) {
	if s.failAt[s.writes.Add(1)] {
		return state.Job{}, errors.New("temporary state write failure")
	}
	return s.Store.UpdateJob(id, change)
}

func TestJobRetriesStateTransitionsWithoutRepeatingOperation(t *testing.T) {
	manager, store, _ := newManager(t)
	injected := &failingStore{Store: store, failAt: map[int32]bool{1: true, 3: true}}
	manager.store = injected
	var runs atomic.Int32
	job, err := manager.Start(Request{Kind: "restart"}, func(context.Context, *Reporter) error {
		runs.Add(1)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	// The first running write failed, and the third (terminal) write fails.
	// The maintenance slot must remain held until that result is durable.
	deadline := time.After(5 * time.Second)
	for injected.writes.Load() < 3 {
		select {
		case <-deadline:
			t.Fatal("terminal write was not attempted")
		case <-time.After(time.Millisecond):
		}
	}
	if _, err := manager.Start(Request{Kind: "restart"}, func(context.Context, *Reporter) error { return nil }); !errors.Is(err, ErrBusy) {
		t.Fatalf("Start while terminal write pending = %v, want ErrBusy", err)
	}
	if final := waitFinished(t, store, job.ID); final.Status != state.JobSucceeded || final.Error != nil {
		t.Fatalf("job = %+v", final)
	}
	if runs.Load() != 1 {
		t.Fatalf("operation ran %d times", runs.Load())
	}
}

func TestFailedProgressWriteIsRetried(t *testing.T) {
	manager, store, _ := newManager(t)
	manager.store = &failingStore{Store: store, failAt: map[int32]bool{2: true}}
	job, err := manager.Start(Request{Kind: "reconcile"}, func(_ context.Context, report *Reporter) error {
		report.Resource(state.Resource{ID: "image", Percent: 20})
		report.Resource(state.Resource{ID: "image", Percent: 80})
		report.mu.Lock()
		defer report.mu.Unlock()
		if report.dirty {
			return errors.New("resource update was not retried")
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	final := waitFinished(t, store, job.ID)
	if final.Status != state.JobSucceeded || len(final.Resources) != 1 || final.Resources[0].Percent != 80 {
		t.Fatalf("job = %+v", final)
	}
}
