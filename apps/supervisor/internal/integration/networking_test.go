//go:build linux

package integration

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/netip"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/moby/moby/client"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/wait"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/netinfo"
	"github.com/tilecast/tilecast/apps/supervisor/internal/proxy"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

// TestNetworkingOnDockerHost runs the network transactions against real
// Docker, real Caddy with a test certificate authority, a real cloudflared
// container, and a real Avahi daemon on the system bus. It must run on the
// Docker host itself, because the Caddy admin socket, published ports, and
// mDNS live there. apps/supervisor/internal/integration/run-on-docker-host.sh
// runs it in a container with host networking.
//
// It does not reach Let's Encrypt or Cloudflare. Public certificates and
// real tunnels need separate qualification.
func TestNetworkingOnDockerHost(t *testing.T) {
	if os.Getenv("TILECAST_SUPERVISOR_DOCKER") != "1" || os.Getenv("TILECAST_IT_ON_HOST") != "1" {
		t.Skip("run with run-on-docker-host.sh")
	}
	sourceImage := os.Getenv("TILECAST_IT_SERVER_IMAGE")
	runDir := os.Getenv("TILECAST_IT_RUN_DIR")
	if sourceImage == "" || runDir == "" {
		t.Fatal("TILECAST_IT_SERVER_IMAGE and TILECAST_IT_RUN_DIR are required")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Minute)
	defer cancel()
	docker, err := client.New(client.FromEnv, client.WithAPIVersionNegotiation())
	if err != nil {
		t.Fatal(err)
	}
	defer docker.Close()
	registry, err := testcontainers.Run(ctx, "registry:3",
		testcontainers.WithExposedPorts("5000/tcp"),
		testcontainers.WithWaitStrategy(wait.ForHTTP("/v2/").WithPort("5000/tcp").WithStartupTimeout(time.Minute)),
	)
	testcontainers.CleanupContainer(t, registry)
	if err != nil {
		t.Fatal(err)
	}
	registryPort, err := registry.MappedPort(ctx, "5000/tcp")
	if err != nil {
		t.Fatal(err)
	}
	repository := fmt.Sprintf("localhost:%d/tilecast-server", registryPort.Num())
	serverImage := pushToRegistry(t, ctx, docker, sourceImage, repository)
	h := newHarness(t, ctx, docker, serverImage, repository)

	// The proxy admin socket directory is shared with the Docker host.
	adminDir := filepath.Join(runDir, h.desired.ProjectName)
	t.Cleanup(func() { _ = os.RemoveAll(adminDir) })
	httpPort, httpsPort := freePort(t), freePort(t)
	policy := h.supervisor.Policy()
	policy.ProxyAdminDir = adminDir
	policy.ProxyHostPorts = [2]int{httpPort, httpsPort}
	h.supervisor.SetPolicy(policy)
	h.supervisor.SetProxyIssuer(proxy.IssuerInternal)
	roots := &caddyRoots{socket: filepath.Join(adminDir, "admin.sock")}
	prober := &testProber{Prober: supervisor.HostProber(roots.pool), identities: map[string]supervisor.IdentityResult{}}
	h.supervisor.SetProber(prober)
	h.supervisor.SetNetworkTiming(3*time.Minute, 90*time.Second, 2*time.Second)
	discoveryCtx, stopDiscovery := context.WithCancel(ctx)
	defer stopDiscovery()
	go h.supervisor.RunDiscovery(discoveryCtx)

	h.run(t, func() (state.Job, error) { return h.supervisor.Reconcile(supervisor.Local("integration")) })
	waitReady(t, ctx, h)

	report, err := netinfo.Inspect()
	if err != nil || report.Recommendation == nil {
		t.Fatalf("no local address on the Docker host: %+v %v", report, err)
	}
	address := report.Recommendation.Address
	localPort := freeAddressPort(t, address)
	localOrigin := "http://" + net.JoinHostPort(address, fmt.Sprint(localPort))
	const hostname = "signage.tilecast-it.example.org"
	remoteOrigin := "https://" + hostname

	local := deployment.Network{
		RecoveryPort: h.desired.Network.RecoveryPort,
		Local:        deployment.LocalAccess{Enabled: true, Address: address, Port: localPort},
		Remote:       deployment.RemoteAccess{Mode: deployment.RemoteNone},
		Discovery:    deployment.Discovery{Enabled: true},
	}
	// The Owner exists before anyone changes the network: first-run setup
	// happens at the recovery address, as through an SSH tunnel.
	recoveryOrigin := fmt.Sprintf("http://127.0.0.1:%d", h.desired.Network.RecoveryPort)
	owner := newStudio(t, recoveryOrigin, h.issueSetupCode(t), nil)
	installationID, _ := getJSON(t, http.DefaultClient, recoveryOrigin+"/api/v1/system/identity")["installationId"].(string)
	if installationID == "" {
		t.Fatal("no installation ID after setup")
	}

	t.Run("local access with discovery commits after confirmation", func(t *testing.T) {
		changeAndConfirm(t, h, local, "", localOrigin)
		if identity := getJSON(t, http.DefaultClient, localOrigin+"/api/v1/system/identity"); identity["installationId"] != installationID {
			t.Fatalf("identity = %v", identity)
		}
		waitAdvertised(t, ctx, localOrigin, installationID)
	})

	t.Run("discovery recovers when Avahi restarts", func(t *testing.T) {
		if output, err := exec.Command("pkill", "-x", "avahi-daemon").CombinedOutput(); err != nil {
			t.Fatalf("stop avahi: %v %s", err, output)
		}
		time.Sleep(2 * time.Second)
		if output, err := exec.Command("avahi-daemon", "--daemonize", "--no-drop-root", "--no-rlimits").CombinedOutput(); err != nil {
			t.Fatalf("start avahi: %v %s", err, output)
		}
		waitAdvertised(t, ctx, localOrigin, installationID)
	})

	localPlayer := pair(t, owner, localOrigin, nil, installationID)

	mixed := local
	mixed.Remote = deployment.RemoteAccess{Mode: deployment.RemoteManagedHTTPS, Hostname: hostname, ProxyAddresses: []string{address}}
	prober.setLookup(hostname, "192.0.2.10")
	remote := &http.Client{Timeout: 30 * time.Second, Transport: &http.Transport{
		TLSClientConfig: &tls.Config{VerifyConnection: requireHybridTLS},
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			if strings.HasPrefix(addr, hostname+":") {
				addr = net.JoinHostPort(address, fmt.Sprint(httpsPort))
			}
			return (&net.Dialer{}).DialContext(ctx, network, addr)
		},
	}}

	t.Run("managed HTTPS with local Players commits after confirmation", func(t *testing.T) {
		changeAndConfirm(t, h, mixed, "", remoteOrigin)
		remote.Transport.(*http.Transport).TLSClientConfig.RootCAs = roots.pool()
		identity := getJSON(t, remote, remoteOrigin+"/api/v1/system/identity")
		if identity["installationId"] != installationID {
			t.Fatalf("remote identity = %v", identity)
		}
		view, err := h.supervisor.Network(ctx)
		if err != nil || view.Certificate == nil || view.StudioOrigin != remoteOrigin {
			t.Fatalf("view = %+v %v", view, err)
		}
		// Caddy's local test CA can issue a certificate inside the expiry warning window.
		if state := view.Certificate.State; state != "valid" && state != "expiring" {
			t.Fatalf("certificate = %+v", view.Certificate)
		}
		if len(view.PlayerOrigins) != 2 || view.PlayerOrigins[0].URL != localOrigin || view.PlayerOrigins[1].URL != remoteOrigin {
			t.Fatalf("player origins = %+v", view.PlayerOrigins)
		}
		// The admin API is not published anywhere.
		for _, port := range []int{2019, httpPort, httpsPort} {
			if response, err := http.Get(fmt.Sprintf("http://%s/config/", net.JoinHostPort(address, fmt.Sprint(port)))); err == nil {
				body, _ := io.ReadAll(response.Body)
				response.Body.Close()
				if strings.Contains(string(body), "admin.sock") {
					t.Fatalf("port %d serves the Caddy configuration", port)
				}
			}
		}
		endpoint := net.JoinHostPort(address, fmt.Sprint(httpsPort))
		dialer := &net.Dialer{Timeout: 5 * time.Second}
		classical, err := tls.DialWithDialer(dialer, "tcp", endpoint, &tls.Config{
			ServerName: hostname, RootCAs: roots.pool(), MinVersion: tls.VersionTLS13,
			CurvePreferences: []tls.CurveID{tls.X25519},
		})
		if err != nil {
			t.Fatalf("classical TLS client: %v", err)
		}
		state := classical.ConnectionState()
		classical.Close()
		if state.CurveID != tls.X25519 {
			t.Fatalf("classical TLS negotiated %s", state.CurveID)
		}
		// An unknown host name gets no certificate.
		conn, err := tls.DialWithDialer(dialer, "tcp", endpoint, &tls.Config{ServerName: "attacker.example.net", RootCAs: roots.pool()})
		if err == nil {
			conn.Close()
			t.Fatal("the proxy completed TLS for an unknown host name")
		}
	})

	remotePlayer := pair(t, owner, remoteOrigin, remote, installationID)

	t.Run("local and remote Players reach the same installation", func(t *testing.T) {
		for name, check := range map[string]struct {
			client     *http.Client
			origin     string
			credential string
		}{
			"local Player locally":   {http.DefaultClient, localOrigin, localPlayer},
			"remote Player remotely": {remote, remoteOrigin, remotePlayer},
			"local Player remotely":  {remote, remoteOrigin, localPlayer},
		} {
			if status := playerGet(t, check.client, check.origin, check.credential, "/api/v1/player/manifest"); status != http.StatusOK && status != http.StatusNotModified {
				t.Errorf("%s manifest = %d", name, status)
			}
			if err := websocketUpgrade(check.origin, check.credential, address, httpsPort, roots.pool()); err != nil {
				t.Errorf("%s socket: %v", name, err)
			}
		}
		// A large upload and a download pass the proxy unchanged.
		studio := newStudio(t, remoteOrigin, "", remote)
		size := 8 << 20
		upload := studio.post(t, "/api/v1/uploads", map[string]any{"filename": "large.png", "mimeType": "image/png", "sizeBytes": size}, http.StatusCreated)
		chunk := make([]byte, size)
		_, _ = rand.Read(chunk)
		request, _ := http.NewRequest(http.MethodPatch, remoteOrigin+"/api/v1/uploads/"+upload["id"].(string), bytes.NewReader(chunk))
		request.Header.Set("Upload-Offset", "0")
		request.Header.Set("Content-Type", "application/offset+octet-stream")
		request.Header.Set("X-CSRF-Token", studio.csrf)
		response, err := studio.http.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
		if response.StatusCode != http.StatusNoContent || response.Header.Get("Upload-Offset") != fmt.Sprint(size) {
			t.Fatalf("upload through the proxy = %d offset %s", response.StatusCode, response.Header.Get("Upload-Offset"))
		}
		localArchive := download(t, http.DefaultClient, localOrigin+"/api/v1/install/airplay/uxplay")
		remoteArchive := download(t, remote, remoteOrigin+"/api/v1/install/airplay/uxplay")
		if len(localArchive) < 1024 || !bytes.Equal(localArchive, remoteArchive) {
			t.Fatalf("downloads differ: %d and %d bytes", len(localArchive), len(remoteArchive))
		}
	})

	t.Run("local Players keep working without the Internet route", func(t *testing.T) {
		proxyID := serviceContainer(t, ctx, docker, h.desired.ProjectName, deployment.ServiceProxy)
		if _, err := docker.ContainerStop(ctx, proxyID, client.ContainerStopOptions{}); err != nil {
			t.Fatal(err)
		}
		if _, err := remote.Get(remoteOrigin + "/api/v1/system/identity"); err == nil {
			t.Fatal("the remote route still answers")
		}
		if status := playerGet(t, http.DefaultClient, localOrigin, localPlayer, "/api/v1/player/manifest"); status != http.StatusOK && status != http.StatusNotModified {
			t.Fatalf("local manifest without the remote route = %d", status)
		}
		if err := websocketUpgrade(localOrigin, localPlayer, address, httpsPort, nil); err != nil {
			t.Fatalf("local socket without the remote route: %v", err)
		}
		// Repair brings the remote route back.
		h.run(t, func() (state.Job, error) { return h.supervisor.Reconcile(supervisor.Local("integration")) })
		waitRemote(t, remote, remoteOrigin)
	})

	t.Run("a project-wide stop includes the managed HTTPS proxy", func(t *testing.T) {
		proxyID := serviceContainer(t, ctx, docker, h.desired.ProjectName, deployment.ServiceProxy)
		h.run(t, func() (state.Job, error) {
			return h.supervisor.ServiceAction(supervisor.JobStop, supervisor.Local("integration"), nil)
		})
		inspect, err := docker.ContainerInspect(ctx, proxyID, client.ContainerInspectOptions{})
		if err != nil {
			t.Fatal(err)
		}
		if inspect.Container.State == nil || inspect.Container.State.Running {
			t.Fatal("the managed proxy survived a project-wide stop")
		}
		h.run(t, func() (state.Job, error) {
			return h.supervisor.ServiceAction(supervisor.JobStart, supervisor.Local("integration"), nil)
		})
		waitRemote(t, remote, remoteOrigin)
	})

	t.Run("a certificate that is not trusted rolls back", func(t *testing.T) {
		before, _ := h.store.Desired()
		broken := mixed
		broken.Remote.Hostname = "other.tilecast-it.example.org"
		prober.setLookup(broken.Remote.Hostname, "192.0.2.10")
		roots.distrust(true)
		job := startChange(t, h, broken, "")
		finished := h.wait(t, job.ID)
		roots.distrust(false)
		if finished.Status != state.JobFailed || finished.Error.Code != "tls_invalid" || !finished.Reached(supervisor.CheckpointNetworkRolledBack) {
			t.Fatalf("job = %s %+v", finished.Status, finished.Error)
		}
		after, _ := h.store.Desired()
		if after.Desired.PublicURL != before.Desired.PublicURL {
			t.Fatalf("public URL after rollback = %s", after.Desired.PublicURL)
		}
		waitRemote(t, remote, remoteOrigin)
	})

	t.Run("the tunnel connector is contained and a cancelled change rolls back", func(t *testing.T) {
		tunnelNetwork := local
		tunnelNetwork.Remote = deployment.RemoteAccess{Mode: deployment.RemoteCloudflareTunnel, Hostname: "tunnel.tilecast-it.example.org"}
		// The route check answers as the Cloudflare edge would once the
		// published application route exists. The connector itself cannot
		// connect: the token is not a real tunnel.
		prober.setIdentity("https://tunnel.tilecast-it.example.org", supervisor.IdentityResult{Status: 200, Product: "tilecast", InstallationID: installationID})
		token := fakeConnectorToken(t)
		job := startChange(t, h, tunnelNetwork, token)
		pending := waitForConfirmation(t, h, job.ID)

		connector := serviceContainer(t, ctx, docker, h.desired.ProjectName, deployment.ServiceTunnel)
		inspect, err := docker.ContainerInspect(ctx, connector, client.ContainerInspectOptions{})
		if err != nil {
			t.Fatal(err)
		}
		container := inspect.Container
		networks := slices.Sorted(func(yield func(string) bool) {
			for name := range container.NetworkSettings.Networks {
				if !yield(strings.TrimPrefix(name, h.desired.ProjectName+"_")) {
					return
				}
			}
		})
		if !slices.Equal(networks, []string{"tunnel", "tunnel_egress"}) {
			t.Fatalf("connector networks = %v", networks)
		}
		raw, _ := json.Marshal(container.Config)
		if strings.Contains(string(raw), token) {
			t.Fatal("the connector configuration contains the token")
		}
		if container.HostConfig.Privileged || len(container.HostConfig.PortBindings) > 0 || container.HostConfig.NetworkMode == "host" {
			t.Fatalf("connector host config = %+v", container.HostConfig)
		}
		for _, mount := range container.Mounts {
			if mount.Type == "bind" && mount.Destination != "/run/secrets/tunnel_token" {
				t.Fatalf("connector mount %+v", mount)
			}
		}
		stat, err := docker.ContainerStatPath(ctx, connector, client.ContainerStatPathOptions{Path: "/run/secrets/tunnel_token"})
		if err != nil || stat.Stat.Mode.Perm() != 0o400 {
			t.Fatalf("token file = %+v %v", stat, err)
		}
		logs := containerLogs(t, ctx, docker, connector)
		if strings.Contains(logs, token) {
			t.Fatal("the connector log contains the token")
		}
		if err := h.supervisor.CancelNetwork(pending.ID); err != nil {
			t.Fatal(err)
		}
		finished := h.wait(t, job.ID)
		if finished.Error == nil || finished.Error.Code != "cancelled" {
			t.Fatalf("job = %+v", finished.Error)
		}
		if h.secrets.Exists(secrets.TunnelToken) {
			t.Fatal("the token survived the cancelled change")
		}
		if containers := serviceContainers(t, ctx, docker, h.desired.ProjectName, deployment.ServiceTunnel); len(containers) != 0 {
			t.Fatalf("the connector survived the rollback: %v", containers)
		}
		waitRemote(t, remote, remoteOrigin)
	})

	t.Run("the local reset removes remote access", func(t *testing.T) {
		h.run(t, func() (state.Job, error) { return h.supervisor.ResetNetwork(supervisor.Local("integration"), "", 0) })
		if containers := serviceContainers(t, ctx, docker, h.desired.ProjectName, deployment.ServiceProxy); len(containers) != 0 {
			t.Fatalf("the proxy survived the reset: %v", containers)
		}
		identity := getJSON(t, http.DefaultClient, localOrigin+"/api/v1/system/identity")
		if identity["installationId"] != installationID {
			t.Fatalf("identity after reset = %v", identity)
		}
		if status := playerGet(t, http.DefaultClient, localOrigin, remotePlayer, "/api/v1/player/manifest"); status != http.StatusOK && status != http.StatusNotModified {
			t.Fatalf("the remote Player lost its pairing: %d", status)
		}
	})
}

