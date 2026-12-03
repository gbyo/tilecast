package supervisor

import (
	"context"
	"errors"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/runtime"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
)

// serverContactGrace is how long a ready Server may go without an
// authenticated request on the Server socket before the Supervisor reports
// that the link is broken. The Server checks the link every minute.
const serverContactGrace = 10 * time.Minute

// Installation returns the installation record.
func (s *Supervisor) Installation() (state.Installation, error) { return s.store.Installation() }

// NoteServerContact records an authenticated request from the Server.
func (s *Supervisor) NoteServerContact() { s.serverContact.Store(time.Now().Unix()) }

// LastServerContact returns the time of the last authenticated request
// from the Server, or the zero time.
func (s *Supervisor) LastServerContact() time.Time {
	if unix := s.serverContact.Load(); unix != 0 {
		return time.Unix(unix, 0).UTC()
	}
	return time.Time{}
}

// linkIssue reports a ready Server that has not reached the Server socket
// for a while, for example because the socket directory was recreated
// after the Server container started. Restarting the Server mounts the
// directory again.
func (s *Supervisor) linkIssue(check func(string, string, string, string), issue func(string, Severity, string, string, ...string)) {
	if s.policy.ServerSocketDir == "" {
		check("server-link", "Studio system management", "skip", "the Server socket is disabled")
		return
	}
	if time.Since(s.started) < serverContactGrace {
		check("server-link", "Studio system management", "skip", "waiting for the Server to connect")
		return
	}
	last := s.LastServerContact()
	if last.IsZero() || time.Since(last) > serverContactGrace {
		check("server-link", "Studio system management", "warn", "Tilecast Server has not reached the Supervisor recently")
		issue("server-link-missing", SeverityWarning, "Studio cannot reach the Supervisor",
			"Tilecast is running, but Studio cannot show system status or start repairs. Restart the Server to connect it again.", "restart")
		return
	}
	check("server-link", "Studio system management", "pass", "")
}

// LinkStatus is the status that the Server receives. It leaves out host
// paths, kernel-level identities, and raw error text, which Studio does not
// need and which would only enlarge what a compromised Server learns.
type LinkStatus struct {
	Supervisor   SupervisorInfo            `json:"supervisor"`
	Installation *LinkInstallation         `json:"installation,omitempty"`
	Deployment   *LinkDeployment           `json:"deployment,omitempty"`
	Engine       *LinkEngine               `json:"engine,omitempty"`
	Services     []LinkService             `json:"services"`
	RunningJob   string                    `json:"runningJob,omitempty"`
	Issues       []LinkIssue               `json:"issues"`
	Storage      []StorageInfo             `json:"storage"`
	Release      *deployment.ReleaseRecord `json:"release,omitempty"`
}

// LinkInstallation identifies the Managed installation.
type LinkInstallation struct {
	ID        string    `json:"id"`
	CreatedAt time.Time `json:"createdAt"`
}

// LinkDeployment summarizes the desired deployment.
type LinkDeployment struct {
	Generations   state.Pointers       `json:"generations"`
	Channel       string               `json:"channel"`
	ServerVersion string               `json:"serverVersion"`
	PublicURL     string               `json:"publicUrl"`
	Bindings      []deployment.Binding `json:"bindings"`
}

// LinkEngine is the Docker Engine version and host capacity.
type LinkEngine struct {
	Version     string `json:"version"`
	APIVersion  string `json:"apiVersion"`
	Supported   bool   `json:"supported"`
	CPUs        int    `json:"cpus,omitempty"`
	MemoryBytes int64  `json:"memoryBytes,omitempty"`
}

// LinkService is the state of one managed service.
type LinkService struct {
	Service   string     `json:"service"`
	State     string     `json:"state"`
	Health    string     `json:"health,omitempty"`
	StartedAt *time.Time `json:"startedAt,omitempty"`
	Restarts  int        `json:"restarts"`
}

// LinkIssue is an issue without its host-specific detail. Studio explains
// each issue key in the language of the reader.
type LinkIssue struct {
	Key       string    `json:"key"`
	Severity  Severity  `json:"severity"`
	Title     string    `json:"title"`
	Since     time.Time `json:"since"`
	Repairs   []string  `json:"repairs,omitempty"`
	Service   string    `json:"service,omitempty"`
	FreeBytes uint64    `json:"freeBytes,omitempty"`
}

// LinkCheck is one diagnostic result without its raw detail.
type LinkCheck struct {
	ID     string `json:"id"`
	Status string `json:"status"`
}

// ServerRepairs are the repair operations the Server socket offers.
// Start and stop stay with tilecast-admin: Studio cannot start a stopped
// Server, and a Studio that stops Tilecast cannot bring it back.
var ServerRepairs = []string{JobRestart, "repair"}

