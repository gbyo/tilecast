// Package supervisortest provides a Docker-free engine and a ready Supervisor
// for tests of the management API and the command line.
package supervisortest

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/compose-spec/compose-go/v2/types"
	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/runtime"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/setupcode"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

// Engine records calls and reports configurable results.
type Engine struct {
	mu       sync.Mutex
	Calls    []string
	Projects []*types.Project
	ApplyErr error
	// ApplyErrors overrides ApplyErr for successive calls, including nil.
	ApplyErrors []error
	Foreign     []string
	Running     bool
	Block       chan struct{}
	InfoError   error
	// ApplyHook can fail an apply for a given project.
	ApplyHook func(*types.Project) error
}

func (e *Engine) record(call string) {
	e.mu.Lock()
	e.Calls = append(e.Calls, call)
	e.mu.Unlock()
}

// CallList returns a copy of the recorded calls.
func (e *Engine) CallList() []string {
	e.mu.Lock()
	defer e.mu.Unlock()
	return append([]string(nil), e.Calls...)
}

func (e *Engine) Info(context.Context) (runtime.EngineInfo, error) {
	if e.InfoError != nil {
		return runtime.EngineInfo{}, e.InfoError
	}
	return runtime.EngineInfo{Version: "29.0.0", APIVersion: "1.52", OS: "linux", Architecture: "x86_64", Supported: true}, nil
}