// caddyRoots reads the root of Caddy's local test CA through the admin
// socket.
type caddyRoots struct {
	socket  string
	mu      sync.Mutex
	broken  bool
	trusted *x509.CertPool
}

func (c *caddyRoots) distrust(value bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.broken = value
}

func (c *caddyRoots) pool() *x509.CertPool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.broken {
		return x509.NewCertPool()
	}
	if c.trusted != nil {
		return c.trusted
	}
	httpClient := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", c.socket)
	}}}
	response, err := httpClient.Get("http://caddy/pki/ca/local")
	if err != nil {
		return x509.NewCertPool()
	}
	defer response.Body.Close()
	var ca struct {
		Root string `json:"root_certificate"`
	}
	if json.NewDecoder(response.Body).Decode(&ca) != nil || ca.Root == "" {
		return x509.NewCertPool()
	}
	pool := x509.NewCertPool()
	if pool.AppendCertsFromPEM([]byte(ca.Root)) {
		c.trusted = pool
	}
	return pool
}

// testProber resolves the test host names and can answer for a public
// route that only Cloudflare could provide. Everything else is the real
// host prober.
type testProber struct {
	supervisor.Prober
	mu         sync.Mutex
	lookups    map[string]netip.Addr
	identities map[string]supervisor.IdentityResult
}

