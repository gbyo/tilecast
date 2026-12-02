package admincli

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/api"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor/supervisortest"
)

func serve(t *testing.T) (*supervisortest.Fixture, string) {
	t.Helper()
	fixture := supervisortest.New(t)
	listener, socket := listenTestSocket(t)
	ctx, cancel := context.WithCancel(context.Background())
	server := api.NewServer(fixture.Supervisor, api.Authorizer{AllowUIDs: []int{os.Getuid()}}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	done := make(chan struct{})
	go func() { _ = server.Serve(ctx, listener); close(done) }()
	t.Cleanup(func() { cancel(); <-done })
	return fixture, socket
}

func listenTestSocket(t *testing.T) (net.Listener, string) {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "tca")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	socket := filepath.Join(dir, "s.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	return listener, socket
}

func run(args ...string) (int, string, string) {
	var stdout, stderr bytes.Buffer
	code := Main(args, strings.NewReader(""), &stdout, &stderr)
	return code, stdout.String(), stderr.String()
}

func TestUnreachableSupervisor(t *testing.T) {
	code, _, stderr := run("status", "--socket", "/tmp/tilecast-missing-socket.sock")
	if code != ExitUnreachable || !strings.Contains(stderr, "systemctl status tilecast-supervisor") {
		t.Fatalf("code = %d, stderr = %q", code, stderr)
	}
}

func TestCommandReusesClient(t *testing.T) {
	opts := &options{socket: "/tmp/tilecast-supervisor.sock"}
	client := opts.client()
	t.Cleanup(client.CloseIdleConnections)
	if opts.client() != client {
		t.Fatal("each request created a new client")
	}
}

func TestStatusJSONAndUnhealthyExit(t *testing.T) {
	_, socket := serve(t)
	code, stdout, _ := run("status", "--json", "--socket", socket)
	if code != ExitUnhealthy {
		t.Fatalf("code = %d before services run", code)
	}
	var status supervisor.Status
	if err := json.Unmarshal([]byte(stdout), &status); err != nil {
		t.Fatalf("stdout is not JSON: %v\n%s", err, stdout)
	}
	if status.Deployment == nil || len(status.Issues) == 0 {
		t.Fatalf("status = %+v", status)
	}
}

func TestRepairWaitsAndSucceeds(t *testing.T) {
	_, socket := serve(t)
	code, stdout, stderr := run("repair", "--yes", "--socket", socket)
	if code != ExitOK {
		t.Fatalf("code = %d, stderr = %q", code, stderr)
	}
	if !strings.Contains(stdout, "succeeded") || !strings.Contains(stderr, "started") {
		t.Fatalf("stdout = %q, stderr = %q", stdout, stderr)
	}
	_, stdout, _ = run("status", "--json", "--socket", socket)
	var status supervisor.Status
	if err := json.Unmarshal([]byte(stdout), &status); err != nil {
		t.Fatal(err)
	}
	if len(status.Services) != 2 {
		t.Fatalf("services after repair = %+v", status.Services)
	}
	for _, issue := range status.Issues {
		if strings.HasPrefix(issue.Key, "service-missing-") || issue.Key == "server-not-ready" {
			t.Fatalf("outage issue after repair: %+v", issue)
		}
	}
}

func TestRepairReusesConnectionWhilePolling(t *testing.T) {
	listener, socket := listenTestSocket(t)
	var connections, polls atomic.Int32
	closed := make(chan struct{}, 1)
	server := &http.Server{
		ConnState: func(_ net.Conn, connectionState http.ConnState) {
			if connectionState == http.StateNew {
				connections.Add(1)
			}
			if connectionState == http.StateClosed {
				select {
				case closed <- struct{}{}:
				default:
				}
			}
		},
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			job := state.Job{ID: "repair", Kind: supervisor.JobReconcile, Status: state.JobQueued}
			switch {
			case r.Method == http.MethodPost && r.URL.Path == "/v1/reconcile":
				w.WriteHeader(http.StatusAccepted)
			case r.Method == http.MethodGet && r.URL.Path == "/v1/jobs/repair":
				job.Status = state.JobRunning
				if polls.Add(1) == 3 {
					job.Status = state.JobSucceeded
				}
			default:
				t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
				w.WriteHeader(http.StatusNotFound)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]state.Job{"data": job})
		}),
	}
	go func() { _ = server.Serve(listener) }()
	t.Cleanup(func() { _ = server.Close() })
	if code, _, stderr := run("repair", "--yes", "--socket", socket); code != ExitOK {
		t.Fatalf("repair code = %d, stderr = %q", code, stderr)
	}
	if polls.Load() != 3 || connections.Load() != 1 {
		t.Fatalf("polls = %d, connections = %d; want 3 polls on 1 connection", polls.Load(), connections.Load())
	}
	select {
	case <-closed:
	case <-time.After(time.Second):
		t.Fatal("the CLI did not close its idle connection")
	}
}

