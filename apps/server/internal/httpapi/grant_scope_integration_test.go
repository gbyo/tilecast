package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/approvals"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/integrations"
	"github.com/tilecast/tilecast/apps/server/internal/media"
	"github.com/tilecast/tilecast/apps/server/internal/oauth"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
	"github.com/tilecast/tilecast/apps/server/internal/settings"
)

// Deciding a content review and restoring a playlist revision change
// content, so a read-only grant is refused with insufficient_scope while a
// write grant reaches the handler. requireCSRF waves grants through, so the
// scope check is the only thing standing between a read token and the write.
func TestReadGrantCannotDecideReviewsOrRestoreRevisions(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		oauthService := oauth.NewService(env.pool)
		env.server.auth = auth.NewService(env.pool, time.Hour)
		env.server.oauth = oauthService
		env.server.settings = settings.NewService(env.pool, nil, settings.HardLimits{})
		env.server.operationsLimiter = newRateLimiter(60, time.Minute)
		env.server.authLimiter = newRateLimiter(10, 10*time.Minute)
		env.server.cookieName = "tilecast_session"
		env.server.playlists = playlists.NewService(env.pool, nil)
		env.server.approvals = approvals.NewService(env.pool, &reviewPolicySettings{policy: "off"})
		router := httptest.NewServer(env.server.routes())
		defer router.Close()
		call := userAuthCall{t: t, base: router.URL}

		readPAT := mustPAT(t, oauthService, env.owner.User.ID, "scope-read", []string{"read"})
		writePAT := mustPAT(t, oauthService, env.owner.User.ID, "scope-write", []string{"read", "write"})

		// Each request is malformed on purpose: a credential that passes the
		// scope check gets the handler's 400, so nothing is changed.
		for _, route := range []struct{ path, handlerCode string }{
			{"/api/v1/content-reviews/widget/" + uuid.NewString(), "invalid_type"},
			{"/api/v1/playlists/" + uuid.NewString() + "/revisions/0/restore", "invalid_revision"},
		} {
			if status, body := call.do(http.MethodPost, route.path, readPAT, `{"approve":true}`, false); status != http.StatusForbidden || errorCode(body) != "insufficient_scope" {
				t.Errorf("read grant POST %s = %d %v, want 403 insufficient_scope", route.path, status, body)
			}
			if status, body := call.do(http.MethodPost, route.path, writePAT, `{"approve":true}`, false); status != http.StatusBadRequest || errorCode(body) != route.handlerCode {
				t.Errorf("write grant POST %s = %d %v, want 400 %s", route.path, status, body, route.handlerCode)
			}
		}
	})
}

// The audit row for an integration row replacement records the token name
// as a JSON string value, whatever characters the name contains.
func TestIntegrationRowReplacementAuditsTokenName(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		ctx := t.Context()
		integrationService := integrations.NewService(env.pool)
		mediaService := media.NewService(env.pool, nil, media.Config{})
		env.server.integrations = integrationService
		env.server.media = mediaService
		env.server.operationsLimiter = newRateLimiter(60, time.Minute)
		router := httptest.NewServer(env.server.routes())
		defer router.Close()

		configuration, err := json.Marshal(media.ManualSourceConfig{
			Columns: []media.ManualColumn{{Key: "item", Label: "Item", Type: "text"}},
		})
		if err != nil {
			t.Fatal(err)
		}
		source, err := mediaService.CreateDataSource(ctx, env.owner.User.ID, media.DataSourceInput{Provider: "manual", Name: "Menu", Configuration: configuration})
		if err != nil {
			t.Fatal(err)
		}
		name := `Kitchen "east" \ feed","admin":"yes`
		_, secret, err := integrationService.Create(ctx, env.owner.User.ID, name, []string{integrations.ScopeDataSourceWrite}, nil, nil)
		if err != nil {
			t.Fatal(err)
		}

		request, _ := http.NewRequest(http.MethodPut, router.URL+"/api/v1/integration/data-sources/"+source.ID.String()+"/rows",
			strings.NewReader(`{"rows":[{"values":{"item":"Soup"}}]}`))
		request.Header.Set("Authorization", "Bearer "+secret)
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
		if response.StatusCode != http.StatusOK {
			t.Fatalf("replace rows = %d, want 200", response.StatusCode)
		}

		var raw []byte
		if err := env.pool.QueryRow(ctx, `SELECT metadata FROM audit_logs WHERE action='data_source.rows_replaced' AND resource_id=$1`, source.ID.String()).Scan(&raw); err != nil {
			t.Fatalf("audit row: %v", err)
		}
		var metadata map[string]any
		if err := json.Unmarshal(raw, &metadata); err != nil {
			t.Fatal(err)
		}
		if len(metadata) != 1 || metadata["integrationToken"] != name {
			t.Fatalf("audit metadata = %v, want only integrationToken %q", metadata, name)
		}
	})
}