func (p *testProber) setLookup(host, address string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.lookups == nil {
		p.lookups = map[string]netip.Addr{}
	}
	p.lookups[host] = netip.MustParseAddr(address)
}

func (p *testProber) setIdentity(origin string, result supervisor.IdentityResult) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.identities[origin] = result
}

func (p *testProber) Lookup(ctx context.Context, host string) ([]netip.Addr, error) {
	p.mu.Lock()
	address, ok := p.lookups[host]
	p.mu.Unlock()
	if ok {
		return []netip.Addr{address}, nil
	}
	return p.Prober.Lookup(ctx, host)
}

func (p *testProber) Identity(ctx context.Context, request supervisor.IdentityRequest) (supervisor.IdentityResult, error) {
	p.mu.Lock()
	result, ok := p.identities[request.Origin]
	p.mu.Unlock()
	if ok && request.Dial == "" {
		return result, nil
	}
	return p.Prober.Identity(ctx, request)
}

func startChange(t *testing.T, h *harness, network deployment.Network, token string) state.Job {
	t.Helper()
	current, err := h.store.Desired()
	if err != nil {
		t.Fatal(err)
	}
	change := supervisor.NetworkChange{Revision: current.Number, Network: network, TokenAction: supervisor.TokenKeep}
	if token != "" {
		change.TokenAction, change.Token = supervisor.TokenReplace, token
	} else if current.Desired.Network != nil && current.Desired.Network.Remote.TokenSet && network.Remote.Mode != deployment.RemoteCloudflareTunnel {
		change.TokenAction = supervisor.TokenRemove
	}
	plan, err := h.supervisor.PlanNetwork(h.ctx, change)
	if err != nil {
		t.Fatal(err)
	}
	if !plan.Ready {
		t.Fatalf("plan is not ready: %+v", plan.Checks)
	}
	job, err := h.supervisor.ChangeNetwork(supervisor.Local("integration"), change)
	if err != nil {
		t.Fatal(err)
	}
	return job
}

