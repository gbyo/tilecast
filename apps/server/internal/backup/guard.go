package backup

import (
	"sync"
	"time"
)

// GuardMode reports which operations are currently blocked.
type GuardMode string

const (
	// GuardNormal allows all traffic.
	GuardNormal GuardMode = "normal"
	// GuardBackup blocks dashboard mutations and pauses background media
	// jobs while a consistent snapshot is created. Players keep reading.
	GuardBackup GuardMode = "backup"
	// GuardRestore blocks every write and most reads while a restore is
	// staged and activated.
	GuardRestore GuardMode = "restore"
)

// GuardState is a point-in-time snapshot of the guard.
type GuardState struct {
	Mode      GuardMode
	JobID     string
	StartedAt time.Time
}

// Guard coordinates write blocking between backup jobs, HTTP handlers, and
// background workers. It is process-local; job uniqueness across processes is
// enforced by the backup_jobs partial unique index.
//
// A maintenance fence is separate from the job mode. A Tilecast Managed
// Supervisor sets it through TILECAST_MAINTENANCE_MODE while an update is
// not committed. It lasts for the life of the process, so a backup job that
// ends cannot lift it, and it is part of the container configuration, so a
// restart or a host reboot keeps it.
type Guard struct {
	mu          sync.RWMutex
	state       GuardState
	maintenance string
}

// NewGuard returns a guard in normal mode.
func NewGuard() *Guard {
	return &Guard{state: GuardState{Mode: GuardNormal}}
}

// Begin switches the guard into the given mode for a job.
func (g *Guard) Begin(mode GuardMode, jobID string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.state = GuardState{Mode: mode, JobID: jobID, StartedAt: time.Now().UTC()}
}

// End returns the guard to normal mode.
func (g *Guard) End() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.state = GuardState{Mode: GuardNormal}
}

// State returns the current guard state.
func (g *Guard) State() GuardState {
	g.mu.RLock()
	defer g.mu.RUnlock()
	return g.state
}

// SetMaintenance fences the process for an uncommitted host operation. The
// reason is a short identifier such as "update". An empty reason is
// ignored: the fence is lifted only by starting a process without it.
func (g *Guard) SetMaintenance(reason string) {
	if reason == "" {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	g.maintenance = reason
}

// Maintenance returns the reason of the maintenance fence, or "".
func (g *Guard) Maintenance() string {
	g.mu.RLock()
	defer g.mu.RUnlock()
	return g.maintenance
}

// DashboardWritesAllowed reports whether dashboard mutations may proceed.
func (g *Guard) DashboardWritesAllowed() bool {
	g.mu.RLock()
	defer g.mu.RUnlock()
	return g.state.Mode == GuardNormal && g.maintenance == ""
}

// PlayerRequestsAllowed reports whether player API traffic may proceed.
// Players continue using cached playback during a backup snapshot; during a
// restore the API is unavailable.
func (g *Guard) PlayerRequestsAllowed() bool {
	return g.State().Mode != GuardRestore
}

// BackgroundJobsAllowed reports whether media processing and data source
// refresh workers may claim new work.
func (g *Guard) BackgroundJobsAllowed() bool {
	g.mu.RLock()
	defer g.mu.RUnlock()
	return g.state.Mode == GuardNormal && g.maintenance == ""
}

// RestoreActive reports whether a restore is in progress.
func (g *Guard) RestoreActive() bool {
	return g.State().Mode == GuardRestore
}
