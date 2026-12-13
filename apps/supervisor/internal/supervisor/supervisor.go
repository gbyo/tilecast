// Package supervisor holds the Supervisor operations that the management
// API exposes. It joins the desired state, the secret store, the Docker
// Engine, and the job manager. It is the only place that turns a request
// into a host change, and every request names one of a closed set of
// operations.
package supervisor

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/compose-spec/compose-go/v2/types"
	"github.com/tilecast/tilecast/apps/supervisor/internal/cloudflare"
	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/discovery"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/netinfo"
	"github.com/tilecast/tilecast/apps/supervisor/internal/proxy"
	"github.com/tilecast/tilecast/apps/supervisor/internal/runtime"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/selfupdate"
	"github.com/tilecast/tilecast/apps/supervisor/internal/setupcode"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
)

// Version is the Supervisor build version. Release builds set it.
var Version = "0.0.0-dev"

// Job kinds.
const (
	JobReconcile = "reconcile"
	JobStart     = "start"
	JobStop      = "stop"
	JobRestart   = "restart"
	JobSetupCode = "setup-code"
)

// Checkpoints recorded by a reconcile job.
const (
	CheckpointRendered  = "rendered"
	CheckpointPulledUp  = "services-up"
	CheckpointVerified  = "verified"
	CheckpointCommitted = "committed"
)

// ErrNoDeployment answers an operation before a desired state exists.
var ErrNoDeployment = errors.New("no managed deployment is configured")

// Engine is the part of the Docker runtime the Supervisor uses.
type Engine interface {
	Info(ctx context.Context) (runtime.EngineInfo, error)
	Apply(ctx context.Context, project *types.Project, progress runtime.Progress, timeout time.Duration) error
	Start(ctx context.Context, project *types.Project, services []string, progress runtime.Progress, timeout time.Duration) error
	Stop(ctx context.Context, project *types.Project, services []string, progress runtime.Progress) error
	Restart(ctx context.Context, project *types.Project, services []string, progress runtime.Progress) error
	Services(ctx context.Context, projectName string) ([]runtime.ServiceStatus, error)
	Logs(ctx context.Context, projectName, service string, options runtime.LogOptions, w io.Writer) error
	ProjectContainers(ctx context.Context, projectName string) (managed, foreign []string, err error)
	PublishedPorts(ctx context.Context, managedProject string) ([]netip.AddrPort, error)
	Usage(ctx context.Context, projectName string) ([]runtime.ServiceUsage, error)
}

// Paths are the host locations the Supervisor uses.
type Paths struct {
	StateDir   string
	SecretsDir string
	RuntimeDir string
	// ContainerDir receives the files of a return to Tilecast Container.
	ContainerDir string
}

// Supervisor is the running service.
type Supervisor struct {
	store   *state.Store
	secrets *secrets.Store
	engine  Engine
	jobs    *jobs.Manager
	logger  *slog.Logger
	paths   Paths
	probe   ReadinessProbe
	setup   SetupStateProbe
	policy  deployment.Policy
	// ApplyTimeout bounds how long a reconcile waits for healthy services.
	ApplyTimeout time.Duration

	started time.Time
	// serverContact is the Unix time of the last request that the Server
	// authenticated on the Server socket.
	serverContact atomic.Int64

	// Networking.
	advertiser          *discovery.Advertiser
	prober              Prober
	inspectInterfaces   func() (netinfo.Report, error)
	proxyIssuer         proxy.Issuer
	confirmWindow       time.Duration
	routeWait           time.Duration
	routeRetry          time.Duration
	networkMu           sync.Mutex
	waiters             map[string]chan decision
	resume              *transactionRecord
	certCache           *CertificateStatus
	certCacheGeneration uint64
	identityCache       discoveryIdentity

	// Automatic Cloudflare setup. Credentials live only in memory.
	cloudflareClient func(cloudflare.Credential) CloudflareAPI
	cloudflareMu     sync.Mutex
	cfAuthorization  *CloudflareAuthorization
	cfCredentials    map[string]cloudflare.Credential
	cfCancel         context.CancelFunc
	cfCancelID       string

	// Updates and backups.
	releases     ReleaseSource
	maint        Maintenance
	hostPlatform string
	checkMu      sync.Mutex
	updateMu     sync.Mutex
	updateResume *updateRecord
	restic       ResticRunner
	backupMu     sync.Mutex

	packageClient        *http.Client
	selfHost             selfupdate.Host
	startExecutor        func(context.Context) error
	executorPollInterval time.Duration
}