func changeAndConfirm(t *testing.T, h *harness, network deployment.Network, token, origin string) {
	t.Helper()
	job := startChange(t, h, network, token)
	pending := waitForConfirmation(t, h, job.ID)
	if err := h.supervisor.ConfirmNetwork(pending.ID, origin); err != nil {
		t.Fatal(err)
	}
	if finished := h.wait(t, job.ID); finished.Status != state.JobSucceeded {
		t.Fatalf("change = %s %+v", finished.Status, finished.Error)
	}
}

func waitForConfirmation(t *testing.T, h *harness, jobID string) supervisor.NetworkTransaction {
	t.Helper()
	// Network probes and caches certificate status. Wait for this job to
	// verify its routes before reading Network, so the probe sees the new proxy.
	deadline := time.Now().Add(6 * time.Minute)
	for time.Now().Before(deadline) {
		job, err := h.store.Job(jobID)
		if err != nil {
			t.Fatal(err)
		}
		if job.Finished() {
			t.Fatalf("the change ended: %s %+v", job.Status, job.Error)
		}
		if job.Phase == supervisor.PhaseAwaitingConfirmation {
			view, err := h.supervisor.Network(h.ctx)
			if err != nil {
				t.Fatal(err)
			}
			if pending := view.Transaction; pending != nil && pending.JobID == jobID && pending.Phase == job.Phase {
				return *pending
			}
			t.Fatal("the network job is waiting without its pending transaction")
		}
		time.Sleep(time.Second)
	}
	t.Fatalf("network job %s did not reach confirmation", jobID)
	return supervisor.NetworkTransaction{}
}

