// Package supervisortest provides a Docker-free engine and a ready Supervisor
// for tests of the management API and the command line.
package supervisortest

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/netip"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/compose-spec/compose-go/v2/types"
	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/netinfo"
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
	ApplyErrors  []error
	Foreign      []string
	Running      bool
	serverDigest string
	// OmitServerDigest simulates unavailable image inspection.
	OmitServerDigest bool
	Block            chan struct{}
	InfoError        error
	// ApplyHook can fail an apply for a given project.
	ApplyHook func(*types.Project) error
	// Published are ports other containers publish.
	Published []netip.AddrPort
	// Host is the scripted Docker host of adoption tests.
	Host *Host
	// DownErr makes Down fail.
	DownErr error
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
	_, e.Running = project.Services[deployment.ServiceServer]
	e.serverDigest = deployment.Digest(project.Services[deployment.ServiceServer].Image)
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
	digest := e.serverDigest
	if e.OmitServerDigest {
		digest = ""
	}
	return []runtime.ServiceStatus{
		{Service: "postgres", State: "running", Health: "healthy", Status: "Up 1 minute (healthy)"},
		{Service: "server", State: "running", Health: "healthy", Status: "Up 1 minute (healthy)", ImageDigest: digest},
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

// PublishedPorts returns Published.
func (e *Engine) PublishedPorts(context.Context, string) ([]netip.AddrPort, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.Published, nil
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
	Prober    *Prober
	root      string
	cancel    context.CancelFunc
}

// Shutdown stops the process normally, allowing running jobs to observe cancellation.
func (f *Fixture) Shutdown() {
	f.cancel()
	f.Jobs.Wait()
}

// Restart simulates a crash and a new Supervisor process on the same host.
// The old process stops touching the state and secrets: they are closed
// under its running job instead of cancelling it, so no rollback runs.
// The new process has marked unfinished jobs interrupted.
func (f *Fixture) Restart(t testing.TB) *Fixture {
	t.Helper()
	_ = f.Store.Close()
	_ = f.Secrets.Close()
	store, err := state.Open(filepath.Join(f.root, "supervisor.db"))
	if err != nil {
		t.Fatal(err)
	}
	secretStore, err := secrets.Open(filepath.Join(f.root, "secrets"))
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	manager := jobs.NewManager(ctx, store, logger)
	service := supervisor.New(store, secretStore, f.Engine, manager, logger, supervisor.Paths{StateDir: f.root, SecretsDir: filepath.Join(f.root, "secrets"), ContainerDir: filepath.Join(f.root, "container")})
	service.SetReadinessProbe(func(context.Context, string) error { return nil })
	service.SetSetupStateProbe(func(context.Context, string) (bool, error) { return true, nil })
	service.SetProber(f.Prober)
	service.SetInterfaceInspector(func() (netinfo.Report, error) { return Interfaces(), nil })
	service.SetNetworkTiming(2*time.Second, 200*time.Millisecond, 20*time.Millisecond)
	if err := service.InterruptUnfinished(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cancel()
		manager.Wait()
		store.Close()
		secretStore.Close()
	})
	return &Fixture{Supervisor: service, Store: store, Engine: f.Engine, Jobs: manager, Secrets: secretStore, StateDir: f.StateDir, SetupCode: f.SetupCode, Prober: f.Prober, root: f.root, cancel: cancel}
}

// Interfaces is the host of the fixture: loopback, one private Ethernet
// address from DHCP, and a Docker bridge.
func Interfaces() netinfo.Report {
	return netinfo.Classify([]netinfo.Raw{
		{Name: "lo", Up: true, Running: true, Loopback: true, Addresses: []netip.Prefix{netip.MustParsePrefix("127.0.0.1/8")}},
		{Name: "eth0", Up: true, Running: true, Physical: true, Addresses: []netip.Prefix{netip.MustParsePrefix("192.168.1.10/24"), netip.MustParsePrefix("fd00::10/64")}},
		{Name: "docker0", Up: true, Running: true, Addresses: []netip.Prefix{netip.MustParsePrefix("172.17.0.1/16")}},
	}, netinfo.Facts{DefaultRoutes: []string{"eth0"}, Dynamic: map[netip.Addr]bool{netip.MustParseAddr("192.168.1.10"): true}})
}

// Prober answers route checks from a script. A route answers as the fake
// Server while the fake services run, unless a result or error is set for
// its dial address or origin.
type Prober struct {
	mu             sync.Mutex
	engine         *Engine
	InstallationID string
	Results        map[string]supervisor.IdentityResult
	Errors         map[string]error
	Lookups        map[string][]netip.Addr
	// LookupHosts are the names Lookup was asked for, in order.
	LookupHosts []string
	Taken       []string
	Requests    []supervisor.IdentityRequest
}