// New returns a Supervisor.
func New(store *state.Store, secretStore *secrets.Store, engine Engine, manager *jobs.Manager, logger *slog.Logger, paths Paths) *Supervisor {
	return &Supervisor{
		store: store, secrets: secretStore, engine: engine, jobs: manager, logger: logger, paths: paths,
		probe: httpReadiness, setup: httpSetupState, policy: deployment.DefaultPolicy(), ApplyTimeout: 5 * time.Minute,
		started:    time.Now(),
		advertiser: discovery.NewAdvertiser(discovery.DialAvahi, logger.With("component", "discovery")),
		prober:     &hostProber{}, inspectInterfaces: netinfo.Inspect, proxyIssuer: proxy.IssuerPublic,
		confirmWindow: DefaultConfirmationWindow, routeWait: 3 * time.Minute, routeRetry: 5 * time.Second,
		releases: unconfiguredSource{}, maint: maintenanceOf(engine), hostPlatform: "linux/amd64",
		startExecutor: defaultExecutorStarter, cloudflareClient: defaultCloudflareClient,
	}
}

// maintenanceOf returns the maintenance part of an engine that has one.
func maintenanceOf(engine Engine) Maintenance {
	if m, ok := engine.(Maintenance); ok {
		return m
	}
	return nil
}

// SetHostPlatform records the image platform of the Docker Engine. main
// sets it from the Engine architecture.
func (s *Supervisor) SetHostPlatform(platform string) {
	if deployment.ValidPlatform(platform) {
		s.hostPlatform = platform
	}
}

// Policy returns the deployment policy.
func (s *Supervisor) Policy() deployment.Policy { return s.policy }

// SetPolicy replaces the deployment policy. Integration tests use it to
// approve a local registry.
func (s *Supervisor) SetPolicy(policy deployment.Policy) { s.policy = policy }

// SetReadinessProbe replaces the Server readiness probe. Tests use it.
func (s *Supervisor) SetReadinessProbe(probe ReadinessProbe) { s.probe = probe }

// project renders the managed project for a generation with its secrets.
func (s *Supervisor) project(ctx context.Context, generation state.Generation) (*types.Project, error) {
	password, err := s.secrets.Read(secrets.PostgresPassword)
	if err != nil {
		return nil, err
	}
	key, err := s.secrets.Read(secrets.PresentationNetworkKey)
	if err != nil {
		return nil, err
	}
	// Earlier deployments have no setup code document. Keep setup gated
	// without publishing the plaintext. A local administrator can issue
	// a usable code if setup is still open.
	if _, err := setupcode.Ensure(s.secrets, time.Now()); err != nil {
		return nil, err
	}
	setupCode, err := s.secrets.Read(secrets.SetupCode)
	if err != nil {
		return nil, err
	}
	// Installations from before Phase 3 have no Server credential yet.
	// Ensure never replaces an existing one.
	if _, err := s.secrets.Ensure(secrets.ServerCredential, 32); err != nil {
		return nil, err
	}
	credential, err := s.secrets.Read(secrets.ServerCredential)
	if err != nil {
		return nil, err
	}
	var smtpPassword []byte
	if email := generation.Desired.Email; email != nil && email.PasswordSet {
		if smtpPassword, err = s.secrets.Read(secrets.SMTPPassword); err != nil {
			return nil, err
		}
	}
	tunnelToken, err := s.tunnelTokenValue(generation.Desired)
	if err != nil {
		return nil, err
	}
	return deployment.Render(ctx, generation.Desired, deployment.Secrets{
		PostgresPassword:       strings.TrimSpace(string(password)),
		PresentationNetworkKey: strings.TrimSpace(string(key)),
		SetupCode:              setupCode,
		ServerCredential:       strings.TrimSpace(string(credential)),
		SMTPPassword:           string(smtpPassword),
		TunnelToken:            tunnelToken,
	}, s.policy, s.paths.StateDir)
}

// Reconcile starts a job that makes the host match the desired generation.
// The job is idempotent: it changes only what differs.
func (s *Supervisor) Reconcile(origin Origin) (state.Job, error) {
	return s.reconcileJob(origin, "")
}