func waitAdvertised(t *testing.T, ctx context.Context, baseURL, installationID string) {
	t.Helper()
	deadline := time.Now().Add(90 * time.Second)
	var output []byte
	for time.Now().Before(deadline) {
		browseCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		output, _ = exec.CommandContext(browseCtx, "avahi-browse", "--resolve", "--parsable", "--terminate", "_tilecast._tcp").Output()
		cancel()
		for _, line := range strings.Split(string(output), "\n") {
			if strings.HasPrefix(line, "=") && strings.Contains(line, `"base-url=`+baseURL+`"`) &&
				strings.Contains(line, `"installation-id=`+installationID+`"`) && strings.Contains(line, `"path=/api/v1/system/identity"`) &&
				strings.Contains(line, `"api-version=v1"`) {
				return
			}
		}
		time.Sleep(2 * time.Second)
	}
	t.Fatalf("the record is not advertised:\n%s", output)
}

func waitRemote(t *testing.T, remote *http.Client, origin string) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Minute)
	for time.Now().Before(deadline) {
		if response, err := remote.Get(origin + "/api/v1/system/identity"); err == nil {
			response.Body.Close()
			if response.StatusCode == http.StatusOK {
				return
			}
		}
		time.Sleep(2 * time.Second)
	}
	t.Fatalf("%s did not answer again", origin)
}