// Set scripts the answer for a dial address or origin.
func (p *Prober) Set(key string, result supervisor.IdentityResult, err error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if err != nil {
		p.Errors[key] = err
		delete(p.Results, key)
		return
	}
	delete(p.Errors, key)
	p.Results[key] = result
}

// Identity answers a route check.
func (p *Prober) Identity(_ context.Context, request supervisor.IdentityRequest) (supervisor.IdentityResult, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.Requests = append(p.Requests, request)
	for _, key := range []string{request.Dial, request.Origin} {
		if key == "" {
			continue
		}
		if err, ok := p.Errors[key]; ok {
			return supervisor.IdentityResult{}, err
		}
		if result, ok := p.Results[key]; ok {
			return result, nil
		}
	}
	p.engine.mu.Lock()
	running := p.engine.Running
	p.engine.mu.Unlock()
	if !running {
		return supervisor.IdentityResult{}, fmt.Errorf("connection refused")
	}
	return supervisor.IdentityResult{Status: 200, Product: "tilecast", InstallationID: p.InstallationID, OrganizationName: "Springfield Library"}, nil
}

// Lookup resolves from Lookups.
func (p *Prober) Lookup(_ context.Context, host string) ([]netip.Addr, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.LookupHosts = append(p.LookupHosts, host)
	if addresses, ok := p.Lookups[host]; ok {
		return addresses, nil
	}
	return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
}

// PortFree refuses the ports in Taken.
func (p *Prober) PortFree(address string, port int) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	key := netip.AddrPortFrom(netip.MustParseAddr(address), uint16(port)).String()
	for _, taken := range p.Taken {
		if taken == key {
			return fmt.Errorf("%s is in use", key)
		}
	}
	return nil
}

// Proxy and tunnel images of the fixture release.
const (
	ProxyImage  = "docker.io/library/caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0"
	TunnelImage = "docker.io/cloudflare/cloudflared:2026.11.2@sha256:55c7e3e8d89d5e8d20b75a82f3602cbf98e06db406e73e282073cfdc5a9a3af6"
)

// InstallationID is the Tilecast installation ID the fake Server reports.
const InstallationID = "5b0b4b0e-3c1f-4f7a-9e3e-2f1d1a0c9b8a"

// Desired returns a valid schema 2 desired state: loopback only, as on a
// host without a private address.
func Desired() deployment.DesiredState {
	legacy := LegacyDesired()
	legacy.Images.Proxy, legacy.Images.Tunnel = ProxyImage, TunnelImage
	return legacy.WithNetwork(deployment.LegacyNetwork(legacy))
}

// LegacyDesired returns a valid schema 1 desired state, as Phases 1 to 3
// wrote it.
func LegacyDesired() deployment.DesiredState {
	return deployment.DesiredState{
		SchemaVersion: 1,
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
func New(t testing.TB) *Fixture { return build(t, true) }

// NewUninitialized builds a fixture of a host where the Supervisor package
// is installed but no installation exists: the state of a host before an
// adoption or a first-run restore.
func NewUninitialized(t testing.TB) *Fixture { return build(t, false) }

func build(t testing.TB, initialized bool) *Fixture {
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
	code := ""
	if initialized {
		for _, name := range []string{secrets.PostgresPassword, secrets.PresentationNetworkKey} {
			if _, err := secretStore.Ensure(name, 32); err != nil {
				t.Fatal(err)
			}
		}
		var document []byte
		code, document, err = setupcode.Issue(time.Now())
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
	}
	ctx, cancel := context.WithCancel(context.Background())
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	manager := jobs.NewManager(ctx, store, logger)
	engine := &Engine{}
	service := supervisor.New(store, secretStore, engine, manager, logger, supervisor.Paths{StateDir: root, SecretsDir: filepath.Join(root, "secrets"), ContainerDir: filepath.Join(root, "container")})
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
	prober := &Prober{engine: engine, InstallationID: InstallationID, Results: map[string]supervisor.IdentityResult{}, Errors: map[string]error{}, Lookups: map[string][]netip.Addr{}}
	service.SetProber(prober)
	service.SetInterfaceInspector(func() (netinfo.Report, error) { return Interfaces(), nil })
	service.SetNetworkTiming(2*time.Second, 200*time.Millisecond, 20*time.Millisecond)
	t.Cleanup(func() {
		cancel()
		manager.Wait()
		store.Close()
		secretStore.Close()
	})
	return &Fixture{Supervisor: service, Store: store, Engine: engine, Jobs: manager, Secrets: secretStore, StateDir: stateDir, SetupCode: code, Prober: prober, root: root, cancel: cancel}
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

// SetBlock replaces the channel that holds later applies.
func (e *Engine) SetBlock(block chan struct{}) {
	e.mu.Lock()
	e.Block = block
	e.mu.Unlock()
}

// SetInstallationID changes the identity the Server reports.
func (p *Prober) SetInstallationID(id string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.InstallationID = id
}