func (s *Supervisor) reconcileJob(origin Origin, afterJob string) (state.Job, error) {
	generation, err := s.store.Desired()
	if errors.Is(err, state.ErrNotFound) {
		return state.Job{}, ErrNoDeployment
	}
	if err != nil {
		return state.Job{}, err
	}
	return s.jobs.Start(jobs.Request{Kind: JobReconcile, Requester: origin.Requester, Actor: origin.Actor, Generation: generation.Number, AfterJob: afterJob}, func(ctx context.Context, report *jobs.Reporter) error {
		if err := s.pendingSupervisorUpdate(); err != nil {
			return err
		}
		if err := s.RecoverSettings(); err != nil {
			return err
		}
		if err := s.pendingTransaction(txnLocalRestore); err != nil {
			return err
		}
		// The recovery may have restored a different desired generation.
		current, err := s.store.Desired()
		if err != nil {
			return err
		}
		if err := report.Generation(current.Number); err != nil {
			return err
		}
		if err := s.recoverLocalRestore(ctx, report, current); err != nil {
			return err
		}
		return s.reconcile(ctx, report, current)
	})
}

func (s *Supervisor) reconcile(ctx context.Context, report *jobs.Reporter, generation state.Generation) error {
	return s.reconcileWith(ctx, report, generation, true)
}

// reconcileWith applies a generation and verifies readiness. A network
// candidate is not marked known-good until its change commits.
func (s *Supervisor) reconcileWith(ctx context.Context, report *jobs.Reporter, generation state.Generation, knownGood bool) error {
	// Other transaction recovery paths also call reconcileWith directly.
	// None may start the Server while an offline restore is unresolved.
	if err := s.recordCheck(state.RecordLocalRestore, "restore_state_unknown", "An offline restore needs recovery. Run tilecast-admin repair")(); err != nil {
		return err
	}
	report.Phase("render", 5)
	project, err := s.project(ctx, generation)
	if err != nil {
		return &jobs.CodedError{Code: "render_failed", Message: "The managed deployment could not be prepared", Err: err}
	}
	if err := s.checkOwnership(ctx, project.Name); err != nil {
		return err
	}
	if err := report.Checkpoint(CheckpointRendered); err != nil {
		return err
	}

	report.Phase("apply", 10)
	if err := s.engine.Apply(ctx, project, progressReporter{report: report}, s.ApplyTimeout); err != nil {
		_ = s.store.MarkApplied(generation.Number, false)
		if errors.Is(err, runtime.ErrNotManaged) {
			return &jobs.CodedError{Code: "project_conflict", Message: "A foreign container claims the managed project; adopt the installation or remove that container first", Err: err}
		}
		return &jobs.CodedError{Code: "apply_failed", Message: "The managed services did not start", Err: err}
	}
	if err := report.Checkpoint(CheckpointPulledUp); err != nil {
		return err
	}
	if err := s.loadProxy(ctx, generation.Desired); err != nil {
		_ = s.store.MarkApplied(generation.Number, false)
		return &jobs.CodedError{Code: "proxy_config_failed", Message: "The HTTPS proxy did not accept its configuration", Err: err}
	}

	report.Phase("verify", 90)
	if err := s.verify(ctx, generation.Desired); err != nil {
		_ = s.store.MarkApplied(generation.Number, false)
		return &jobs.CodedError{Code: "verify_failed", Message: "Tilecast Server did not become ready", Err: err}
	}
	if err := report.Checkpoint(CheckpointVerified); err != nil {
		return err
	}
	if err := s.store.MarkApplied(generation.Number, knownGood); err != nil {
		return err
	}
	if !knownGood {
		return nil
	}
	s.refreshDiscovery(context.WithoutCancel(ctx))
	return report.Checkpoint(CheckpointCommitted)
}

// checkOwnership refuses to act when a container that the Supervisor does
// not own claims the managed project name. Adoption is the only supported
// way to take over such a deployment.
func (s *Supervisor) checkOwnership(ctx context.Context, projectName string) error {
	_, foreign, err := s.engine.ProjectContainers(ctx, projectName)
	if err != nil {
		return &jobs.CodedError{Code: "docker_unavailable", Message: "The Docker Engine is not available", Err: err}
	}
	if len(foreign) > 0 {
		return &jobs.CodedError{
			Code:    "project_conflict",
			Message: fmt.Sprintf("%d container(s) in Compose project %q are not managed by Tilecast. Adopt the existing installation or remove those containers first", len(foreign), projectName),
		}
	}
	return nil
}

func (s *Supervisor) verify(ctx context.Context, desired deployment.DesiredState) error {
	deadline := time.Now().Add(2 * time.Minute)
	var last error
	for {
		last = s.probe(ctx, probeURL(desired))
		if last == nil {
			return nil
		}
		if time.Now().After(deadline) {
			return last
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(2 * time.Second):
		}
	}
}

