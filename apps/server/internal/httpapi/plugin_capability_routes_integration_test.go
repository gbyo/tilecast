package httpapi

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugintest/samplecapabilities"
)

// A plugin route that requires a plugin capability answers only accounts
// whose role holds it, and only while the plugin is installed.
func TestPluginCapabilityRoutes(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		ctx := context.Background()
		t.Cleanup(func() { auth.SetPluginCapabilities(nil) })
		if _, err := env.pool.Exec(ctx, `TRUNCATE plugin_capability_definitions; DELETE FROM roles WHERE NOT builtin`); err != nil {
			t.Fatal(err)
		}
		authService := auth.NewService(env.pool, time.Hour)
		env.server.auth = authService
		env.server.cookieName = "tilecast_session"
		service := plugins.NewService(env.pool, nil, plugins.WithPlugins(samplecapabilities.New()))
		env.server.plugins = service
		if err := service.SyncCapabilities(ctx); err != nil {
			t.Fatal(err)
		}
		router := httptest.NewServer(env.server.routes())
		defer router.Close()
		var ownerID uuid.UUID
		if err := env.pool.QueryRow(ctx, `SELECT id FROM users WHERE role='owner' LIMIT 1`).Scan(&ownerID); err != nil {
			ownerID = uuid.Nil
		}
		if _, _, err := service.Install(ctx, samplecapabilities.ID, ownerID); err != nil {
			t.Fatal(err)
		}
		noAudit := func(context.Context, pgx.Tx, string, string, []string) error { return nil }
		clerk, err := authService.CreateRole(ctx, auth.Delegator{Role: auth.RoleOwner}, auth.RoleInput{
			Name: "Counter clerk", Capabilities: []string{"plugins.use", "plugin.sample_counter.advance"},
		}, noAudit)
		if err != nil {
			t.Fatal(err)
		}
		sessions := map[string]auth.Session{}
		for name, role := range map[string]string{"owner": "owner", "editor": "editor", "clerk": clerk.Key} {
			hash, err := auth.HashPassword("correct horse battery staple")
			if err != nil {
				t.Fatal(err)
			}
			username := "capability-routes-" + name
			if _, err = env.pool.Exec(ctx, `INSERT INTO users(id,name,username,password_hash,role,active) VALUES($1,$2,$3,$4,$5,TRUE)`,
				uuid.New(), name, username, hash, role); err != nil {
				t.Fatal(err)
			}
			result, err := authService.Login(ctx, auth.LoginInput{Username: username, Password: "correct horse battery staple"}, auth.MFAPolicyNone)
			if err != nil || result.Session == nil {
				t.Fatalf("login %s: %v", name, err)
			}
			sessions[name] = *result.Session
		}
		call := func(name, method, path string, csrf bool) (int, map[string]any) {
			t.Helper()
			request, _ := http.NewRequest(method, router.URL+"/api/v1"+path, strings.NewReader(""))
			session := sessions[name]
			request.AddCookie(&http.Cookie{Name: "tilecast_session", Value: session.Token})
			if csrf {
				request.Header.Set("X-CSRF-Token", session.CSRFToken)
			}
			response, err := router.Client().Do(request)
			if err != nil {
				t.Fatal(err)
			}
			defer response.Body.Close()
			raw, _ := io.ReadAll(response.Body)
			decoded := map[string]any{}
			_ = json.Unmarshal(raw, &decoded)
			return response.StatusCode, decoded
		}
		for _, check := range []struct {
			who, method, path string
			csrf              bool
			want              int
		}{
			{"clerk", http.MethodPost, "/plugins/sample-counter/advance", true, http.StatusOK},
			{"clerk", http.MethodPost, "/plugins/sample-counter/advance", false, http.StatusForbidden},
			{"clerk", http.MethodPost, "/plugins/sample-counter/reset", true, http.StatusForbidden},
			{"clerk", http.MethodGet, "/plugins/sample-counter/screens", false, http.StatusForbidden},
			{"editor", http.MethodPost, "/plugins/sample-counter/advance", true, http.StatusForbidden},
			{"editor", http.MethodGet, "/plugins/sample-counter/screens", false, http.StatusOK},
			{"owner", http.MethodPost, "/plugins/sample-counter/reset", true, http.StatusOK},
		} {
			if status, body := call(check.who, check.method, check.path, check.csrf); status != check.want {
				t.Errorf("%s %s %s = %d %v, want %d", check.who, check.method, check.path, status, body, check.want)
			}
		}
		// The capability catalog lists plugin capabilities, and the role
		// editor can grant only what the caller holds.
		status, body := call("owner", http.MethodGet, "/roles/capabilities", false)
		if status != http.StatusOK {
			t.Fatalf("capabilities = %d", status)
		}
		found := 0
		for _, item := range body["data"].(map[string]any)["items"].([]any) {
			entry := item.(map[string]any)
			if entry["plugin"] == samplecapabilities.ID {
				found++
				if entry["group"] != "plugin" || entry["active"] != true || entry["grantable"] != true {
					t.Fatalf("plugin capability view = %v", entry)
				}
			}
		}
		if found != 3 {
			t.Fatalf("plugin capabilities listed = %d", found)
		}
		if err = service.Remove(ctx, samplecapabilities.ID, ownerID); err != nil {
			t.Fatal(err)
		}
		if status, _ := call("clerk", http.MethodPost, "/plugins/sample-counter/advance", true); status != http.StatusForbidden {
			t.Fatalf("clerk after removal = %d", status)
		}
		if status, _ := call("owner", http.MethodPost, "/plugins/sample-counter/advance", true); status != http.StatusForbidden {
			t.Fatalf("owner after removal = %d", status)
		}
	})
}
