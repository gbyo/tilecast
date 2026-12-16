// Package managedtest serves a fake Tilecast Supervisor Server socket for
// tests of the Server side. It checks the credential and the protocol
// header like the real Supervisor and records each request.
package managedtest

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// Token is the Server credential the fake accepts.
const Token = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

// Request is one recorded request.
type Request struct {
	Method string
	Path   string
	Body   map[string]any
	// Recovery is the first-run recovery session header.
	Recovery string
}

// Supervisor is a fake Server socket.
type Supervisor struct {
	Socket string

	mu        sync.Mutex
	requests  []Request
	protocol  int
	responses map[string]response
	server    *http.Server
	listener  net.Listener
}

type response struct {
	status int
	body   string
}

// New serves a fake Supervisor on a short socket path.
func New(t testing.TB) *Supervisor {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "tcm")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	fake := &Supervisor{Socket: filepath.Join(dir, "s.sock"), protocol: 1, responses: map[string]response{}}
	fake.SetDefaults()
	fake.Start(t)
	return fake
}

// Start listens on the socket again, for example after Stop.
func (f *Supervisor) Start(t testing.TB) {
	t.Helper()
	listener, err := net.Listen("unix", f.Socket)
	if err != nil {
		t.Fatal(err)
	}
	f.listener = listener
	server := &http.Server{Handler: http.HandlerFunc(f.serve), ReadHeaderTimeout: time.Second}
	f.server = server
	go func() { _ = server.Serve(listener) }()
	t.Cleanup(f.Stop)
}

// Stop closes the socket, like a stopped Supervisor.
func (f *Supervisor) Stop() {
	if f.server != nil {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		_ = f.server.Shutdown(ctx)
		f.server = nil
		_ = os.Remove(f.Socket)
	}
}

// SetProtocol makes the fake speak another protocol.
func (f *Supervisor) SetProtocol(protocol int) {
	f.mu.Lock()
	f.protocol = protocol
	f.mu.Unlock()
}

// Respond sets the answer for "METHOD /path".
func (f *Supervisor) Respond(route string, status int, data any) {
	encoded, _ := json.Marshal(map[string]any{"data": data})
	f.mu.Lock()
	f.responses[route] = response{status: status, body: string(encoded)}
	f.mu.Unlock()
}

// RespondError sets an error answer for "METHOD /path".
func (f *Supervisor) RespondError(route string, status int, code, message string) {
	encoded, _ := json.Marshal(map[string]any{"error": map[string]string{"code": code, "message": message}})
	f.mu.Lock()
	f.responses[route] = response{status: status, body: string(encoded)}
	f.mu.Unlock()
}

// Requests returns the recorded requests.
func (f *Supervisor) Requests() []Request {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]Request(nil), f.requests...)
}

// Job is a running job fixture.
func Job(id, kind, status string) map[string]any {
	job := map[string]any{"id": id, "kind": kind, "status": status, "requester": "studio", "progress": 10, "phase": "apply", "createdAt": "2026-12-01T12:00:00Z"}
	return job
}

// Identifiers of the Cloudflare defaults.
const (
	CloudflareZone          = "a1b2c3d4e5f60718293a4b5c6d7e8f90"
	CloudflareAuthorization = "0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a8f"
)

