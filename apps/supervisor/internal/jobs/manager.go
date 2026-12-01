// Package jobs runs durable Supervisor operations. One maintenance operation
// runs at a time on a host. Each job records its phase, its checkpoints, and
// the progress that the Compose SDK reports, in the state file.
package jobs

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"sync"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
)

// ErrBusy answers a request while another maintenance job runs.
var ErrBusy = errors.New("another maintenance operation is running")

// maxResources bounds the progress records kept for one job.
const maxResources = 64

// persistInterval limits how often progress events reach the state file.
const persistInterval = 500 * time.Millisecond

// Func is the body of a job.
type Func func(ctx context.Context, report *Reporter) error

// Request describes a job to start.
type Request struct {
	Kind       string
	Requester  string
	Actor      *state.Actor
	Generation uint64
	Services   []string
}

// Manager starts jobs and serializes maintenance.
type Manager struct {
	store  *state.Store
	logger *slog.Logger
	ctx    context.Context

	mu      sync.Mutex
	running string
	wg      sync.WaitGroup

	// updateJob writes a job record. Tests replace it to inject state file
	// failures.
	updateJob func(id string, change func(*state.Job)) (state.Job, error)
}

// NewManager returns a manager. Jobs stop when ctx ends.
func NewManager(ctx context.Context, store *state.Store, logger *slog.Logger) *Manager {
	return &Manager{store: store, logger: logger, ctx: ctx, updateJob: store.UpdateJob}
}

// Start records a job and runs it in the background. It fails with ErrBusy
// when another job holds the maintenance lock.
func (m *Manager) Start(request Request, run Func) (state.Job, error) {
	m.mu.Lock()
	if m.running != "" {
		running := m.running
		m.mu.Unlock()
		return state.Job{}, fmt.Errorf("%w: job %s", ErrBusy, running)
	}
	job, err := m.store.CreateJob(state.Job{
		Kind:       request.Kind,
		Requester:  request.Requester,
		Actor:      request.Actor,
		Generation: request.Generation,
		Services:   request.Services,
	})
	if err != nil {
		m.mu.Unlock()
		return state.Job{}, fmt.Errorf("record job: %w", err)
	}
	m.running = job.ID
	m.wg.Add(1)
	m.mu.Unlock()

	go m.run(job, run)
	return job, nil
}

// Running returns the ID of the running job, or "".
func (m *Manager) Running() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.running
}

func (m *Manager) release() {
	m.mu.Lock()
	m.running = ""
	m.mu.Unlock()
}

// Wait blocks until every started job returns.
func (m *Manager) Wait() { m.wg.Wait() }

func (m *Manager) run(job state.Job, run Func) {
	defer m.wg.Done()
	released := false
	defer func() {
		if !released {
			m.release()
		}
	}()

	report := &Reporter{store: m.store, logger: m.logger.With("job", job.ID, "kind", job.Kind), jobID: job.ID, resources: map[string]state.Resource{}}
	started := time.Now().UTC()
	if _, err := m.store.UpdateJob(job.ID, func(j *state.Job) {
		j.Status = state.JobRunning
		j.StartedAt = &started
	}); err != nil {
		// Nothing ran. Record that, so a client never waits on a queued
		// job that will not start.
		report.logger.Error("start job", "error", err)
		m.mu.Lock()
		m.finish(report.logger, job.ID, func(j *state.Job) {
			j.FinishedAt = &started
			j.Status = state.JobFailed
			j.Error = &state.JobError{Code: "state_unavailable", Message: "The Supervisor state file could not record the job, so it did not run."}
		})
		m.running = ""
		released = true
		m.mu.Unlock()
		return
	}
	report.logger.Info("job started")

	err := func() (err error) {
		defer func() {
			if recovered := recover(); recovered != nil {
				err = fmt.Errorf("job panicked: %v", recovered)
			}
		}()
		return run(m.ctx, report)
	}()

	report.flush(true)
	finished := time.Now().UTC()
	// The final state and the release of the maintenance lock happen under
	// one lock, so a caller that sees the job finished can start the next.
	m.mu.Lock()
	m.finish(report.logger, job.ID, func(j *state.Job) {
		j.FinishedAt = &finished
		switch {
		case err == nil:
			j.Status = state.JobSucceeded
			j.Progress = 100
		case m.ctx.Err() != nil:
			j.Status = state.JobInterrupted
			j.Error = &state.JobError{Code: "interrupted", Message: "The Supervisor stopped before this job finished."}
		default:
			j.Status = state.JobFailed
			j.Error = jobError(err)
		}
	})
	m.running = ""
	released = true
	m.mu.Unlock()
}

