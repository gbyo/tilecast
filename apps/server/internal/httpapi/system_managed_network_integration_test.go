package httpapi

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/managed/managedtest"
)

const testConnectorToken = "eyJhIjoiMDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWYiLCJ0IjoiNmZmNDJhZTItNzY1ZC00YWRmLTgxMTItMzFjNTVjMTU1MWVmIiwicyI6IkFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUEifQ=="

func tunnelProposal(confirm bool) map[string]any {
	return map[string]any{
		"revision": 3,
		"network": map[string]any{
			"recoveryPort": 8080,
			"local":        map[string]any{"enabled": true, "address": "192.168.1.20", "port": 8080},
			"remote":       map[string]any{"mode": "cloudflare-tunnel", "hostname": "signage.example.org"},
			"discovery":    map[string]any{"enabled": true},
		},
		"tokenAction": "replace", "token": testConnectorToken, "confirm": confirm,
	}
}

func TestManagedNetworkRoutes(t *testing.T) {
	managedEnvironment(t, func(env *rbacEnvironment, fake *managedtest.Supervisor) {
		env.must("create administrator", env.owner.post("/api/v1/users", map[string]any{"name": "Admin", "username": "administrator", "password": env.password, "role": "administrator"}), http.StatusCreated)
		administrator := env.login("administrator")

		view := env.must("network", administrator.get("/api/v1/system/managed/network"), http.StatusOK).data()
		if view["studioOrigin"] != "http://192.168.1.20:8080" {
			t.Fatalf("view = %v", view)
		}
		for _, probe := range []struct {
			method, path string
			body         any
		}{
			{http.MethodGet, "/api/v1/system/managed/network/interfaces", nil},
			{http.MethodPost, "/api/v1/system/managed/network/plan", tunnelProposal(false)},
			{http.MethodPost, "/api/v1/system/managed/network/changes", tunnelProposal(true)},
			{http.MethodPost, "/api/v1/system/managed/network/transaction/confirm", map[string]any{"id": "tx"}},
			{http.MethodPost, "/api/v1/system/managed/network/transaction/cancel", map[string]any{"id": "tx"}},
		} {
			if response := administrator.do(probe.method, probe.path, probe.body, nil); response.status != http.StatusForbidden || response.code() != "owner_required" {
				t.Errorf("administrator %s %s = %d %s", probe.method, probe.path, response.status, response.raw)
			}
		}
		withoutCSRF := &rbacClient{env: env, token: env.owner.token}
		if response := withoutCSRF.do(http.MethodPost, "/api/v1/system/managed/network/changes", tunnelProposal(true), map[string]string{"X-CSRF-Token": "wrong"}); response.status != http.StatusForbidden {
			t.Fatalf("change without CSRF = %d", response.status)
		}

		env.must("interfaces", env.owner.get("/api/v1/system/managed/network/interfaces"), http.StatusOK)
		plan := env.must("plan", env.owner.post("/api/v1/system/managed/network/plan", tunnelProposal(false)), http.StatusOK).data()
		if plan["plan"].(map[string]any)["studioOrigin"] != "https://signage.example.org" || plan["passkeys"] == nil {
			t.Fatalf("plan = %v", plan)
		}
		if response := env.owner.post("/api/v1/system/managed/network/changes", tunnelProposal(false)); response.code() != "confirmation_required" {
			t.Fatalf("unconfirmed change = %d %s", response.status, response.raw)
		}
		injected := tunnelProposal(true)
		injected["network"].(map[string]any)["compose"] = "evil"
		if response := env.owner.post("/api/v1/system/managed/network/changes", injected); response.status != http.StatusBadRequest {
			t.Fatalf("unknown field = %d", response.status)
		}
		everywhere := tunnelProposal(true)
		everywhere["network"].(map[string]any)["local"] = map[string]any{"enabled": true, "address": "0.0.0.0", "port": 8080}
		if response := env.owner.post("/api/v1/system/managed/network/changes", everywhere); response.code() != "invalid_setting" {
			t.Fatalf("every interface = %d %s", response.status, response.raw)
		}
		job := env.must("change", env.owner.post("/api/v1/system/managed/network/changes", tunnelProposal(true)), http.StatusAccepted).data()
		if job["kind"] != "network-change" {
			t.Fatalf("job = %v", job)
		}

		// Confirmation needs the browser Origin; Host and forwarded headers
		// do not count.
		if response := env.owner.do(http.MethodPost, "/api/v1/system/managed/network/transaction/confirm", map[string]any{"id": "tx"}, map[string]string{"X-Forwarded-Host": "signage.example.org"}); response.code() != "confirmation_origin" {
			t.Fatalf("confirm without Origin = %d %s", response.status, response.raw)
		}
		if response := env.owner.do(http.MethodPost, "/api/v1/system/managed/network/transaction/confirm", map[string]any{"id": "tx"}, map[string]string{"Origin": "https://signage.example.org", "Sec-Fetch-Site": "cross-site"}); response.code() != "confirmation_origin" {
			t.Fatalf("cross-site confirm = %d %s", response.status, response.raw)
		}
		env.must("confirm", env.owner.do(http.MethodPost, "/api/v1/system/managed/network/transaction/confirm", map[string]any{"id": "tx"}, map[string]string{"Origin": "https://Signage.example.org"}), http.StatusOK)
		env.must("cancel", env.owner.post("/api/v1/system/managed/network/transaction/cancel", map[string]any{"id": "tx"}), http.StatusOK)

		var forwarded, confirmedOrigin string
		for _, request := range fake.Requests() {
			switch request.Path {
			case "/v1/network/changes":
				token, _ := request.Body["token"].(map[string]any)
				forwarded, _ = token["value"].(string)
			case "/v1/network/transaction/confirm":
				confirmedOrigin, _ = request.Body["origin"].(string)
			}
		}
		if forwarded != testConnectorToken || confirmedOrigin != "https://signage.example.org" {
			t.Fatalf("forwarded token ok=%v origin=%q", forwarded == testConnectorToken, confirmedOrigin)
		}
		// The audit log never holds the token.
		var leaked int
		if err := env.pool.QueryRow(context.Background(), `SELECT count(*) FROM audit_logs WHERE metadata::text LIKE '%' || $1 || '%'`, testConnectorToken[:40]).Scan(&leaked); err != nil || leaked != 0 {
			t.Fatalf("audit rows with the token = %d, %v", leaked, err)
		}
		var audited int
		_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FROM audit_logs WHERE action LIKE 'system.managed.network_%'`).Scan(&audited)
		if audited < 3 {
			t.Fatalf("network audit rows = %d", audited)
		}
	})
}

func TestManagedNetworkProtectsTheOwnerSecondFactor(t *testing.T) {
	managedEnvironment(t, func(env *rbacEnvironment, fake *managedtest.Supervisor) {
		if err := env.server.auth.ConfigurePasskeys(auth.WebAuthnConfig{RPID: "tilecast.example.org", Origins: []string{"https://tilecast.example.org"}, RPDisplayName: "Tilecast"}, ""); err != nil {
			t.Fatal(err)
		}
		if _, err := env.pool.Exec(context.Background(), `INSERT INTO user_passkeys(id,user_id,credential_id,credential,name) VALUES($1,$2,$3,'{}','Laptop')`, uuid.New(), env.ownerID, []byte("credential")); err != nil {
			t.Fatal(err)
		}
		plan := env.must("plan", env.owner.post("/api/v1/system/managed/network/plan", tunnelProposal(false)), http.StatusOK).data()
		impact := plan["passkeys"].(map[string]any)
		if impact["changes"] != true || impact["blocked"] != true || impact["affectedUsers"] != float64(1) {
			t.Fatalf("impact = %v", impact)
		}
		if response := env.owner.post("/api/v1/system/managed/network/changes", tunnelProposal(true)); response.code() != "owner_recovery_required" {
			t.Fatalf("change = %d %s", response.status, response.raw)
		}
		if _, err := env.pool.Exec(context.Background(), `INSERT INTO user_recovery_codes(id,user_id,code_hash) VALUES($1,$2,'hash')`, uuid.New(), env.ownerID); err != nil {
			t.Skipf("recovery code schema: %v", err)
		}
		if response := env.owner.post("/api/v1/system/managed/network/changes", tunnelProposal(true)); response.code() != "passkeys_acknowledgement_required" {
			t.Fatalf("unacknowledged change = %d %s", response.status, response.raw)
		}
		acknowledged := tunnelProposal(true)
		acknowledged["acknowledgePasskeys"] = true
		env.must("acknowledged change", env.owner.post("/api/v1/system/managed/network/changes", acknowledged), http.StatusAccepted)
		for _, request := range fake.Requests() {
			if strings.HasPrefix(request.Path, "/v1/network/changes") {
				return
			}
		}
		t.Fatal("the acknowledged change did not reach the Supervisor")
	})
}
