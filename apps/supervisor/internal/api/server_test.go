package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor/supervisortest"
)

// shortSocket returns a socket path short enough for sun_path on macOS.
func shortSocket(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "tcs")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	return filepath.Join(dir, "s.sock")
}

func serve(t *testing.T, authorizer Authorizer) (*supervisortest.Fixture, *Client, string) {
	t.Helper()
	fixture := supervisortest.New(t)
	socket := shortSocket(t)
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	server := NewServer(fixture.Supervisor, authorizer, slog.New(slog.NewTextHandler(io.Discard, nil)))
	done := make(chan struct{})
	go func() { _ = server.Serve(ctx, listener); close(done) }()
	t.Cleanup(func() { cancel(); <-done })
	return fixture, NewClient(socket), socket
}

func allowSelf() Authorizer { return Authorizer{AllowUIDs: []int{os.Getuid()}} }

func raw(t *testing.T, socket, method, path, contentType string, body []byte) (*http.Response, map[string]any) {
	t.Helper()
	client := NewClient(socket)
	request, err := http.NewRequest(method, "http://supervisor"+path, bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if contentType != "" {
		request.Header.Set("Content-Type", contentType)
	}
	response, err := client.http.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var decoded map[string]any
	_ = json.NewDecoder(response.Body).Decode(&decoded)
	return response, decoded
}

func TestUnauthorizedPeerIsRefused(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root is always allowed")
	}
	_, client, _ := serve(t, Authorizer{})
	_, err := client.Status(context.Background())
	var apiErr *APIError
	if !errors.As(err, &apiErr) || apiErr.Status != http.StatusForbidden || apiErr.Code != "forbidden" {
		t.Fatalf("Status = %v", err)
	}
	if _, err := client.ServiceAction(context.Background(), "stop", nil); !errors.As(err, &apiErr) || apiErr.Status != http.StatusForbidden {
		t.Fatalf("ServiceAction = %v", err)
	}
}

func TestGroupMembershipAuthorizes(t *testing.T) {
	authorizer := Authorizer{
		Group:        "tilecast-admin",
		lookupGroup:  func(string) (int, error) { return 4242, nil },
		lookupGroups: func(uid int) ([]int, error) { return []int{20, 4242}, nil },
	}
	if ok, err := authorizer.Allows(Peer{UID: 1000, GID: 1000}); err != nil || !ok {
		t.Fatalf("member refused: %v %v", ok, err)
	}
	peer := Peer{UID: 1000, GID: 4242}
	if ok, err := authorizer.Allows(peer); err != nil || !ok {
		t.Fatalf("primary group member refused: %v %v", ok, err)
	}
	authorizer.lookupGroups = func(int) ([]int, error) { return []int{20}, nil }
	if ok, _ := authorizer.Allows(Peer{UID: 1000, GID: 1000}); ok {
		t.Fatal("non-member allowed")
	}
	if ok, _ := authorizer.Allows(Peer{UID: 1000, GID: 4242}); ok {
		t.Fatal("matching GID without live membership allowed")
	}
	// The same connection still carries its original effective GID.
	if ok, err := authorizer.Allows(peer); err != nil || ok {
		t.Fatalf("revoked primary group member allowed: %v %v", ok, err)
	}
	authorizer.lookupGroups = func(int) ([]int, error) { return nil, errors.New("lookup failed") }
	if ok, err := authorizer.Allows(peer); err == nil || ok {
		t.Fatalf("failed account lookup authorized stale GID: %v %v", ok, err)
	}
	if ok, _ := authorizer.Allows(Peer{UID: 0}); !ok {
		t.Fatal("root refused")
	}
}