// finishAttempts and finishBackoff bound how long the manager holds the
// maintenance slot while the state file refuses a final status.
var (
	finishAttempts = 6
	finishBackoff  = 250 * time.Millisecond
)

// finish writes the final status of a job. A state file that refuses the
// write is retried with backoff while the maintenance slot is held, so no
// other job can start before the record is right. When it still fails,
// the slot is released and the write continues in the background; the
// next Supervisor start marks the job interrupted if it never lands. The
// caller holds m.mu.
func (m *Manager) finish(logger *slog.Logger, id string, change func(*state.Job)) {
	delay := finishBackoff
	for attempt := 1; ; attempt++ {
		final, err := m.updateJob(id, change)
		if err == nil {
			logger.Info("job finished", "status", final.Status)
			return
		}
		logger.Error("record final job status", "attempt", attempt, "error", err)
		if attempt >= finishAttempts {
			break
		}
		time.Sleep(delay)
		delay *= 2
	}
	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		ticker := time.NewTicker(5 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-m.ctx.Done():
				return
			case <-ticker.C:
				if final, err := m.updateJob(id, change); err == nil {
					logger.Info("job finished after a state file retry", "status", final.Status)
					return
				}
			}
		}
	}()
}

// CodedError carries a stable machine-readable code to the job record.
type CodedError struct {
	Code    string
	Message string
	Err     error
}

func (e *CodedError) Error() string {
	if e.Err != nil {
		return e.Message + ": " + e.Err.Error()
	}
	return e.Message
}

func (e *CodedError) Unwrap() error { return e.Err }

func jobError(err error) *state.JobError {
	var coded *CodedError
	if errors.As(err, &coded) {
		return &state.JobError{Code: coded.Code, Message: coded.Error()}
	}
	return &state.JobError{Code: "failed", Message: err.Error()}
}

// Reporter records the progress of one job.
type Reporter struct {
	store  *state.Store
	logger *slog.Logger
	jobID  string

	mu        sync.Mutex
	resources map[string]state.Resource
	dirty     bool
	lastWrite time.Time
}

// Logger returns the job logger.
func (r *Reporter) Logger() *slog.Logger { return r.logger }

// Phase records the current phase and its progress percentage.
func (r *Reporter) Phase(name string, progress int) {
	r.flush(true)
	if _, err := r.store.UpdateJob(r.jobID, func(j *state.Job) {
		j.Phase = name
		j.Progress = max(j.Progress, min(progress, 99))
	}); err != nil {
		r.logger.Error("record phase", "phase", name, "error", err)
	}
	r.logger.Info("job phase", "phase", name)
}

// Checkpoint durably records a completed step before the job continues.
func (r *Reporter) Checkpoint(name string) error {
	r.flush(true)
	now := time.Now().UTC()
	if _, err := r.store.UpdateJob(r.jobID, func(j *state.Job) {
		j.Checkpoints = append(j.Checkpoints, state.Checkpoint{Name: name, At: now})
	}); err != nil {
		return fmt.Errorf("record checkpoint %s: %w", name, err)
	}
	return nil
}

// Resource records the latest progress of one resource. Writes to the state
// file are batched.
func (r *Reporter) Resource(resource state.Resource) {
	r.mu.Lock()
	if _, known := r.resources[resource.ID]; known || len(r.resources) < maxResources {
		r.resources[resource.ID] = resource
		r.dirty = true
	}
	r.mu.Unlock()
	r.flush(false)
}

func (r *Reporter) flush(force bool) {
	r.mu.Lock()
	if !r.dirty || (!force && time.Since(r.lastWrite) < persistInterval) {
		r.mu.Unlock()
		return
	}
	resources := make([]state.Resource, 0, len(r.resources))
	for _, resource := range r.resources {
		resources = append(resources, resource)
	}
	r.dirty = false
	r.lastWrite = time.Now()
	r.mu.Unlock()

	sort.Slice(resources, func(i, j int) bool { return resources[i].ID < resources[j].ID })
	if _, err := r.store.UpdateJob(r.jobID, func(j *state.Job) { j.Resources = resources }); err != nil {
		r.logger.Error("record progress", "error", err)
	}
}