func freeAddressPort(t *testing.T, address string) int {
	t.Helper()
	for range 20 {
		port := freePort(t)
		listener, err := net.Listen("tcp", net.JoinHostPort(address, fmt.Sprint(port)))
		if err == nil {
			listener.Close()
			return port
		}
	}
	t.Fatal("no free port")
	return 0
}

// studio is a Studio session.
type studio struct {
	origin string
	http   *http.Client
	csrf   string
}

const ownerPassword = "correct horse battery staple 42"

// newStudio completes first-run setup with the setup code, or signs in
// when setupCode is empty.
func newStudio(t *testing.T, origin, setupCode string, base *http.Client) *studio {
	t.Helper()
	jar, _ := cookiejar.New(nil)
	httpClient := &http.Client{Jar: jar, Timeout: 60 * time.Second}
	if base != nil {
		httpClient.Transport = base.Transport
	}
	s := &studio{origin: origin, http: httpClient}
	var data map[string]any
	if setupCode != "" {
		data = s.post(t, "/api/v1/auth/setup", map[string]any{"organizationName": "Springfield Library", "ownerName": "Pat Owner", "username": "owner", "password": ownerPassword, "setupCode": setupCode}, http.StatusCreated)
	} else {
		data = s.post(t, "/api/v1/auth/login", map[string]any{"username": "owner", "password": ownerPassword}, http.StatusOK)
	}
	s.csrf, _ = data["csrfToken"].(string)
	if s.csrf == "" {
		t.Fatalf("no CSRF token: %v", data)
	}
	return s
}

