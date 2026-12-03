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

// ErrSuperseded answers a retry when another job has since been accepted.
var ErrSuperseded = errors.New("another maintenance operation superseded the retry")

// maxResources bounds the progress records kept for one job.
const maxResources = 64

// persistInterval limits how often progress events reach the state file.
const persistInterval = 500 * time.Millisecond

// Retry failed state transitions without repeating the operation itself.
const transitionRetryInterval = time.Second

type jobStore interface {
	CreateJob(state.Job) (state.Job, error)
	UpdateJob(string, func(*state.Job)) (state.Job, error)
}

// Func is the body of a job.
type Func func(ctx context.Context, report *Reporter) error

// Request describes a job to start.
type Request struct {
	Kind       string
	Requester  string
	Actor      *state.Actor
	Generation uint64
	Services   []string
	// AfterJob restricts a retry to the last accepted job, so automatic
	// recovery cannot undo a subsequent administrator's operation.
	AfterJob string
}

// Manager starts jobs and serializes maintenance.
type Manager struct {
	store  jobStore
	logger *slog.Logger
	ctx    context.Context

	mu          sync.Mutex
	running     string
	lastStarted string
	wg          sync.WaitGroup
}

// NewManager returns a manager. Jobs stop when ctx ends.
func NewManager(ctx context.Context, store *state.Store, logger *slog.Logger) *Manager {
	return &Manager{store: store, logger: logger, ctx: ctx}
}

// Start records a job and runs it in the background. It fails with ErrBusy
// when another job holds the maintenance lock.
func (m *Manager) Start(request Request, run Func) (state.Job, error) {
	m.mu.Lock()
	if err := m.ctx.Err(); err != nil {
		m.mu.Unlock()
		return state.Job{}, err
	}
	if request.AfterJob != "" && request.AfterJob != m.lastStarted {
		m.mu.Unlock()
		return state.Job{}, ErrSuperseded
	}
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
	m.lastStarted = job.ID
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
	for m.ctx.Err() == nil {
		if _, err := m.store.UpdateJob(job.ID, func(j *state.Job) {
			j.Status = state.JobRunning
			j.StartedAt = &started
		}); err == nil {
			break
		} else {
			report.logger.Error("start job; retrying state write", "error", err)
		}
		if !m.retryTransition() {
			break
		}
	}
	err := m.ctx.Err()
	if err == nil {
		report.logger.Info("job started")
		err = func() (err error) {
			defer func() {
				if recovered := recover(); recovered != nil {
					err = fmt.Errorf("job panicked: %v", recovered)
				}
			}()
			return run(m.ctx, report)
		}()
	}

	finished := time.Now().UTC()
	// Capture the outcome once, so cancellation during a retry cannot turn a
	// completed Docker operation into an interrupted job.
	status := state.JobSucceeded
	var failure *state.JobError
	if err != nil {
		if m.ctx.Err() != nil {
			status = state.JobInterrupted
			failure = &state.JobError{Code: "interrupted", Message: "The Supervisor stopped before this job finished."}
		} else {
			status = state.JobFailed
			failure = jobError(err)
		}
	}
	report.mu.Lock()
	resources := report.snapshot()
	report.mu.Unlock()
	// The final state and the release of the maintenance lock happen under
	// one lock, so a caller that sees the job finished can start the next.
	for {
		m.mu.Lock()
		final, updateErr := m.store.UpdateJob(job.ID, func(j *state.Job) {
			j.FinishedAt = &finished
			j.Status = status
			j.Error = failure
			j.Resources = resources
			if status == state.JobSucceeded {
				j.Progress = 100
			}
		})
		if updateErr == nil {
			m.running = ""
			released = true
			m.mu.Unlock()
			report.logger.Info("job finished", "status", final.Status)
			return
		}
		m.mu.Unlock()
		report.logger.Error("finish job; retrying state write", "error", updateErr)
		if !m.retryTransition() {
			// Startup recovery marks any still-unfinished record interrupted.
			return
		}
	}
}

func (m *Manager) retryTransition() bool {
	timer := time.NewTimer(transitionRetryInterval)
	defer timer.Stop()
	select {
	case <-m.ctx.Done():
		return false
	case <-timer.C:
		return m.ctx.Err() == nil
	}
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
	store  jobStore
	logger *slog.Logger
	jobID  string

	mu        sync.Mutex
	resources map[string]state.Resource
	dirty     bool
	lastWrite time.Time
}

// Logger returns the job logger.
func (r *Reporter) Logger() *slog.Logger { return r.logger }

// JobID returns the ID of the job.
func (r *Reporter) JobID() string { return r.jobID }

// Generation records the generation selected after acquiring maintenance.
func (r *Reporter) Generation(number uint64) error {
	_, err := r.store.UpdateJob(r.jobID, func(j *state.Job) { j.Generation = number })
	return err
}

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
	defer r.mu.Unlock()
	if !r.dirty || (!force && time.Since(r.lastWrite) < persistInterval) {
		return
	}
	resources := r.snapshot()
	if _, err := r.store.UpdateJob(r.jobID, func(j *state.Job) { j.Resources = resources }); err != nil {
		r.logger.Error("record progress", "error", err)
		return
	}
	r.dirty = false
	r.lastWrite = time.Now()
}

// snapshot returns the latest sorted resources. The caller holds r.mu.
func (r *Reporter) snapshot() []state.Resource {
	resources := make([]state.Resource, 0, len(r.resources))
	for _, resource := range r.resources {
		resources = append(resources, resource)
	}
	sort.Slice(resources, func(i, j int) bool { return resources[i].ID < resources[j].ID })
	return resources
}