func (e *Engine) Apply(ctx context.Context, project *types.Project, progress runtime.Progress, _ time.Duration) error {
	e.record("apply")
	e.mu.Lock()
	e.Projects = append(e.Projects, project)
	block := e.Block
	e.mu.Unlock()
	progress.Operation("up")
	progress.Resource("Image "+project.Services["server"].Image, "", "Pulling", "", "Working", 40)
	if block != nil {
		select {
		case <-block:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	progress.Resource("Container tilecast-server-1", "", "Started", "", "Done", 100)
	e.mu.Lock()
	err := e.ApplyErr
	if len(e.ApplyErrors) > 0 {
		err = e.ApplyErrors[0]
		e.ApplyErrors = e.ApplyErrors[1:]
	}
	hook := e.ApplyHook
	e.mu.Unlock()
	if err != nil {
		return err
	}
	if hook != nil {
		if err := hook(project); err != nil {
			return err
		}
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.Running = true
	return nil
}

func (e *Engine) Start(_ context.Context, project *types.Project, services []string, _ runtime.Progress, _ time.Duration) error {
	for _, secret := range project.Secrets {
		if secret.Environment != "" && project.Environment[secret.Environment] == "" {
			return fmt.Errorf("start requires the environment-sourced secret %s", secret.Environment)
		}
	}
	e.record("start " + strings.Join(services, ","))
	return nil
}

func (e *Engine) Stop(_ context.Context, _ *types.Project, services []string, _ runtime.Progress) error {
	e.record("stop " + strings.Join(services, ","))
	return nil
}

func (e *Engine) Restart(_ context.Context, _ *types.Project, services []string, _ runtime.Progress) error {
	e.record("restart " + strings.Join(services, ","))
	return nil
}

func (e *Engine) Services(context.Context, string) ([]runtime.ServiceStatus, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if !e.Running {
		return []runtime.ServiceStatus{}, nil
	}
	return []runtime.ServiceStatus{
		{Service: "postgres", State: "running", Health: "healthy", Status: "Up 1 minute (healthy)"},
		{Service: "server", State: "running", Health: "healthy", Status: "Up 1 minute (healthy)"},
	}, nil
}

func (e *Engine) Logs(_ context.Context, _, service string, _ runtime.LogOptions, w io.Writer) error {
	if service != "server" && service != "postgres" {
		return fmt.Errorf("%w: service %q", runtime.ErrNotManaged, service)
	}
	_, err := fmt.Fprintf(w, "%s log line\n", service)
	return err
}

func (e *Engine) Usage(context.Context, string) ([]runtime.ServiceUsage, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if !e.Running {
		return []runtime.ServiceUsage{}, nil
	}
	cpu := 3.5
	return []runtime.ServiceUsage{
		{Service: "postgres", MemoryBytes: 64 << 20, MemoryLimitBytes: 4 << 30},
		{Service: "server", CPUPercent: &cpu, MemoryBytes: 180 << 20, MemoryLimitBytes: 4 << 30},
	}, nil
}

func (e *Engine) ProjectContainers(context.Context, string) ([]string, []string, error) {
	return nil, e.Foreign, nil
}

// Fixture is a Supervisor with a fake engine and real state and secrets.
type Fixture struct {
	Supervisor *supervisor.Supervisor
	Store      *state.Store
	Engine     *Engine
	Jobs       *jobs.Manager
	Secrets    *secrets.Store
	StateDir   string
	// SetupCode is the code of the setup code secret the fixture created.
	SetupCode string
}

// Desired returns a valid desired state.
func Desired() deployment.DesiredState {
	return deployment.DesiredState{
		SchemaVersion: deployment.SchemaVersion,
		ProjectName:   "tilecast",
		Channel:       deployment.ChannelStable,
		ServerVersion: "0.27.0",
		Images: deployment.Images{
			Server:   "ghcr.io/gbyo/tilecast-server:0.27.0@sha256:" + strings.Repeat("a", 64),
			Postgres: "docker.io/library/postgres:17-alpine@sha256:" + strings.Repeat("b", 64),
		},
		PublicURL: "http://127.0.0.1:8080",
		Bindings:  []deployment.Binding{{Address: "127.0.0.1", Port: 8080}},
		Release: deployment.ReleaseRecord{
			Verified:     true,
			Commit:       strings.Repeat("0123456789", 4),
			ServerSigner: "https://github.com/gbyo/tilecast/.github/workflows/server-release.yml@refs/heads/main",
			VerifiedAt:   time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC),
		},
	}
}

// New builds an initialized fixture with one desired generation. The
// readiness probe succeeds once the fake services run.
func New(t testing.TB) *Fixture {
	t.Helper()
	root := t.TempDir()
	stateDir := filepath.Join(root, "state")
	store, err := state.Open(filepath.Join(root, "supervisor.db"))
	if err != nil {
		t.Fatal(err)
	}
	secretStore, err := secrets.Create(filepath.Join(root, "secrets"))
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{secrets.PostgresPassword, secrets.PresentationNetworkKey} {
		if _, err := secretStore.Ensure(name, 32); err != nil {
			t.Fatal(err)
		}
	}
	code, document, err := setupcode.Issue(time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if err := secretStore.Put(secrets.SetupCode, document); err != nil {
		t.Fatal(err)
	}
	if _, _, err := store.Initialize("managed"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.PutDesired(Desired(), "test"); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	manager := jobs.NewManager(ctx, store, logger)
	engine := &Engine{}
	service := supervisor.New(store, secretStore, engine, manager, logger, supervisor.Paths{StateDir: root, SecretsDir: filepath.Join(root, "secrets")})
	service.SetReadinessProbe(func(context.Context, string) error {
		engine.mu.Lock()
		defer engine.mu.Unlock()
		if !engine.Running {
			return fmt.Errorf("connection refused")
		}
		return nil
	})
	// Setup is required until a test says otherwise.
	service.SetSetupStateProbe(func(context.Context, string) (bool, error) { return true, nil })
	t.Cleanup(func() {
		cancel()
		manager.Wait()
		store.Close()
		secretStore.Close()
	})
	return &Fixture{Supervisor: service, Store: store, Engine: engine, Jobs: manager, Secrets: secretStore, StateDir: stateDir, SetupCode: code}
}

// WaitJob waits until the job finishes.
func (f *Fixture) WaitJob(t testing.TB, id string) state.Job {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		job, err := f.Store.Job(id)
		if err != nil {
			t.Fatal(err)
		}
		if job.Finished() {
			return job
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("job %s did not finish", id)
	return state.Job{}
}