func (s *studio) post(t *testing.T, path string, body any, want int) map[string]any {
	t.Helper()
	encoded, _ := json.Marshal(body)
	request, _ := http.NewRequest(http.MethodPost, s.origin+path, bytes.NewReader(encoded))
	request.Header.Set("Content-Type", "application/json")
	if s.csrf != "" {
		request.Header.Set("X-CSRF-Token", s.csrf)
	}
	response, err := s.http.Do(request)
	if err != nil {
		t.Fatalf("POST %s: %v", path, err)
	}
	defer response.Body.Close()
	raw, _ := io.ReadAll(response.Body)
	if response.StatusCode != want {
		t.Fatalf("POST %s = %d %s", path, response.StatusCode, raw)
	}
	var envelope struct {
		Data map[string]any `json:"data"`
	}
	_ = json.Unmarshal(raw, &envelope)
	return envelope.Data
}

// pair runs the pairing protocol for a Player at origin and returns its
// device credential.
func pair(t *testing.T, owner *studio, origin string, base *http.Client, installationID string) string {
	t.Helper()
	httpClient := http.DefaultClient
	if base != nil {
		httpClient = base
	}
	playerPost := func(path string, body any, header string, want int) map[string]any {
		encoded, _ := json.Marshal(body)
		request, _ := http.NewRequest(http.MethodPost, origin+path, bytes.NewReader(encoded))
		request.Header.Set("Content-Type", "application/json")
		if header != "" {
			request.Header.Set("Authorization", header)
		}
		response, err := httpClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		raw, _ := io.ReadAll(response.Body)
		if response.StatusCode != want {
			t.Fatalf("POST %s = %d %s", path, response.StatusCode, raw)
		}
		var envelope struct {
			Data map[string]any `json:"data"`
		}
		_ = json.Unmarshal(raw, &envelope)
		return envelope.Data
	}
	session := playerPost("/api/v1/player/pairing-sessions", map[string]any{
		"installationId": installationID,
		"metadata": map[string]any{
			"playerInstallationId": uuid.NewString(), "platform": "linux", "manufacturer": "Integration", "model": "Test",
			"androidVersion": "n/a", "playerVersion": "it", "screenWidth": 1920, "screenHeight": 1080, "density": 1,
			"locale": "en-US", "timezone": "UTC",
		},
	}, "", http.StatusCreated)
	resolved := owner.post(t, "/api/v1/screens/pairing/resolve", map[string]any{"code": session["code"]}, http.StatusOK)
	owner.post(t, "/api/v1/screens/pairing/"+resolved["id"].(string)+"/approve", map[string]any{"name": "Screen " + session["code"].(string)}, http.StatusOK)
	request, _ := http.NewRequest(http.MethodGet, origin+"/api/v1/player/pairing-sessions/"+session["id"].(string), nil)
	request.Header.Set("Authorization", "Pairing "+session["pollSecret"].(string))
	response, err := httpClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	var poll struct {
		Data map[string]any `json:"data"`
	}
	_ = json.NewDecoder(response.Body).Decode(&poll)
	response.Body.Close()
	enrolled := playerPost("/api/v1/player/enroll", map[string]any{"pairingSessionId": session["id"], "enrollmentToken": poll.Data["enrollmentToken"]}, "", http.StatusCreated)
	credential, _ := enrolled["deviceCredential"].(string)
	if !strings.HasPrefix(credential, "tc_device_") {
		t.Fatalf("enrollment = %v", enrolled)
	}
	return credential
}

func playerGet(t *testing.T, httpClient *http.Client, origin, credential, path string) int {
	t.Helper()
	request, _ := http.NewRequest(http.MethodGet, origin+path, nil)
	request.Header.Set("Authorization", "Bearer "+credential)
	response, err := httpClient.Do(request)
	if err != nil {
		t.Fatalf("GET %s%s: %v", origin, path, err)
	}
	_, _ = io.Copy(io.Discard, response.Body)
	response.Body.Close()
	return response.StatusCode
}