// LinkView converts a status for the Server.
func LinkView(status Status) LinkStatus {
	view := LinkStatus{
		Supervisor: status.Supervisor,
		Services:   make([]LinkService, 0, len(status.Services)),
		RunningJob: status.RunningJob,
		Issues:     make([]LinkIssue, 0, len(status.Issues)),
		Storage:    status.Storage,
		Release:    status.Release,
	}
	if status.Installation != nil {
		view.Installation = &LinkInstallation{ID: status.Installation.ID, CreatedAt: status.Installation.CreatedAt}
	}
	if d := status.Deployment; d != nil {
		view.Deployment = &LinkDeployment{Generations: d.Pointers, Channel: d.Channel, ServerVersion: d.ServerVersion, PublicURL: d.PublicURL, Bindings: d.Bindings}
	}
	if e := status.Engine; e != nil {
		view.Engine = &LinkEngine{Version: e.Version, APIVersion: e.APIVersion, Supported: e.Supported, CPUs: e.CPUs, MemoryBytes: e.MemoryBytes}
	}
	for _, service := range status.Services {
		view.Services = append(view.Services, LinkService{Service: service.Service, State: service.State, Health: service.Health, StartedAt: service.StartedAt, Restarts: service.Restarts})
	}
	for _, issue := range status.Issues {
		repairs := []string{}
		for _, repair := range issue.Repairs {
			for _, allowed := range ServerRepairs {
				if repair == allowed {
					repairs = append(repairs, repair)
				}
			}
		}
		view.Issues = append(view.Issues, LinkIssue{Key: issue.Key, Severity: issue.Severity, Title: issue.Title, Since: issue.Since, Repairs: repairs, Service: issue.Service, FreeBytes: issue.FreeBytes})
	}
	if view.Storage == nil {
		view.Storage = []StorageInfo{}
	}
	return view
}

// LinkChecks converts diagnostic checks for the Server.
func LinkChecks(checks []Check) []LinkCheck {
	out := make([]LinkCheck, 0, len(checks))
	for _, check := range checks {
		out = append(out, LinkCheck{ID: check.ID, Status: check.Status})
	}
	return out
}

// LinkJob is a job as the Server sees it. Local requesters are reduced to
// their kind, so a process ID or account number never reaches Studio.
type LinkJob struct {
	ID          string             `json:"id"`
	Kind        string             `json:"kind"`
	Status      state.JobStatus    `json:"status"`
	Requester   string             `json:"requester"`
	Actor       *state.Actor       `json:"actor,omitempty"`
	Phase       string             `json:"phase,omitempty"`
	Progress    int                `json:"progress"`
	Resources   []state.Resource   `json:"resources,omitempty"`
	Checkpoints []state.Checkpoint `json:"checkpoints,omitempty"`
	Error       *state.JobError    `json:"error,omitempty"`
	CreatedAt   time.Time          `json:"createdAt"`
	StartedAt   *time.Time         `json:"startedAt,omitempty"`
	FinishedAt  *time.Time         `json:"finishedAt,omitempty"`
}

// Requester kinds in a LinkJob.
const (
	LinkRequesterLocal      = "local-administrator"
	LinkRequesterServer     = "studio"
	LinkRequesterSupervisor = "supervisor"
)

// LinkJobView converts a job for the Server.
func LinkJobView(job state.Job) LinkJob {
	requester := LinkRequesterLocal
	switch job.Requester {
	case RequesterServer:
		requester = LinkRequesterServer
	case RequesterSupervisor:
		requester = LinkRequesterSupervisor
	}
	var safeError *state.JobError
	if job.Error != nil {
		// The local error can contain host paths, account IDs or runtime
		// diagnostics. Only its stable code crosses the restricted socket.
		safeError = &state.JobError{Code: job.Error.Code, Message: "Maintenance did not complete. See host diagnostics for details."}
	}
	return LinkJob{
		ID: job.ID, Kind: job.Kind, Status: job.Status, Requester: requester, Actor: job.Actor,
		Phase: job.Phase, Progress: job.Progress, Resources: job.Resources, Checkpoints: job.Checkpoints,
		Error: safeError, CreatedAt: job.CreatedAt, StartedAt: job.StartedAt, FinishedAt: job.FinishedAt,
	}
}

// Resources samples the managed containers.
func (s *Supervisor) Resources(ctx context.Context) ([]runtime.ServiceUsage, error) {
	generation, err := s.store.Desired()
	if errors.Is(err, state.ErrNotFound) {
		return nil, ErrNoDeployment
	}
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	return s.engine.Usage(ctx, generation.Desired.ProjectName)
}