// SetDefaults installs a healthy installation.
func (f *Supervisor) SetDefaults() {
	f.Respond("GET /v1/status", http.StatusOK, map[string]any{
		"supervisor":   map[string]any{"version": "0.28.0", "protocol": 1},
		"installation": map[string]any{"id": "7d1f3c1e-5b7a-4c35-9a2b-1f0e2d3c4b5a", "createdAt": "2026-12-01T10:00:00Z"},
		"deployment": map[string]any{
			"generations": map[string]any{"desired": 3, "applied": 3, "knownGood": 3},
			"channel":     "stable", "serverVersion": "0.28.0", "publicUrl": "http://192.168.1.20:8080",
			"bindings": []map[string]any{{"address": "127.0.0.1", "port": 8080}, {"address": "192.168.1.20", "port": 8080}},
		},
		"engine":   map[string]any{"version": "29.5.2", "apiVersion": "1.54", "supported": true, "cpus": 4, "memoryBytes": 8 << 30},
		"services": []map[string]any{{"service": "postgres", "state": "running", "health": "healthy", "restarts": 0}, {"service": "server", "state": "running", "health": "healthy", "restarts": 0}},
		"issues":   []any{},
		"storage":  []map[string]any{{"id": "disk-docker", "freeBytes": 40 << 30, "totalBytes": 100 << 30}},
		"release":  map[string]any{"verified": true, "commit": strings.Repeat("ab", 20), "serverSigner": "https://github.com/gbyo/tilecast/.github/workflows/server-release.yml@refs/heads/main", "verifiedAt": "2026-12-01T10:00:00Z"},
	})
	f.Respond("GET /v1/diagnostics", http.StatusOK, map[string]any{"checks": []map[string]any{{"id": "docker", "status": "pass"}}, "issues": []any{}})
	f.Respond("GET /v1/jobs", http.StatusOK, []any{Job("0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a7b", "reconcile", "succeeded")})
	f.Respond("GET /v1/resources", http.StatusOK, []map[string]any{{"service": "server", "cpuPercent": 2.5, "memoryBytes": 120 << 20, "memoryLimitBytes": 8 << 30}})
	f.Respond("POST /v1/repair", http.StatusAccepted, Job("0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a7c", "reconcile", "queued"))
	f.Respond("POST /v1/restart", http.StatusAccepted, Job("0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a7d", "restart", "queued"))
	f.Respond("GET /v1/settings/email", http.StatusOK, map[string]any{"revision": 3, "email": nil})
	f.Respond("PUT /v1/settings/email", http.StatusAccepted, Job("0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a7e", "email-settings", "queued"))
	local := map[string]any{"enabled": true, "address": "192.168.1.20", "port": 8080}
	f.Respond("GET /v1/network", http.StatusOK, map[string]any{
		"revision": 3, "schemaVersion": 2, "legacy": false, "tlsMode": "none",
		"network":       map[string]any{"recoveryPort": 8080, "local": local, "remote": map[string]any{"mode": "none"}, "discovery": map[string]any{"enabled": true}},
		"studioOrigin":  "http://192.168.1.20:8080",
		"playerOrigins": []map[string]any{{"kind": "local", "url": "http://192.168.1.20:8080"}},
		"recoveryUrl":   "http://127.0.0.1:8080",
		"available":     map[string]any{"managedHttps": true, "cloudflareTunnel": true},
		"discovery":     map[string]any{"state": "advertising", "name": "Tilecast - Test", "interface": "eth0", "since": "2026-12-01T10:00:00Z"},
	})
	f.Respond("GET /v1/network/interfaces", http.StatusOK, map[string]any{
		"interfaces": []map[string]any{{"name": "eth0", "kind": "ethernet", "up": true, "defaultRoute": true, "excluded": false, "requiresExplicit": false,
			"addresses": []map[string]any{{"address": "192.168.1.20", "prefix": 24, "family": "ipv4", "scope": "private", "dynamic": true, "dynamicKnown": true, "usable": true}}}},
		"recommendation": map[string]any{"interface": "eth0", "address": "192.168.1.20", "dynamic": true},
	})
	f.Respond("POST /v1/network/plan", http.StatusOK, map[string]any{
		"revision": 3, "network": map[string]any{"recoveryPort": 8080, "local": local, "remote": map[string]any{"mode": "cloudflare-tunnel", "hostname": "signage.example.org"}, "discovery": map[string]any{"enabled": true}},
		"studioOrigin": "https://signage.example.org", "previousOrigin": "http://192.168.1.20:8080",
		"playerOrigins":        []map[string]any{{"kind": "local", "url": "http://192.168.1.20:8080"}, {"kind": "remote", "url": "https://signage.example.org"}},
		"requiresConfirmation": true, "ready": true,
		"checks": []map[string]any{{"id": "dns", "status": "pass", "code": "dns_resolved", "value": "198.51.100.7"}},
	})
	f.Respond("POST /v1/network/changes", http.StatusAccepted, Job("0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a7f", "network-change", "queued"))
	f.Respond("POST /v1/network/transaction/confirm", http.StatusOK, map[string]any{"id": "tx"})
	f.Respond("POST /v1/network/transaction/cancel", http.StatusOK, map[string]any{"id": "tx"})
	zone := map[string]any{"id": CloudflareZone, "name": "example.org", "accountId": strings.Repeat("0a", 16), "accountName": "Example", "usable": true}
	authorization := map[string]any{"id": CloudflareAuthorization, "kind": "user", "source": "studio", "createdAt": "2026-12-01T12:00:00Z", "expiresAt": "2026-12-01T12:30:00Z", "zones": []any{zone}, "truncated": false}
	f.Respond("POST /v1/network/cloudflare/authorization", http.StatusOK, authorization)
	f.Respond("GET /v1/network/cloudflare/authorization", http.StatusOK, authorization)
	f.Respond("DELETE /v1/network/cloudflare/authorization", http.StatusOK, map[string]any{"forgotten": true})
	f.Respond("POST /v1/network/cloudflare/hostname", http.StatusOK, map[string]any{"hostname": "signage.example.org", "available": true})
	f.Respond("POST /v1/network/cloudflare/plan", http.StatusOK, map[string]any{
		"hostname": "signage.example.org", "zone": zone, "ready": true, "checks": []any{},
		"network": map[string]any{
			"revision": 3, "network": map[string]any{"recoveryPort": 8080, "local": local, "remote": map[string]any{"mode": "cloudflare-tunnel", "hostname": "signage.example.org"}, "discovery": map[string]any{"enabled": true}},
			"studioOrigin": "https://signage.example.org", "previousOrigin": "http://192.168.1.20:8080", "requiresConfirmation": true, "ready": true,
			"playerOrigins": []map[string]any{{"kind": "local", "url": "http://192.168.1.20:8080"}, {"kind": "remote", "url": "https://signage.example.org"}},
			"checks":        []any{},
		},
		"resources": []map[string]any{
			{"kind": "tunnel", "name": "tilecast-signage-example-org", "state": "planned"},
			{"kind": "tunnel-route", "name": "signage.example.org", "target": "http://server:8080", "state": "planned"},
			{"kind": "dns-record", "name": "signage.example.org", "target": "CNAME", "state": "planned"},
		},
	})
	f.Respond("POST /v1/network/cloudflare/provision", http.StatusAccepted, Job("0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a90", "cloudflare-provision", "queued"))
	f.Respond("POST /v1/network/cloudflare/cancel", http.StatusOK, map[string]any{"id": "op"})
	f.Respond("POST /v1/network/cloudflare/cleanup", http.StatusAccepted, Job("0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a91", "cloudflare-cleanup", "queued"))
	f.Respond("POST /v1/network/cloudflare/dismiss", http.StatusOK, map[string]any{"id": "op"})
	available := map[string]any{
		"version": "0.29.0", "channel": "stable", "releaseCommit": strings.Repeat("cd", 20), "serverCommit": strings.Repeat("cd", 20), "inheritedServer": false,
		"notes":      map[string]any{"summary": "Faster media processing.", "url": "https://github.com/gbyo/tilecast/releases/tag/v0.29.0"},
		"assessment": map[string]any{"version": "0.29.0", "channel": "stable", "newer": true, "installable": true, "requiresSupervisor": false, "blockers": []any{}, "warnings": []any{}, "changes": []string{"server"}},
		"supervisor": map[string]any{"version": "0.29.0", "platform": "linux/amd64", "sizeBytes": 9 << 20, "newer": true},
	}
	f.Respond("GET /v1/updates", http.StatusOK, map[string]any{
		"installed":  map[string]any{"version": "0.28.0", "channel": "stable", "verified": true, "generation": 3},
		"policy":     map[string]any{"channel": "stable", "automaticChecks": true},
		"check":      map[string]any{"checkedAt": "2026-12-01T11:00:00Z", "succeeded": true, "lastSuccessAt": "2026-12-01T11:00:00Z", "channel": "stable", "available": available},
		"history":    []any{},
		"supervisor": map[string]any{"version": "0.28.0", "protocol": 1, "pending": false, "development": false},
		"configured": true,
	})
	f.Respond("POST /v1/updates/check", http.StatusOK, map[string]any{"checkedAt": "2026-12-01T12:00:00Z", "succeeded": true, "channel": "stable", "available": available})
	f.Respond("POST /v1/updates/plan", http.StatusOK, map[string]any{
		"installed": map[string]any{"version": "0.28.0", "channel": "stable", "verified": true, "generation": 3}, "target": available,
		"installable": true, "checks": []map[string]any{{"id": "release", "status": "pass"}}, "recoveryEstimateBytes": 2 << 30, "restarts": []string{"server"},
	})
	f.Respond("POST /v1/updates/install", http.StatusAccepted, Job("0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a80", "server-update", "queued"))
	f.Respond("PUT /v1/updates/policy", http.StatusOK, map[string]any{"channel": "beta", "automaticChecks": true})
	f.Respond("POST /v1/updates/recover", http.StatusAccepted, Job("0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a81", "update-recover", "queued"))
	f.Respond("POST /v1/supervisor-update", http.StatusAccepted, Job("0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a82", "supervisor-update", "queued"))
	f.Respond("GET /v1/backups/recovery-points", http.StatusOK, []any{})
	f.Respond("GET /v1/backups/offsite", http.StatusOK, map[string]any{"configured": false, "retention": map[string]any{"keepDaily": 7, "keepWeekly": 4, "keepMonthly": 12}, "approvedRoots": []string{"/mnt/backup"}, "resticAvailable": true, "resticVersion": "0.18.0", "status": map[string]any{}})
	f.Respond("PUT /v1/backups/offsite", http.StatusAccepted, Job("0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a83", "backup-destination", "queued"))
	f.Respond("POST /v1/backups/offsite/host-key", http.StatusOK, map[string]any{"authorizedKey": "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl", "fingerprint": "SHA256:test", "type": "ssh-ed25519"})
	f.Respond("POST /v1/backups/offsite/copy", http.StatusAccepted, Job("0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a84", "backup-replicate", "queued"))
	f.Respond("POST /v1/backups/offsite/check", http.StatusAccepted, Job("0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a85", "backup-check", "queued"))
	f.Respond("GET /v1/backups/offsite/snapshots", http.StatusOK, []any{})
	f.Respond("POST /v1/backups/offsite/prune", http.StatusAccepted, Job("0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a86", "backup-retention", "queued"))
}