// ServiceAction starts a start, stop, or restart job for managed services.
// An empty list selects every managed service.
func (s *Supervisor) ServiceAction(kind string, origin Origin, services []string) (state.Job, error) {
	if !slices.Contains([]string{JobStart, JobStop, JobRestart}, kind) {
		return state.Job{}, fmt.Errorf("unknown service action %q", kind)
	}
	for _, service := range services {
		if !slices.Contains(deployment.Services, service) {
			return state.Job{}, fmt.Errorf("%w: service %q", runtime.ErrNotManaged, service)
		}
	}
	generation, err := s.store.Desired()
	if errors.Is(err, state.ErrNotFound) {
		return state.Job{}, ErrNoDeployment
	}
	if err != nil {
		return state.Job{}, err
	}
	return s.jobs.Start(jobs.Request{Kind: kind, Requester: origin.Requester, Actor: origin.Actor, Generation: generation.Number, Services: services}, func(ctx context.Context, report *jobs.Reporter) error {
		if err := s.requireRecoveredSettings(); err != nil {
			return err
		}
		generation, err := s.store.Desired()
		if err != nil {
			return err
		}
		if err := report.Generation(generation.Number); err != nil {
			return err
		}
		report.Phase("render", 5)
		var project *types.Project
		if kind == JobStart {
			// Compose injects environment-sourced secrets again when it starts
			// an existing container. Keep their values in the project only.
			project, err = s.project(ctx, generation)
		} else {
			project, err = deployment.RenderLifecycle(ctx, generation.Desired, s.policy, s.paths.StateDir)
		}
		if err != nil {
			return &jobs.CodedError{Code: "render_failed", Message: "The managed deployment could not be prepared", Err: err}
		}
		if err := s.checkOwnership(ctx, project.Name); err != nil {
			return err
		}
		report.Phase(kind, 20)
		progress := progressReporter{report: report}
		switch kind {
		case JobStart:
			err = s.engine.Start(ctx, project, services, progress, s.ApplyTimeout)
		case JobStop:
			err = s.engine.Stop(ctx, project, services, progress)
		case JobRestart:
			err = s.engine.Restart(ctx, project, services, progress)
		}
		if errors.Is(err, runtime.ErrServiceMissing) {
			return &jobs.CodedError{Code: "service_missing", Message: "A service has no container. Run tilecast-admin repair to recreate it", Err: err}
		}
		if err != nil {
			if errors.Is(err, runtime.ErrNotManaged) {
				return &jobs.CodedError{Code: "project_conflict", Message: "A foreign container claims the managed project; adopt the installation or remove that container first", Err: err}
			}
			return &jobs.CodedError{Code: kind + "_failed", Message: "The service operation failed", Err: err}
		}
		return report.Checkpoint(kind + "-done")
	})
}

// Logs copies service output to w.
func (s *Supervisor) Logs(ctx context.Context, service string, options runtime.LogOptions, w io.Writer) error {
	generation, err := s.store.Desired()
	if errors.Is(err, state.ErrNotFound) {
		return ErrNoDeployment
	}
	if err != nil {
		return err
	}
	return s.engine.Logs(ctx, generation.Desired.ProjectName, service, options, w)
}

// Job returns one job.
func (s *Supervisor) Job(id string) (state.Job, error) { return s.store.Job(id) }

// Jobs returns recent jobs.
func (s *Supervisor) Jobs(limit int) ([]state.Job, error) { return s.store.Jobs(limit) }

// InterruptUnfinished must complete before the management API accepts any
// requests. Only jobs from an earlier process may be marked interrupted.
func (s *Supervisor) InterruptUnfinished() error {
	interrupted, err := s.store.InterruptUnfinished()
	if err != nil {
		return fmt.Errorf("mark interrupted jobs: %w", err)
	}
	for _, job := range interrupted {
		s.logger.Warn("job was interrupted", "job", job.ID, "kind", job.Kind, "phase", job.Phase)
	}
	return nil
}

