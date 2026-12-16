package httpapi

import (
	"context"
	"net/http"
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/managed/managedtest"
)

const testCloudflareToken = "cf-api-token-0123456789abcdefghijklmnopqrstuvwxyz"

func cloudflareSetup(confirm bool) map[string]any {
	return map[string]any{
		"authorizationId": managedtest.CloudflareAuthorization, "zoneId": managedtest.CloudflareZone, "label": "Signage",
		"revision": 3, "displays": "local", "local": map[string]any{"enabled": true, "address": "192.168.1.20", "port": 8080},
		"discovery": map[string]any{"enabled": true}, "compatibility": false, "confirm": confirm,
	}
}

func TestSecureCredentialOrigin(t *testing.T) {
	for origin, want := range map[string]bool{
		"https://signage.example.org": true,
		"http://127.0.0.1:8080":       true,
		"http://localhost:8080":       true,
		"http://[::1]:8080":           true,
		"http://192.168.1.20:8080":    false,
		"http://signage.local":        false,
		"http://127.0.0.1.example":    false,
		"":                            false,
		"null":                        false,
	} {
		request, _ := http.NewRequest(http.MethodPost, "http://192.168.1.20:8080/", nil)
		if origin != "" {
			request.Header.Set("Origin", origin)
		}
		if got := secureCredentialOrigin(request); got != want {
			t.Errorf("%q = %v, want %v", origin, got, want)
		}
	}
	request, _ := http.NewRequest(http.MethodPost, "http://192.168.1.20:8080/", nil)
	request.Header.Set("Origin", "https://signage.example.org")
	request.Header.Set("Sec-Fetch-Site", "cross-site")
	if secureCredentialOrigin(request) {
		t.Error("a cross-site request was admitted")
	}
}