func TestDiagnosticsRemainAvailableWithoutDocker(t *testing.T) {
	fixture, socket := serve(t)
	fixture.Engine.InfoError = io.ErrUnexpectedEOF
	for _, command := range []string{"status", "doctor"} {
		code, stdout, stderr := run(command, "--json", "--socket", socket)
		if code != ExitUnhealthy || !strings.Contains(stdout, `"docker-unavailable"`) {
			t.Fatalf("%s: code = %d, stdout = %q, stderr = %q", command, code, stdout, stderr)
		}
	}
}

func TestDisruptiveCommandsNeedConfirmationWithoutTerminal(t *testing.T) {
	fixture, socket := serve(t)
	for _, action := range []string{"stop", "restart", "repair"} {
		code, _, stderr := run(action, "--socket", socket)
		if code != ExitUsage || !strings.Contains(stderr, "--yes") {
			t.Fatalf("%s: code = %d, stderr = %q", action, code, stderr)
		}
	}
	if len(fixture.Engine.CallList()) != 0 {
		t.Fatal("stop ran without confirmation")
	}
	code, _, stderr := run("stop", "server", "--yes", "--socket", socket)
	if code != ExitOK {
		t.Fatalf("code = %d, stderr = %q", code, stderr)
	}
	if calls := fixture.Engine.CallList(); len(calls) != 1 || calls[0] != "stop server" {
		t.Fatalf("calls = %v", calls)
	}
}

func TestUsageErrors(t *testing.T) {
	if code, _, _ := run("frobnicate"); code != ExitUsage {
		t.Fatalf("unknown command code = %d", code)
	}
	if code, _, _ := run("status", "--bogus"); code != ExitUsage {
		t.Fatalf("unknown flag code = %d", code)
	}
}

func TestLogsAndJobs(t *testing.T) {
	_, socket := serve(t)
	code, stdout, _ := run("logs", "postgres", "--socket", socket)
	if code != ExitOK || stdout != "postgres log line\n" {
		t.Fatalf("logs: code %d, %q", code, stdout)
	}
	if code, _, _ := run("repair", "--yes", "--quiet", "--socket", socket); code != ExitOK {
		t.Fatal("repair failed")
	}
	code, stdout, _ = run("jobs", "--json", "--socket", socket)
	var list []map[string]any
	if code != ExitOK || json.Unmarshal([]byte(stdout), &list) != nil || len(list) != 1 || list[0]["kind"] != "reconcile" {
		t.Fatalf("jobs: code %d, %s", code, stdout)
	}
}

