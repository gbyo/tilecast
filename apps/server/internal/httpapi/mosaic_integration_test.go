package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/mosaic"
	"github.com/tilecast/tilecast/apps/server/internal/oauth"
)

// Mosaic is installation-level: only an account with system.manage can read
// or change it, and the Server, not Studio, enforces the category rules.
func TestMosaicHTTPBoundary(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		ctx := t.Context()
		if _, err := env.pool.Exec(ctx, `DELETE FROM mosaic_state; INSERT INTO mosaic_state (report_offset_minutes) VALUES (90)`); err != nil {
			t.Fatal(err)
		}
		viewer := uuid.New()
		if _, err := env.pool.Exec(ctx, `INSERT INTO users(id,name,username,password_hash,role,active) VALUES($1,'Viewer','mosaic-viewer','unused-test-hash','viewer',TRUE)`, viewer); err != nil {
			t.Fatal(err)
		}
		service := mosaic.NewService(env.pool, mosaic.Config{}, env.server.logger)
		api := New(Dependencies{DB: env.pool, Auth: auth.NewService(env.pool, time.Hour), Devices: env.server.devices, Mosaic: service, Logger: env.server.logger, CookieName: "tilecast_session"})
		tokens := map[string]string{}
		for name, user := range map[string]uuid.UUID{"owner": env.owner.User.ID, "viewer": viewer} {
			token, _, err := oauth.NewService(env.pool).CreatePAT(ctx, user, "mosaic-"+name, []string{"read", "write", "admin"}, 30)
			if err != nil {
				t.Fatal(err)
			}
			tokens[name] = token
		}
		call := func(method, path, who, body string) *httptest.ResponseRecorder {
			t.Helper()
			request := httptest.NewRequest(method, path, strings.NewReader(body))
			request.Header.Set("Content-Type", "application/json")
			request.Header.Set("Authorization", "Bearer "+tokens[who])
			response := httptest.NewRecorder()
			api.ServeHTTP(response, request)
			return response
		}
		var status struct {
			Data mosaic.Status `json:"data"`
		}
		read := call(http.MethodGet, "/api/v1/system/mosaic", "owner", "")
		if read.Code != http.StatusOK || json.Unmarshal(read.Body.Bytes(), &status) != nil || status.Data.Consent != "pending" {
			t.Fatalf("owner read status=%d body=%s", read.Code, read.Body.String())
		}
		if strings.Contains(read.Body.String(), "signing") || strings.Contains(read.Body.String(), "seed") {
			t.Fatalf("status leaks key material: %s", read.Body.String())
		}
		for _, attempt := range []struct{ method, path, body string }{
			{http.MethodGet, "/api/v1/system/mosaic", ""},
			{http.MethodGet, "/api/v1/system/mosaic/preview", ""},
			{http.MethodPut, "/api/v1/system/mosaic/preferences", `{"revision":1,"decision":"share","categories":{"installation":true,"reliability":true,"features":true}}`},
			{http.MethodPost, "/api/v1/system/mosaic/prompt", ""},
			{http.MethodPost, "/api/v1/system/mosaic/deletion", ""},
		} {
			if denied := call(attempt.method, attempt.path, "viewer", attempt.body); denied.Code != http.StatusForbidden {
				t.Fatalf("viewer %s %s status=%d", attempt.method, attempt.path, denied.Code)
			}
		}
		revision := status.Data.Revision
		if invalid := call(http.MethodPut, "/api/v1/system/mosaic/preferences", "owner", `{"revision":`+itoa(revision)+`,"decision":"share","categories":{"installation":false,"reliability":true,"features":false}}`); invalid.Code != http.StatusUnprocessableEntity {
			t.Fatalf("dependent category without parent status=%d body=%s", invalid.Code, invalid.Body.String())
		}
		if unknown := call(http.MethodPut, "/api/v1/system/mosaic/preferences", "owner", `{"revision":1,"decision":"share","categories":{"installation":true,"reliability":false,"features":false},"endpoint":"https://x"}`); unknown.Code != http.StatusBadRequest {
			t.Fatalf("unknown field status=%d", unknown.Code)
		}
		if unreviewed := call(http.MethodPut, "/api/v1/system/mosaic/preferences", "owner", `{"revision":`+itoa(revision)+`,"decision":"share","categories":{"installation":true,"reliability":true,"features":false}}`); unreviewed.Code != http.StatusConflict || !strings.Contains(unreviewed.Body.String(), "mosaic_policy_review_required") {
			t.Fatalf("unreviewed opt-in status=%d body=%s", unreviewed.Code, unreviewed.Body.String())
		}
		saved := call(http.MethodPut, "/api/v1/system/mosaic/preferences", "owner", `{"revision":`+itoa(revision)+`,"reviewedPolicyVersion":`+itoa(int64(status.Data.CurrentPolicyVersion))+`,"decision":"share","categories":{"installation":true,"reliability":true,"features":false}}`)
		if saved.Code != http.StatusOK || json.Unmarshal(saved.Body.Bytes(), &status) != nil || status.Data.Consent != "enabled" || status.Data.Categories.Features {
			t.Fatalf("save status=%d body=%s", saved.Code, saved.Body.String())
		}
		if stale := call(http.MethodPut, "/api/v1/system/mosaic/preferences", "owner", `{"revision":`+itoa(revision)+`,"decision":"decline","categories":{"installation":false,"reliability":false,"features":false}}`); stale.Code != http.StatusConflict {
			t.Fatalf("stale revision status=%d", stale.Code)
		}
		previousPolicy := status.Data.CurrentPolicyVersion - 1
		if _, err := env.pool.Exec(ctx, "UPDATE mosaic_state SET policy_version=$1", previousPolicy); err != nil {
			t.Fatal(err)
		}
		revision = status.Data.Revision
		saved = call(http.MethodPut, "/api/v1/system/mosaic/preferences", "owner", `{"revision":`+itoa(revision)+`,"decision":"share","categories":{"installation":true,"reliability":true,"features":true}}`)
		if saved.Code != http.StatusOK || json.Unmarshal(saved.Body.Bytes(), &status) != nil || !status.Data.ReviewRequired || status.Data.PolicyVersion != previousPolicy || !status.Data.Categories.Features {
			t.Fatalf("unreviewed preference change status=%d body=%s", saved.Code, saved.Body.String())
		}
		saved = call(http.MethodPut, "/api/v1/system/mosaic/preferences", "owner", `{"revision":`+itoa(status.Data.Revision)+`,"reviewedPolicyVersion":`+itoa(int64(status.Data.CurrentPolicyVersion))+`,"decision":"share","categories":{"installation":true,"reliability":true,"features":true}}`)
		if saved.Code != http.StatusOK || json.Unmarshal(saved.Body.Bytes(), &status) != nil || status.Data.ReviewRequired || status.Data.PolicyVersion != status.Data.CurrentPolicyVersion {
			t.Fatalf("reviewed preference change status=%d body=%s", saved.Code, saved.Body.String())
		}
		preview := call(http.MethodGet, "/api/v1/system/mosaic/preview?categories=installation,reliability", "owner", "")
		if preview.Code != http.StatusOK || !strings.Contains(preview.Body.String(), `"installationId"`) || strings.Contains(preview.Body.String(), "Cafeteria TV") || strings.Contains(preview.Body.String(), "Activity Test") {
			t.Fatalf("preview status=%d body=%s", preview.Code, preview.Body.String())
		}
		if prompt := call(http.MethodPost, "/api/v1/system/mosaic/prompt", "owner", ""); prompt.Code != http.StatusOK || !strings.Contains(prompt.Body.String(), `"show":false`) {
			t.Fatalf("a decided installation offered the prompt: %s", prompt.Body.String())
		}
		// A development build cannot send.
		if manual := call(http.MethodPost, "/api/v1/system/mosaic/report", "owner", ""); manual.Code != http.StatusConflict || !strings.Contains(manual.Body.String(), "mosaic_unavailable") {
			t.Fatalf("manual report status=%d body=%s", manual.Code, manual.Body.String())
		}
	})
}

func itoa(value int64) string {
	data, _ := json.Marshal(value)
	return string(data)
}
