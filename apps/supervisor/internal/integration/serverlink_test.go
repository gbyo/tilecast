//go:build linux

package integration

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/moby/moby/client"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/wait"

	"github.com/tilecast/tilecast/apps/supervisor/internal/api"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

// TestServerLinkOnDocker runs the Server socket in front of a real
// deployment: authenticated status and jobs, a repair that the container
// runtime carries out, credential rotation, a Supervisor restart with a new
// socket in the same directory, and refused callers.
//
// With TILECAST_SUPERVISOR_DEV_HOLD set to a directory, the test keeps the
// Supervisor running after the checks, with the Server socket at
// DIR/server.sock and the credential in DIR/token, until DIR/stop exists.
// A Tilecast Server started with TILECAST_SUPERVISOR_SOCKET and
// TILECAST_SUPERVISOR_TOKEN_FILE then shows a real Managed installation in
// Studio. This is how the Phase 3 screenshots were taken.
func TestServerLinkOnDocker(t *testing.T) {
	if os.Getenv("TILECAST_SUPERVISOR_DOCKER") != "1" {
		t.Skip("set TILECAST_SUPERVISOR_DOCKER=1 to run against a Docker Engine")
	}
	sourceImage := os.Getenv("TILECAST_IT_SERVER_IMAGE")
	if sourceImage == "" {
		t.Skip("set TILECAST_IT_SERVER_IMAGE to a Server image built from this branch")
	}
	testcontainers.SkipIfProviderIsNotHealthy(t)
	hold := os.Getenv("TILECAST_SUPERVISOR_DEV_HOLD")
	timeout := 18 * time.Minute
	if hold != "" {
		timeout = 3 * time.Hour
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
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
	h.run(t, func() (state.Job, error) { return h.supervisor.Reconcile(supervisor.Local("integration")) })
	waitReady(t, ctx, h)

	dir := hold
	if dir == "" {
		dir = shortDir(t)
	}
	socket := filepath.Join(dir, "server.sock")
	credential := func() ([]byte, error) { return h.secrets.Read(secrets.ServerCredential) }
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	serve := func() (stop func()) {
		_ = os.Remove(socket)
		listener, err := net.Listen("unix", socket)
		if err != nil {
			t.Fatal(err)
		}
		serveCtx, stopServe := context.WithCancel(ctx)
		done := make(chan struct{})
		link := api.NewLinkServer(h.supervisor, credential, []int{os.Getuid()}, logger)
		go func() { _ = link.Serve(serveCtx, listener); close(done) }()
		return func() { stopServe(); <-done }
	}
	stop := serve()
	token, err := h.secrets.Read(secrets.ServerCredential)
	if err != nil {
		t.Fatal(err)
	}
	call := func(method, path, token string, body any) (int, map[string]any) {
		t.Helper()
		var reader io.Reader
		if body != nil {
			encoded, _ := json.Marshal(body)
			reader = bytes.NewReader(encoded)
		}
		request, _ := http.NewRequestWithContext(ctx, method, "http://supervisor"+path, reader)
		request.Header.Set("Authorization", "Bearer "+token)
		request.Header.Set(api.ProtocolHeader, "1")
		if body != nil {
			request.Header.Set("Content-Type", "application/json")
		}
		httpClient := &http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", socket)
		}}}
		response, err := httpClient.Do(request)
		if err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
		defer response.Body.Close()
		var decoded map[string]any
		_ = json.NewDecoder(response.Body).Decode(&decoded)
		return response.StatusCode, decoded
	}

	t.Run("authenticated status reflects the real deployment", func(t *testing.T) {
		status, body := call(http.MethodPost, "/v1/handshake", string(token), map[string]any{"protocols": []int{1}, "serverVersion": "0.28.0"})
		if status != http.StatusOK {
			t.Fatalf("handshake = %d %v", status, body)
		}
		status, body = call(http.MethodGet, "/v1/status", string(token), nil)
		data, _ := body["data"].(map[string]any)
		services, _ := data["services"].([]any)
		if status != http.StatusOK || len(services) != 2 {
			t.Fatalf("status = %d %v", status, body)
		}
		raw, _ := json.Marshal(body)
		if strings.Contains(string(raw), string(token)) || strings.Contains(string(raw), "rootDir") {
			t.Fatalf("status leaks: %s", raw)
		}
	})

	t.Run("repair runs through the container runtime", func(t *testing.T) {
		status, body := call(http.MethodPost, "/v1/repair", string(token), map[string]any{"actor": map[string]any{"id": "0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a7b", "name": "Integration Owner"}})
		if status != http.StatusAccepted {
			t.Fatalf("repair = %d %v", status, body)
		}
		id := body["data"].(map[string]any)["id"].(string)
		job := h.wait(t, id)
		if job.Status != state.JobSucceeded || job.Requester != supervisor.RequesterServer || job.Actor == nil {
			t.Fatalf("repair job = %+v", job)
		}
		if status, body := call(http.MethodPost, "/v1/repair", string(token), map[string]any{}); status != http.StatusTooManyRequests {
			t.Fatalf("second repair = %d %v", status, body)
		}
	})

	t.Run("the Server container mounts only the socket directory", func(t *testing.T) {
		list, err := docker.ContainerList(ctx, client.ContainerListOptions{Filters: make(client.Filters).Add("label", "com.docker.compose.project="+h.desired.ProjectName).Add("label", "com.docker.compose.service=server")})
		if err != nil || len(list.Items) != 1 {
			t.Fatalf("server container: %v %d", err, len(list.Items))
		}
		inspect, err := docker.ContainerInspect(ctx, list.Items[0].ID, client.ContainerInspectOptions{})
		if err != nil {
			t.Fatal(err)
		}
		binds := 0
		for _, mount := range inspect.Container.Mounts {
			if mount.Type == "bind" {
				binds++
				if mount.Source != "/run/tilecast/server" || mount.Destination != "/run/tilecast-supervisor" || mount.RW {
					t.Fatalf("bind mount = %+v", mount)
				}
			}
			if strings.Contains(mount.Source, "docker.sock") || mount.Source == "/run/tilecast" {
				t.Fatalf("forbidden mount %+v", mount)
			}
		}
		if binds != 1 {
			t.Fatalf("%d bind mounts", binds)
		}
		for _, variable := range inspect.Container.Config.Env {
			if strings.Contains(variable, string(token)) {
				t.Fatal("the credential is in the container environment")
			}
		}
		for key, value := range inspect.Container.Config.Labels {
			if strings.Contains(value, string(token)) {
				t.Fatalf("label %s carries the credential", key)
			}
		}
	})

	t.Run("a restarted Supervisor serves a new socket in the same directory", func(t *testing.T) {
		stop()
		if status, _ := callNoFail(ctx, socket, string(token)); status != 0 {
			t.Fatalf("stopped socket answered %d", status)
		}
		stop = serve()
		if status, body := call(http.MethodGet, "/v1/status", string(token), nil); status != http.StatusOK {
			t.Fatalf("status after restart = %d %v", status, body)
		}
	})

	t.Run("rotation replaces the credential and recreates the Server", func(t *testing.T) {
		h.run(t, func() (state.Job, error) { return h.supervisor.RotateServerCredential(supervisor.Local("integration")) })
		if status, _ := call(http.MethodGet, "/v1/status", string(token), nil); status != http.StatusUnauthorized {
			t.Fatalf("old credential = %d", status)
		}
		token, err = h.secrets.Read(secrets.ServerCredential)
		if err != nil {
			t.Fatal(err)
		}
		if status, _ := call(http.MethodGet, "/v1/status", string(token), nil); status != http.StatusOK {
			t.Fatalf("new credential = %d", status)
		}
		waitReady(t, ctx, h)
	})

	if hold != "" {
		if err := os.WriteFile(filepath.Join(hold, "token"), token, 0o600); err != nil {
			t.Fatal(err)
		}
		admin, err := net.Listen("unix", filepath.Join(hold, "admin.sock"))
		if err != nil {
			t.Fatal(err)
		}
		go func() {
			_ = api.NewServer(h.supervisor, api.Authorizer{AllowUIDs: []int{os.Getuid()}}, logger).Serve(ctx, admin)
		}()
		t.Logf("holding the Supervisor: socket %s, token %s; create %s to stop", socket, filepath.Join(hold, "token"), filepath.Join(hold, "stop"))
		for {
			if _, err := os.Stat(filepath.Join(hold, "stop")); err == nil {
				break
			}
			select {
			case <-ctx.Done():
				t.Log("hold timed out")
				stop()
				return
			case <-time.After(2 * time.Second):
			}
		}
	}
	stop()
}

func callNoFail(ctx context.Context, socket, token string) (int, error) {
	request, _ := http.NewRequestWithContext(ctx, http.MethodGet, "http://supervisor/v1/status", nil)
	request.Header.Set("Authorization", "Bearer "+token)
	httpClient := &http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", socket)
	}}}
	response, err := httpClient.Do(request)
	if err != nil {
		return 0, err
	}
	response.Body.Close()
	return response.StatusCode, nil
}

// shortDir returns a directory whose socket paths fit in sun_path on macOS.
func shortDir(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "tcl")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	return dir
}
