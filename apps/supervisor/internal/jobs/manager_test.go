package jobs

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"path/filepath"
	"sync"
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
	job, _ := manager.Start(Request{Kind: "reconcile"}, func(ctx context.Context, _ *Reporter) error {
		close(started)
		<-ctx.Done()
		return ctx.Err()
	})
	<-started
	cancel()
	manager.Wait()
	if job := waitFinished(t, store, job.ID); job.Status != state.JobInterrupted {
		t.Fatalf("job = %+v", job)
	}
}

// A final status that the state file refuses at first is retried while the
// slot is held, so the job never stays "running" after its work finished.
func TestFinalStatusRetriesFailedWrites(t *testing.T) {
	manager, store, _ := newManager(t)
	finishBackoff = time.Millisecond
	failures := 3
	var mu sync.Mutex
	manager.updateJob = func(id string, change func(*state.Job)) (state.Job, error) {
		mu.Lock()
		defer mu.Unlock()
		var final bool
		probe := state.Job{}
		change(&probe)
		final = probe.FinishedAt != nil
		if final && failures > 0 {
			failures--
			return state.Job{}, errors.New("state file is not writable")
		}
		return store.UpdateJob(id, change)
	}
	job, err := manager.Start(Request{Kind: "test"}, func(context.Context, *Reporter) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	if finished := waitFinished(t, store, job.ID); finished.Status != state.JobSucceeded {
		t.Fatalf("job = %+v", finished)
	}
	if manager.Running() != "" {
		t.Fatal("slot still held after the job finished")
	}
}
