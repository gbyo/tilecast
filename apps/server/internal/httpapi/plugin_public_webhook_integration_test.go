package httpapi

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugintest/samplemoderation"
)

// TestOwnerRoutesForPublicInputAndPersonalData checks that only an Owner
// enables a public webhook or exports and erases personal data, and that
// an enabled public webhook takes a submission through the production
// router.
func TestOwnerRoutesForPublicInputAndPersonalData(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		ctx := context.Background()
		authService := auth.NewService(env.pool, time.Hour)
		env.server.auth = authService
		env.server.cookieName = "tilecast_session"
		env.server.webhookLimiter = newRateLimiter(webhookAddressLimit, webhookAddressWindow)
		env.server.plugins = plugins.NewService(env.pool, nil, plugins.WithPlugins(samplemoderation.New()))
		router := httptest.NewServer(env.server.routes())
		defer router.Close()

		sessions := map[string]auth.Session{}
		var ownerID uuid.UUID
		for _, role := range []string{"owner", "administrator"} {
			hash, err := auth.HashPassword("correct horse battery staple")
			if err != nil {
				t.Fatal(err)
			}
			id := uuid.New()
			if role == "owner" {
				ownerID = id
			}
			if _, err = env.pool.Exec(ctx, `INSERT INTO users(id,name,username,password_hash,role,active) VALUES($1,$2,$3,$4,$5,TRUE)`,
				id, role, "public-"+role, hash, role); err != nil {
				t.Fatal(err)
			}
			result, err := authService.Login(ctx, auth.LoginInput{Username: "public-" + role, Password: "correct horse battery staple"}, auth.MFAPolicyNone)
			if err != nil || result.Session == nil {
				t.Fatalf("login %s: %v", role, err)
			}
			sessions[role] = *result.Session
		}
		if _, _, err := env.server.plugins.Install(ctx, samplemoderation.ID, ownerID); err != nil {
			t.Fatal(err)
		}
		call := func(role, method, path, body string) (int, string) {
			t.Helper()
			request, err := http.NewRequest(method, router.URL+path, strings.NewReader(body))
			if err != nil {
				t.Fatal(err)
			}
			if role != "" {
				session := sessions[role]
				request.AddCookie(&http.Cookie{Name: "tilecast_session", Value: session.Token})
				request.Header.Set("X-CSRF-Token", session.CSRFToken)
			}
			request.Header.Set("Content-Type", "application/json")
			response, err := router.Client().Do(request)
			if err != nil {
				t.Fatal(err)
			}
			defer response.Body.Close()
			raw, _ := io.ReadAll(response.Body)
			return response.StatusCode, string(raw)
		}
		base := "/api/v1/plugins/" + samplemoderation.ID
		hook := "/api/v1/hooks/" + samplemoderation.ID + "/submit"
		submission := `{"caption":"Spring fair","email":"parent@example.org"}`

		if status, _ := call("", http.MethodPost, hook, submission); status != http.StatusNotFound {
			t.Fatalf("disabled public webhook = %d", status)
		}
		if status, _ := call("administrator", http.MethodPut, base+"/webhooks/submit/public", ""); status != http.StatusForbidden {
			t.Fatalf("administrator enabled a public webhook: %d", status)
		}
		if status, body := call("owner", http.MethodPut, base+"/webhooks/submit/public", ""); status != http.StatusOK || !strings.Contains(body, `"publicEnabledAt"`) {
			t.Fatalf("owner enable = %d %s", status, body)
		}
		if status, body := call("", http.MethodPost, hook, submission); status != http.StatusAccepted {
			t.Fatalf("public submission = %d %s", status, body)
		}

		for _, path := range []string{"/personal-data/export", "/personal-data/erase"} {
			if status, _ := call("administrator", http.MethodPost, base+path, `{"subject":"parent@example.org"}`); status != http.StatusForbidden {
				t.Fatalf("administrator %s = %d", path, status)
			}
		}
		status, body := call("owner", http.MethodPost, base+"/personal-data/export", `{"subject":"parent@example.org"}`)
		if status != http.StatusOK || !strings.Contains(body, `"queue":"photos"`) {
			t.Fatalf("export = %d %s", status, body)
		}
		if status, body := call("owner", http.MethodPost, base+"/personal-data/erase", `{"subject":"parent@example.org"}`); status != http.StatusOK || !strings.Contains(body, `"moderation":1`) {
			t.Fatalf("erase = %d %s", status, body)
		}
		if status, _ := call("owner", http.MethodPost, base+"/personal-data/erase", `{"subject":""}`); status != http.StatusBadRequest {
			t.Fatalf("empty subject = %d", status)
		}
		if status, _ := call("owner", http.MethodDelete, base+"/webhooks/submit/public", ""); status != http.StatusOK {
			t.Fatalf("owner disable = %d", status)
		}
		if status, _ := call("", http.MethodPost, hook, submission); status != http.StatusNotFound {
			t.Fatalf("public webhook after disabling = %d", status)
		}
	})
}
