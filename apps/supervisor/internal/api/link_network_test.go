package api

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

func testToken() string {
	secret := make([]byte, 32)
	_, _ = rand.Read(secret)
	account := make([]byte, 16)
	_, _ = rand.Read(account)
	raw, _ := json.Marshal(map[string]string{"a": hex.EncodeToString(account), "t": "6ff42ae2-765d-4adf-8112-31c55c1551ef", "s": base64.StdEncoding.EncodeToString(secret)})
	return base64.StdEncoding.EncodeToString(raw)
}

func localProposal(revision float64) map[string]any {
	return map[string]any{
		"revision": revision,
		"network": map[string]any{
			"recoveryPort": 8080,
			"local":        map[string]any{"enabled": true, "address": "192.168.1.10", "port": 8080},
			"remote":       map[string]any{"mode": "none"},
			"discovery":    map[string]any{"enabled": false},
		},
		"token": map[string]any{"action": "keep"},
		"actor": map[string]any{"id": "0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a7b", "name": "Pat Owner"},
	}
}

func TestLinkNetworkChangeAndConfirmation(t *testing.T) {
	h := serveLink(t, self())
	h.fixture.Engine.Running = true
	_, decoded, raw := h.call(t, linkCall{method: http.MethodGet, path: "/v1/network"})
	view := decoded["data"].(map[string]any)
	if view["studioOrigin"] != "http://127.0.0.1:8080" {
		t.Fatalf("view = %s", raw)
	}
	revision := view["revision"].(float64)

	response, decoded, _ := h.call(t, linkCall{method: http.MethodPost, path: "/v1/network/plan", body: localProposal(revision)})
	if response.StatusCode != http.StatusOK || decoded["data"].(map[string]any)["requiresConfirmation"] != true {
		t.Fatalf("plan = %d %v", response.StatusCode, decoded)
	}
	response, decoded, _ = h.call(t, linkCall{method: http.MethodPost, path: "/v1/network/changes", body: localProposal(revision)})
	if response.StatusCode != http.StatusAccepted {
		t.Fatalf("change = %d %v", response.StatusCode, decoded)
	}
	jobID := decoded["data"].(map[string]any)["id"].(string)
	var transactionID string
	deadline := time.Now().Add(5 * time.Second)
	for transactionID == "" && time.Now().Before(deadline) {
		_, decoded, _ = h.call(t, linkCall{method: http.MethodGet, path: "/v1/network"})
		if transaction, ok := decoded["data"].(map[string]any)["transaction"].(map[string]any); ok && transaction["phase"] == supervisor.PhaseAwaitingConfirmation {
			transactionID = transaction["id"].(string)
		}
		time.Sleep(10 * time.Millisecond)
	}
	actor := map[string]any{"id": "0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a7b", "name": "Pat Owner"}
	response, decoded, _ = h.call(t, linkCall{method: http.MethodPost, path: "/v1/network/transaction/confirm", body: map[string]any{"id": transactionID, "origin": "http://127.0.0.1:8080", "actor": actor}})
	if response.StatusCode != http.StatusForbidden || errorCode(decoded) != "confirmation_origin" {
		t.Fatalf("confirmation from the old address = %d %v", response.StatusCode, decoded)
	}
	response, decoded, _ = h.call(t, linkCall{method: http.MethodPost, path: "/v1/network/transaction/confirm", body: map[string]any{"id": transactionID, "origin": "HTTP://192.168.1.10:8080", "actor": actor}})
	if response.StatusCode != http.StatusOK {
		t.Fatalf("confirm = %d %v", response.StatusCode, decoded)
	}
	if job := h.fixture.WaitJob(t, jobID); job.Status != state.JobSucceeded {
		t.Fatalf("job = %+v", job.Error)
	}
}

func TestLinkNetworkRefusesInjectionAndNeverReturnsTheToken(t *testing.T) {
	h := serveLink(t, self())
	h.fixture.Engine.Running = true
	_, decoded, _ := h.call(t, linkCall{method: http.MethodGet, path: "/v1/network"})
	revision := decoded["data"].(map[string]any)["revision"].(float64)

	unknownField := localProposal(revision)
	unknownField["network"].(map[string]any)["compose"] = "services: {evil: {image: alpine}}"
	hostPath := localProposal(revision)
	hostPath["network"].(map[string]any)["remote"] = map[string]any{"mode": "managed-https", "hostname": "signage.example.org", "proxyAddresses": []string{"192.168.1.10"}, "caddyfile": "/etc/passwd"}
	image := localProposal(revision)
	image["images"] = map[string]any{"proxy": "docker.io/attacker/caddy:latest"}
	asserted := localProposal(revision)
	asserted["network"].(map[string]any)["remote"] = map[string]any{"mode": "cloudflare-tunnel", "hostname": "signage.example.org", "tunnelId": "6ff42ae2-765d-4adf-8112-31c55c1551ef", "tokenSet": true}
	publicHTTP := localProposal(revision)
	publicHTTP["network"].(map[string]any)["local"] = map[string]any{"enabled": true, "address": "0.0.0.0", "port": 80}
	for name, body := range map[string]map[string]any{"unknown field": unknownField, "host path": hostPath, "image": image, "asserted token": asserted, "every interface": publicHTTP} {
		response, decoded, _ := h.call(t, linkCall{method: http.MethodPost, path: "/v1/network/plan", body: body})
		if response.StatusCode < 400 {
			t.Errorf("%s accepted: %v", name, decoded)
		}
		time.Sleep(2100 * time.Millisecond) // plan cooldown
	}

	token := testToken()
	proposal := localProposal(revision)
	proposal["network"].(map[string]any)["remote"] = map[string]any{"mode": "cloudflare-tunnel", "hostname": "signage.example.org"}
	proposal["token"] = map[string]any{"action": "replace", "value": token}
	h.fixture.Prober.Set("https://signage.example.org", supervisor.IdentityResult{Status: 530, Server: "cloudflare"}, nil)
	response, decoded, raw := h.call(t, linkCall{method: http.MethodPost, path: "/v1/network/changes", body: proposal})
	if response.StatusCode != http.StatusAccepted || strings.Contains(string(raw), token) {
		t.Fatalf("change = %d %s", response.StatusCode, raw)
	}
	job := h.fixture.WaitJob(t, decoded["data"].(map[string]any)["id"].(string))
	if job.Error == nil || job.Error.Code != "tunnel_no_route" {
		t.Fatalf("job = %+v", job.Error)
	}
	for _, path := range []string{"/v1/network", "/v1/jobs?limit=50", "/v1/jobs/" + job.ID, "/v1/status", "/v1/diagnostics"} {
		_, _, raw := h.call(t, linkCall{method: http.MethodGet, path: path})
		if strings.Contains(string(raw), token) {
			t.Fatalf("%s returns the token", path)
		}
	}
}