// Both endpoints use their normal group preferences. Check the group the
// handshake selected, since a successful TLS 1.3 connection can use X25519 alone.
func requireHybridTLS(state tls.ConnectionState) error {
	if state.Version != tls.VersionTLS13 || state.CurveID != tls.X25519MLKEM768 {
		return fmt.Errorf("expected TLS 1.3 with X25519MLKEM768, got %s with %s", tls.VersionName(state.Version), state.CurveID)
	}
	return nil
}

// websocketUpgrade opens the Player socket and expects 101. For the HTTPS
// origin it connects to the proxy address with the origin's server name.
func websocketUpgrade(origin, credential, address string, httpsPort int, roots *x509.CertPool) error {
	parsed, _ := url.Parse(origin)
	var conn net.Conn
	var err error
	if parsed.Scheme == "https" {
		conn, err = tls.DialWithDialer(&net.Dialer{Timeout: 10 * time.Second}, "tcp", net.JoinHostPort(address, fmt.Sprint(httpsPort)), &tls.Config{
			ServerName: parsed.Hostname(), RootCAs: roots, NextProtos: []string{"http/1.1"}, VerifyConnection: requireHybridTLS,
		})
	} else {
		conn, err = net.DialTimeout("tcp", parsed.Host, 10*time.Second)
	}
	if err != nil {
		return err
	}
	defer conn.Close()
	key := make([]byte, 16)
	_, _ = rand.Read(key)
	request := "GET /api/v1/player/socket HTTP/1.1\r\nHost: " + parsed.Host + "\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n" +
		"Sec-WebSocket-Key: " + base64.StdEncoding.EncodeToString(key) + "\r\nAuthorization: Bearer " + credential + "\r\n\r\n"
	_ = conn.SetDeadline(time.Now().Add(15 * time.Second))
	if _, err := io.WriteString(conn, request); err != nil {
		return err
	}
	status, err := bufio.NewReader(conn).ReadString('\n')
	if err != nil {
		return err
	}
	if !strings.Contains(status, " 101 ") {
		return fmt.Errorf("status %q", strings.TrimSpace(status))
	}
	return nil
}

func getJSON(t *testing.T, httpClient *http.Client, target string) map[string]any {
	t.Helper()
	response, err := httpClient.Get(target)
	if err != nil {
		t.Fatalf("GET %s: %v", target, err)
	}
	defer response.Body.Close()
	var envelope struct {
		Data map[string]any `json:"data"`
	}
	_ = json.NewDecoder(response.Body).Decode(&envelope)
	return envelope.Data
}

func download(t *testing.T, httpClient *http.Client, target string) []byte {
	t.Helper()
	response, err := httpClient.Get(target)
	if err != nil {
		t.Fatalf("GET %s: %v", target, err)
	}
	defer response.Body.Close()
	body, _ := io.ReadAll(response.Body)
	if response.StatusCode != http.StatusOK {
		t.Fatalf("GET %s = %d", target, response.StatusCode)
	}
	return body
}

func serviceContainers(t *testing.T, ctx context.Context, docker *client.Client, project, service string) []string {
	t.Helper()
	list, err := docker.ContainerList(ctx, client.ContainerListOptions{All: true, Filters: make(client.Filters).Add("label", "com.docker.compose.project="+project).Add("label", "com.docker.compose.service="+service)})
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, item := range list.Items {
		ids = append(ids, item.ID)
	}
	return ids
}

func serviceContainer(t *testing.T, ctx context.Context, docker *client.Client, project, service string) string {
	t.Helper()
	ids := serviceContainers(t, ctx, docker, project, service)
	if len(ids) != 1 {
		t.Fatalf("%s containers = %v", service, ids)
	}
	return ids[0]
}

func containerLogs(t *testing.T, ctx context.Context, docker *client.Client, id string) string {
	t.Helper()
	reader, err := docker.ContainerLogs(ctx, id, client.ContainerLogsOptions{ShowStdout: true, ShowStderr: true})
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	raw, _ := io.ReadAll(reader)
	return string(raw)
}

func fakeConnectorToken(t *testing.T) string {
	t.Helper()
	secret := make([]byte, 32)
	account := make([]byte, 16)
	_, _ = rand.Read(secret)
	_, _ = rand.Read(account)
	raw, _ := json.Marshal(map[string]string{"a": hex.EncodeToString(account), "t": uuid.NewString(), "s": base64.StdEncoding.EncodeToString(secret)})
	return base64.StdEncoding.EncodeToString(raw)
}