func (f *Supervisor) serve(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	if r.Header.Get("Authorization") != "Bearer "+Token {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = io.WriteString(w, `{"error":{"code":"invalid_credential","message":"The Server credential is missing or not valid."}}`)
		return
	}
	var body map[string]any
	if r.Body != nil {
		_ = json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&body)
	}
	f.mu.Lock()
	f.requests = append(f.requests, Request{Method: r.Method, Path: r.URL.Path, Body: body, Recovery: r.Header.Get("X-Tilecast-Recovery")})
	protocol := f.protocol
	f.mu.Unlock()
	if r.URL.Path == "/v1/handshake" {
		protocols, _ := body["protocols"].([]any)
		for _, value := range protocols {
			if value == float64(protocol) {
				fmt.Fprintf(w, `{"data":{"protocol":%d,"supervisorVersion":"0.28.0","installationId":"7d1f3c1e-5b7a-4c35-9a2b-1f0e2d3c4b5a","operations":["status","diagnostics","jobs","resources","logs","repair","restart","email-settings","network","network-interfaces","network-plan","network-change","network-confirm","network-cancel","network-cloudflare","updates","update-check","update-plan","update-install","update-policy","update-recover","supervisor-update","backup-offsite","backup-offsite-configure","backup-offsite-host-key","backup-offsite-copy","backup-offsite-check","backup-offsite-snapshots","backup-offsite-stage","backup-offsite-prune","backup-recovery-points","recovery-session","recovery-archives","recovery-installations","recovery-restore"],"managedSettings":["TILECAST_PUBLIC_URL","TILECAST_SMTP_HOST"],"editableSettings":["TILECAST_SMTP_HOST","TILECAST_SMTP_PORT","TILECAST_SMTP_USERNAME","TILECAST_SMTP_TLS","TILECAST_SMTP_ALLOW_INSECURE","TILECAST_SMTP_ALLOW_PLAINTEXT_AUTH","TILECAST_SMTP_PASSWORD"]}}`, protocol)
				return
			}
		}
		w.WriteHeader(http.StatusBadRequest)
		_, _ = io.WriteString(w, `{"error":{"code":"protocol_unsupported","message":"This Supervisor speaks another protocol."}}`)
		return
	}
	if r.Header.Get("Tilecast-Supervisor-Protocol") != fmt.Sprint(protocol) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = io.WriteString(w, `{"error":{"code":"protocol_mismatch","message":"Negotiate the protocol first."}}`)
		return
	}
	if r.URL.Path == "/v1/logs" {
		w.Header().Set("Content-Type", "text/plain")
		_, _ = io.WriteString(w, "2026-12-01T12:00:00Z server started\n2026-12-01T12:00:01Z ready\n")
		return
	}
	route := r.Method + " " + r.URL.Path
	if strings.HasPrefix(r.URL.Path, "/v1/jobs/") {
		route = r.Method + " /v1/jobs/{id}"
		f.mu.Lock()
		_, ok := f.responses[route]
		f.mu.Unlock()
		if !ok {
			id := strings.TrimPrefix(r.URL.Path, "/v1/jobs/")
			encoded, _ := json.Marshal(map[string]any{"data": Job(id, "reconcile", "running")})
			_, _ = w.Write(encoded)
			return
		}
	}
	f.mu.Lock()
	answer, ok := f.responses[route]
	f.mu.Unlock()
	if !ok {
		w.WriteHeader(http.StatusNotFound)
		_, _ = io.WriteString(w, `{"error":{"code":"not_found","message":"not found"}}`)
		return
	}
	w.WriteHeader(answer.status)
	_, _ = io.WriteString(w, answer.body)
}