func TestManagedCloudflareRoutes(t *testing.T) {
	managedEnvironment(t, func(env *rbacEnvironment, fake *managedtest.Supervisor) {
		env.must("create administrator", env.owner.post("/api/v1/users", map[string]any{"name": "Admin", "username": "administrator", "password": env.password, "role": "administrator"}), http.StatusCreated)
		administrator := env.login("administrator")
		secure := map[string]string{"Origin": "https://signage.example.org"}

		for _, probe := range []struct {
			method, path string
			body         any
		}{
			{http.MethodGet, "/api/v1/system/managed/network/cloudflare/authorization", nil},
			{http.MethodPost, "/api/v1/system/managed/network/cloudflare/authorization", map[string]any{"token": testCloudflareToken}},
			{http.MethodDelete, "/api/v1/system/managed/network/cloudflare/authorization", nil},
			{http.MethodPost, "/api/v1/system/managed/network/cloudflare/hostname", map[string]any{"authorizationId": managedtest.CloudflareAuthorization, "zoneId": managedtest.CloudflareZone, "label": "signage"}},
			{http.MethodPost, "/api/v1/system/managed/network/cloudflare/plan", cloudflareSetup(false)},
			{http.MethodPost, "/api/v1/system/managed/network/cloudflare/provision", cloudflareSetup(true)},
			{http.MethodPost, "/api/v1/system/managed/network/cloudflare/cancel", map[string]any{"id": "op"}},
			{http.MethodPost, "/api/v1/system/managed/network/cloudflare/cleanup", map[string]any{"id": "op", "authorizationId": managedtest.CloudflareAuthorization}},
			{http.MethodPost, "/api/v1/system/managed/network/cloudflare/dismiss", map[string]any{"id": "op"}},
		} {
			if response := administrator.do(probe.method, probe.path, probe.body, secure); response.status != http.StatusForbidden || response.code() != "owner_required" {
				t.Errorf("administrator %s %s = %d %s", probe.method, probe.path, response.status, response.raw)
			}
		}
		withoutCSRF := &rbacClient{env: env, token: env.owner.token}
		if response := withoutCSRF.do(http.MethodPost, "/api/v1/system/managed/network/cloudflare/authorization", map[string]any{"token": testCloudflareToken}, map[string]string{"X-CSRF-Token": "wrong", "Origin": "https://signage.example.org"}); response.status != http.StatusForbidden || response.code() == "insecure_transport" {
			t.Fatalf("authorize without CSRF = %d %s", response.status, response.raw)
		}

		// Plain LAN HTTP and cross-site requests never carry the token to
		// the Supervisor.
		for _, headers := range []map[string]string{
			nil,
			{"Origin": "http://192.168.1.20:8080"},
			{"Origin": "https://signage.example.org", "Sec-Fetch-Site": "cross-site"},
		} {
			if response := env.owner.do(http.MethodPost, "/api/v1/system/managed/network/cloudflare/authorization", map[string]any{"token": testCloudflareToken}, headers); response.code() != "insecure_transport" {
				t.Fatalf("authorize from %v = %d %s", headers, response.status, response.raw)
			}
		}
		if response := env.owner.do(http.MethodPost, "/api/v1/system/managed/network/cloudflare/authorization", map[string]any{"token": "two words"}, secure); response.code() != "cloudflare_token_format" {
			t.Fatalf("malformed token = %d %s", response.status, response.raw)
		}
		authorization := env.must("authorize", env.owner.do(http.MethodPost, "/api/v1/system/managed/network/cloudflare/authorization", map[string]any{"token": " " + testCloudflareToken + "\n"}, secure), http.StatusOK).data()
		if authorization["id"] != managedtest.CloudflareAuthorization || len(authorization["zones"].([]any)) != 1 {
			t.Fatalf("authorization = %v", authorization)
		}
		// Loopback through the host or an SSH tunnel is accepted.
		env.must("authorize on loopback", env.owner.do(http.MethodPost, "/api/v1/system/managed/network/cloudflare/authorization", map[string]any{"token": testCloudflareToken}, map[string]string{"Origin": "http://127.0.0.1:8080"}), http.StatusOK)
		env.must("authorization", env.owner.get("/api/v1/system/managed/network/cloudflare/authorization"), http.StatusOK)

		hostname := env.must("hostname", env.owner.post("/api/v1/system/managed/network/cloudflare/hostname", map[string]any{"authorizationId": managedtest.CloudflareAuthorization, "zoneId": managedtest.CloudflareZone, "label": "Signage"}), http.StatusOK).data()
		if hostname["available"] != true {
			t.Fatalf("hostname = %v", hostname)
		}
		if response := env.owner.post("/api/v1/system/managed/network/cloudflare/hostname", map[string]any{"authorizationId": managedtest.CloudflareAuthorization, "zoneId": managedtest.CloudflareZone, "label": "a.b"}); response.code() != "invalid_setting" {
			t.Fatalf("dotted label = %d %s", response.status, response.raw)
		}
		plan := env.must("plan", env.owner.post("/api/v1/system/managed/network/cloudflare/plan", cloudflareSetup(false)), http.StatusOK).data()
		if plan["plan"].(map[string]any)["hostname"] != "signage.example.org" || plan["passkeys"] == nil {
			t.Fatalf("plan = %v", plan)
		}
		injected := cloudflareSetup(false)
		injected["token"] = testCloudflareToken
		if response := env.owner.post("/api/v1/system/managed/network/cloudflare/plan", injected); response.status != http.StatusBadRequest {
			t.Fatalf("token in a plan = %d", response.status)
		}
		remote := cloudflareSetup(true)
		remote["displays"] = "remote"
		remote["local"] = map[string]any{"enabled": false}
		if response := env.owner.post("/api/v1/system/managed/network/cloudflare/provision", cloudflareSetup(false)); response.code() != "confirmation_required" {
			t.Fatalf("unconfirmed provision = %d %s", response.status, response.raw)
		}
		job := env.must("provision", env.owner.post("/api/v1/system/managed/network/cloudflare/provision", remote), http.StatusAccepted).data()
		if job["kind"] != "cloudflare-provision" {
			t.Fatalf("job = %v", job)
		}
		stale := cloudflareSetup(true)
		stale["authorizationId"] = "0193b6b2-7c8d-7e4f-9a1b-000000000000"
		if response := env.owner.post("/api/v1/system/managed/network/cloudflare/provision", stale); response.code() != "cloudflare_authorization_required" {
			t.Fatalf("stale authorization = %d %s", response.status, response.raw)
		}
		env.must("cancel", env.owner.post("/api/v1/system/managed/network/cloudflare/cancel", map[string]any{"id": "op"}), http.StatusOK)
		if response := env.owner.post("/api/v1/system/managed/network/cloudflare/cleanup", map[string]any{"id": "op"}); response.status != http.StatusBadRequest {
			t.Fatalf("cleanup without authorization = %d", response.status)
		}
		env.must("cleanup", env.owner.post("/api/v1/system/managed/network/cloudflare/cleanup", map[string]any{"id": "op", "authorizationId": managedtest.CloudflareAuthorization}), http.StatusAccepted)
		env.must("dismiss", env.owner.post("/api/v1/system/managed/network/cloudflare/dismiss", map[string]any{"id": "op"}), http.StatusOK)
		env.must("forget", env.owner.do(http.MethodDelete, "/api/v1/system/managed/network/cloudflare/authorization", nil, nil), http.StatusOK)

		// Supervisor refusals keep their code; Cloudflare failures are
		// explained by it.
		fake.RespondError("POST /v1/network/cloudflare/plan", http.StatusUnprocessableEntity, "cloudflare_permission_dns", "The token cannot edit DNS records in example.org.")
		if response := env.owner.post("/api/v1/system/managed/network/cloudflare/plan", cloudflareSetup(false)); response.status != http.StatusUnprocessableEntity || response.code() != "cloudflare_permission_dns" {
			t.Fatalf("forwarded refusal = %d %s", response.status, response.raw)
		}

		var forwarded string
		var provisioned map[string]any
		for _, request := range fake.Requests() {
			switch request.Path {
			case "/v1/network/cloudflare/authorization":
				if token, ok := request.Body["token"].(string); ok {
					forwarded = token
				}
			case "/v1/network/cloudflare/provision":
				provisioned = request.Body
			}
		}
		if forwarded != testCloudflareToken {
			t.Fatalf("the token was not forwarded once trimmed: ok=%v", forwarded == testCloudflareToken)
		}
		if provisioned["label"] != "signage" || provisioned["displays"] != "remote" || provisioned["actor"] == nil {
			t.Fatalf("provision body = %v", provisioned)
		}
		var leaked int
		if err := env.pool.QueryRow(context.Background(), `SELECT count(*) FROM audit_logs WHERE metadata::text LIKE '%' || $1 || '%'`, testCloudflareToken[:24]).Scan(&leaked); err != nil || leaked != 0 {
			t.Fatalf("audit rows with the token = %d, %v", leaked, err)
		}
		var audited int
		_ = env.pool.QueryRow(context.Background(), `SELECT count(*) FROM audit_logs WHERE action LIKE 'system.managed.cloudflare_%'`).Scan(&audited)
		if audited < 6 {
			t.Fatalf("Cloudflare audit rows = %d", audited)
		}
	})
}
