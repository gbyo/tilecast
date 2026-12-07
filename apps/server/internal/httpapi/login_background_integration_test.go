package httpapi

import (
	"net/http"
	"testing"
)

func TestAuthStatusReportsTheLoginBackgroundKind(t *testing.T) {
	withRBACEnvironment(t, func(env *rbacEnvironment) {
		signedOut := func() any {
			t.Helper()
			status := anonymous(t, env, http.MethodGet, "/api/v1/auth/status", "", nil)
			if status.status != http.StatusOK {
				t.Fatalf("auth status = %d %s", status.status, status.raw)
			}
			return status.body["data"].(map[string]any)["loginBackground"]
		}
		if kind := signedOut(); kind != "default" {
			t.Fatalf("loginBackground before a choice = %v, want default", kind)
		}
		// The sign-in page is the only reader, so a signed-in caller does
		// not get the field.
		if _, ok := env.owner.get("/api/v1/auth/status").data()["loginBackground"]; ok {
			t.Fatal("a signed-in auth status carries loginBackground")
		}

		asset := env.id(env.must("upload", env.owner.upload("Lobby.png", nil, testPNG(t, 40)), http.StatusOK))
		env.must("choose background", env.owner.put("/api/v1/settings/login-background", map[string]any{"assetId": asset}), http.StatusOK)
		if kind := signedOut(); kind != "custom" {
			t.Fatalf("loginBackground after a choice = %v, want custom", kind)
		}

		env.must("reset background", env.owner.delete("/api/v1/settings/login-background"), http.StatusNoContent)
		if kind := signedOut(); kind != "default" {
			t.Fatalf("loginBackground after a reset = %v, want default", kind)
		}
	})
}