func TestSetupCodeCommand(t *testing.T) {
	fixture, socket := serve(t)
	code, _, stderr := run("setup-code", "--socket", socket)
	if code != ExitUsage || !strings.Contains(stderr, "--yes") {
		t.Fatalf("without confirmation: code = %d, stderr = %q", code, stderr)
	}
	code, stdout, stderr := run("setup-code", "--yes", "--socket", socket)
	if code != ExitOK || !strings.Contains(stdout, "Setup code: ") || !strings.Contains(stdout, "Expires:") {
		t.Fatalf("code = %d, stdout = %q, stderr = %q", code, stdout, stderr)
	}
	printed := strings.TrimSpace(strings.SplitN(strings.SplitN(stdout, "Setup code: ", 2)[1], "\n", 2)[0])
	if len(printed) != 14 || printed == fixture.SetupCode {
		t.Fatalf("printed code %q", printed)
	}
	code, stdout, _ = run("setup-code", "--yes", "--json", "--socket", socket)
	var issued supervisor.IssuedSetupCode
	if code != ExitOK || json.Unmarshal([]byte(stdout), &issued) != nil || issued.Code == "" || issued.Code == printed {
		t.Fatalf("json: code = %d, stdout = %q", code, stdout)
	}
	fixture.Supervisor.SetSetupStateProbe(func(context.Context, string) (bool, error) { return false, nil })
	code, _, stderr = run("setup-code", "--yes", "--socket", socket)
	if code != ExitFailure || !strings.Contains(stderr, "already complete") {
		t.Fatalf("after setup: code = %d, stderr = %q", code, stderr)
	}
}

func TestSetupCodeReportsActivationAfterJobFailure(t *testing.T) {
	for _, test := range []struct {
		checkpoint string
		message    string
	}{
		{"setup-code-stored", "Activation of the new setup code is unconfirmed."},
		{supervisor.CheckpointPulledUp, "Tilecast Server started with the new setup code."},
	} {
		t.Run(test.checkpoint, func(t *testing.T) {
			listener, socket := listenTestSocket(t)
			issued := supervisor.IssuedSetupCode{
				Code:      "TEST-CODE-0000",
				ExpiresAt: time.Now().Add(time.Hour),
				Job:       state.Job{ID: "rotate", Kind: supervisor.JobSetupCode, Status: state.JobQueued},
			}
			job := issued.Job
			job.Status = state.JobFailed
			job.Checkpoints = []state.Checkpoint{{Name: test.checkpoint}}
			job.Error = &state.JobError{Message: "The operation failed"}
			mux := http.NewServeMux()
			mux.HandleFunc("POST /v1/setup-code", func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(http.StatusAccepted)
				_ = json.NewEncoder(w).Encode(map[string]any{"data": issued})
			})
			mux.HandleFunc("GET /v1/jobs/rotate", func(w http.ResponseWriter, _ *http.Request) {
				_ = json.NewEncoder(w).Encode(map[string]any{"data": job})
			})
			server := &http.Server{Handler: mux}
			go func() { _ = server.Serve(listener) }()
			t.Cleanup(func() { _ = server.Close() })

			code, stdout, stderr := run("setup-code", "--yes", "--json", "--socket", socket)
			var result supervisor.IssuedSetupCode
			if code != ExitJobFailed || json.Unmarshal([]byte(stdout), &result) != nil ||
				result.Code != issued.Code || result.Job.Status != state.JobFailed ||
				!strings.Contains(stderr, test.message) || strings.Contains(stderr, issued.Code) {
				t.Fatalf("exit = %d, stdout = %q, stderr = %q", code, stdout, stderr)
			}
		})
	}
}

func TestConfirmationCanBeCancelledWhileInputIsBlocked(t *testing.T) {
	reader, writer := io.Pipe()
	defer reader.Close()
	defer writer.Close()
	opts := &options{stdin: reader, isTTY: func() bool { return true }}
	cmd := newRoot(opts)
	cmd.SetErr(io.Discard)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cmd.SetContext(ctx)
	done := make(chan error, 1)
	go func() { done <- opts.confirm(cmd, "Confirm") }()
	cancel()
	select {
	case err := <-done:
		if err != context.Canceled {
			t.Fatalf("confirmation = %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("confirmation blocked after cancellation")
	}
}