func TestStatusAndServiceActionEndToEnd(t *testing.T) {
	fixture, client, socket := serve(t, allowSelf())
	status, err := client.Status(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if status.Supervisor.Protocol != 1 || status.Deployment == nil {
		t.Fatalf("status = %+v", status)
	}
	response, _ := raw(t, socket, http.MethodGet, "/v1/status", "", nil)
	if response.Header.Get(ProtocolHeader) != "1" || response.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("headers = %v", response.Header)
	}

	job, err := client.ServiceAction(context.Background(), "restart", []string{"server"})
	if err != nil {
		t.Fatal(err)
	}
	finished := fixture.WaitJob(t, job.ID)
	if finished.Requester == "" || !strings.HasPrefix(finished.Requester, "local uid ") {
		t.Fatalf("requester = %q", finished.Requester)
	}
	fetched, err := client.Job(context.Background(), job.ID)
	if err != nil || fetched.ID != job.ID {
		t.Fatalf("Job = %+v, %v", fetched, err)
	}

	var logs bytes.Buffer
	if err := client.Logs(context.Background(), "server", 10, false, false, &logs); err != nil || logs.String() != "server log line\n" {
		t.Fatalf("Logs = %q, %v", logs.String(), err)
	}
	if err := client.Logs(context.Background(), "docker", 10, false, false, &logs); err == nil {
		t.Fatal("logs for an unmanaged service succeeded")
	}
}

func TestRequestsAreStrictlyDecoded(t *testing.T) {
	_, _, socket := serve(t, allowSelf())
	cases := []struct {
		name, path, contentType, body string
		status                        int
	}{
		{"unknown field", "/v1/services/restart", "application/json", `{"services":["server"],"command":"rm -rf /"}`, http.StatusBadRequest},
		{"two objects", "/v1/reconcile", "application/json", `{} {}`, http.StatusBadRequest},
		{"null reconcile", "/v1/reconcile", "application/json", `null`, http.StatusBadRequest},
		{"null service action", "/v1/services/stop", "application/json", `null`, http.StatusBadRequest},
		{"wrong media type", "/v1/reconcile", "text/plain", `{}`, http.StatusUnsupportedMediaType},
		{"oversized body", "/v1/services/restart", "application/json", `{"services":["` + strings.Repeat("a", maxBodyBytes) + `"]}`, http.StatusBadRequest},
		{"unknown action", "/v1/services/exec", "application/json", `{}`, http.StatusNotFound},
		{"unmanaged service", "/v1/services/stop", "application/json", `{"services":["portainer"]}`, http.StatusBadRequest},
		{"unknown route", "/v1/compose", "application/json", `{}`, http.StatusNotFound},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			response, body := raw(t, socket, http.MethodPost, tc.path, tc.contentType, []byte(tc.body))
			if response.StatusCode != tc.status {
				t.Fatalf("status = %d, want %d (%v)", response.StatusCode, tc.status, body)
			}
			if _, ok := body["error"]; !ok {
				t.Fatalf("body has no error envelope: %v", body)
			}
		})
	}
	response, _ := raw(t, socket, http.MethodGet, "/v1/jobs?limit=100000", "", nil)
	if response.StatusCode != http.StatusBadRequest {
		t.Fatalf("job limit status = %d", response.StatusCode)
	}
	response, _ = raw(t, socket, http.MethodGet, "/v1/logs?service=server&tail=-1", "", nil)
	if response.StatusCode != http.StatusBadRequest {
		t.Fatalf("log tail status = %d", response.StatusCode)
	}
}

func TestBusyAnswersConflict(t *testing.T) {
	fixture, client, _ := serve(t, allowSelf())
	fixture.Engine.Block = make(chan struct{})
	job, err := client.Reconcile(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	_, err = client.ServiceAction(context.Background(), "restart", nil)
	var apiErr *APIError
	if !errors.As(err, &apiErr) || apiErr.Status != http.StatusConflict || apiErr.Code != "operation_in_progress" {
		t.Fatalf("second action = %v", err)
	}
	close(fixture.Engine.Block)
	fixture.WaitJob(t, job.ID)
}