// Recover runs in the background after startup job recovery. When a
// deployment exists, it waits for Docker and retries transient reconcile
// failures until recovery succeeds or another maintenance job supersedes it.
func (s *Supervisor) Recover(ctx context.Context) {
	// A host transaction that changes which project owns the services
	// resolves before anything reconciles; it may have no desired
	// generation yet. A detached installation is never reconciled.
	if s.resumeHostTransaction(ctx) {
		return
	}
	if installation, err := s.store.Installation(); err == nil && installation.Method == state.MethodDetached {
		return
	}
	if _, err := s.store.Desired(); err != nil {
		if !errors.Is(err, state.ErrNotFound) {
			s.logger.Error("read desired deployment for recovery", "error", err)
		}
		return
	}
	backoff := 5 * time.Second
	var previousJob string
	for ctx.Err() == nil {
		if _, err := s.engine.Info(ctx); err != nil {
			s.logger.Warn("Docker Engine is not available; reconcile waits", "error", err, "retry", backoff)
			if !waitRecovery(ctx, backoff) {
				return
			}
			backoff = min(backoff*2, 5*time.Minute)
			continue
		}
		if s.pendingSupervisorUpdate() != nil {
			if !waitRecovery(ctx, 5*time.Second) {
				return
			}
			continue
		}
		// An interrupted update resolves in its own job. Reconciling the
		// desired generation underneath it could start a Server against a
		// database that the candidate migrated.
		pending, err := s.resumeUpdate()
		if pending {
			if errors.Is(err, jobs.ErrBusy) {
				if !waitRecovery(ctx, time.Second) {
					return
				}
				continue
			}
			if err != nil {
				s.logger.Error("resume the interrupted update", "error", err)
			}
			return
		}
		// A change that waits for confirmation continues in its own job,
		// which applies the candidate generation first and owns its own
		// confirmation and rollback.
		resumed, err := s.resumeNetwork()
		if resumed {
			if errors.Is(err, jobs.ErrBusy) {
				if !waitRecovery(ctx, time.Second) {
					return
				}
				continue
			}
			if err != nil {
				s.logger.Error("resume pending network change", "error", err)
			}
			return
		}
		job, err := s.reconcileJob(Local(RequesterSupervisor), previousJob)
		if errors.Is(err, jobs.ErrSuperseded) {
			return
		}
		if errors.Is(err, jobs.ErrBusy) {
			if !waitRecovery(ctx, time.Second) {
				return
			}
			continue
		}
		if err != nil {
			s.logger.Error("start recovery reconcile", "error", err)
			return
		}
		job, err = s.waitRecoveryJob(ctx, job.ID)
		if err != nil {
			if ctx.Err() == nil {
				s.logger.Error("read recovery job", "error", err)
			}
			return
		}
		// Render and ownership errors require an operator, not repeated
		// attempts. Image pulls, Docker access, readiness, and a database lock
		// held by a surviving restore container can recover.
		if job.Status != state.JobFailed || job.Error == nil || !slices.Contains(
			[]string{"docker_unavailable", "apply_failed", "verify_failed", "database_busy"}, job.Error.Code) {
			return
		}
		previousJob = job.ID
		s.logger.Warn("recovery reconcile failed; retrying", "job", job.ID, "code", job.Error.Code, "retry", backoff)
		if !waitRecovery(ctx, backoff) {
			return
		}
		backoff = min(backoff*2, 5*time.Minute)
	}
}

func (s *Supervisor) waitRecoveryJob(ctx context.Context, id string) (state.Job, error) {
	for ctx.Err() == nil {
		job, err := s.store.Job(id)
		if err != nil || job.Finished() {
			return job, err
		}
		if !waitRecovery(ctx, time.Second) {
			break
		}
	}
	return state.Job{}, ctx.Err()
}

func waitRecovery(ctx context.Context, delay time.Duration) bool {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return ctx.Err() == nil
	}
}

// resumeHostTransaction starts the recovery of an interrupted adoption
// once the Docker Engine answers. It reports whether one was pending.
func (s *Supervisor) resumeHostTransaction(ctx context.Context) bool {
	var resume func() error
	if pending, _ := s.adoptionJournal().Pending(); pending {
		resume = func() error { _, err := s.resumeAdoption(); return err }
	} else if pending, _ := s.detachJournal().Pending(); pending {
		resume = func() error { _, err := s.RecoverDetachNow(Local(RequesterSupervisor)); return err }
	} else if pending, _ := s.recoveryJournal().Pending(); pending {
		resume = func() error { _, err := s.RecoverInstallationRestoreNow(Local(RequesterSupervisor)); return err }
	} else {
		return false
	}
	for ctx.Err() == nil {
		if _, err := s.engine.Info(ctx); err == nil {
			if err := resume(); err == nil || !errors.Is(err, jobs.ErrBusy) {
				if err != nil {
					s.logger.Error("resume the interrupted host transaction", "error", err)
				}
				return true
			}
		}
		select {
		case <-ctx.Done():
		case <-time.After(5 * time.Second):
		}
	}
	return true
}

type progressReporter struct{ report *jobs.Reporter }

func (p progressReporter) Operation(name string) {
	p.report.Logger().Debug("compose operation", "operation", name)
}

func (p progressReporter) Resource(id, parent, text, details, status string, percent int) {
	p.report.Resource(state.Resource{ID: id, Parent: parent, Text: text, Details: details, State: status, Percent: percent})
}
