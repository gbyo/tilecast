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
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugintest/samplecapabilities"
)

// A kiosk enrolls once with a single-use code, then reaches only the
// AccessKiosk routes of its plugin, with its own cookie and CSRF token and
// only its capabilities. A dashboard session never works on kiosk paths,
// the kiosk cookie never works on dashboard paths, and revocation takes
// effect on the next request.
func TestPluginKiosks(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		ctx := context.Background()
		t.Cleanup(func() { auth.SetPluginCapabilities(nil) })
		if _, err := env.pool.Exec(ctx, `TRUNCATE plugin_capability_definitions, plugin_kiosks`); err != nil {
			t.Fatal(err)
		}
		authService := auth.NewService(env.pool, time.Hour)
		env.server.auth = authService
		env.server.cookieName = "tilecast_session"
		env.server.codeLimiter = newRateLimiter(1000, time.Minute)
		service := plugins.NewService(env.pool, nil, plugins.WithPlugins(samplecapabilities.New()))
		env.server.plugins = service
		if err := service.SyncCapabilities(ctx); err != nil {
			t.Fatal(err)
		}
		router := httptest.NewServer(env.server.routes())
		defer router.Close()
		ownerID := env.owner.User.ID
		if _, _, err := service.Install(ctx, samplecapabilities.ID, ownerID); err != nil {
			t.Fatal(err)
		}

		for name, input := range map[string]plugins.KioskInput{
			"core capability":  {Name: "Desk", PluginID: samplecapabilities.ID, PageID: "keypad", Capabilities: []string{"screens"}},
			"missing require":  {Name: "Desk", PluginID: samplecapabilities.ID, PageID: "keypad", Capabilities: []string{"reset"}},
			"unknown page":     {Name: "Desk", PluginID: samplecapabilities.ID, PageID: "other", Capabilities: []string{"advance"}},
			"too long":         {Name: "Desk", PluginID: samplecapabilities.ID, PageID: "keypad", Capabilities: []string{"advance"}, ExpiresInDays: 366},
			"no capability":    {Name: "Desk", PluginID: samplecapabilities.ID, PageID: "keypad"},
			"instance refused": {Name: "Desk", PluginID: samplecapabilities.ID, PageID: "keypad", Capabilities: []string{"advance"}, InstanceID: ptrUUID(uuid.New())},
		} {
			if _, err := service.CreateKiosk(ctx, input, ownerID); err == nil {
				t.Errorf("%s: created", name)
			}
		}
		enrollment, err := service.CreateKiosk(ctx, plugins.KioskInput{Name: "Front desk", PluginID: samplecapabilities.ID, PageID: "keypad",
			Capabilities: []string{"advance"}, ExpiresInDays: 30}, ownerID)
		if err != nil {
			t.Fatal(err)
		}
		if enrollment.Kiosk.Status != plugins.KioskPending || len(enrollment.Code) != 9 {
			t.Fatalf("enrollment = %+v", enrollment)
		}
		var stored int
		if err := env.pool.QueryRow(ctx, `SELECT count(*) FROM plugin_kiosks WHERE enrollment_hash=$1`, strings.ReplaceAll(enrollment.Code, "-", "")).Scan(&stored); err != nil || stored != 0 {
			t.Fatalf("the code is stored in plain text: %d %v", stored, err)
		}

		send := func(method, path string, cookies []*http.Cookie, csrf string, body string) (*http.Response, map[string]any) {
			t.Helper()
			request, _ := http.NewRequest(method, router.URL+"/api/v1"+path, strings.NewReader(body))
			for _, cookie := range cookies {
				request.AddCookie(cookie)
			}
			if csrf != "" {
				request.Header.Set("X-CSRF-Token", csrf)
			}
			if body != "" {
				request.Header.Set("Content-Type", "application/json")
			}
			response, err := router.Client().Do(request)
			if err != nil {
				t.Fatal(err)
			}
			defer response.Body.Close()
			raw, _ := io.ReadAll(response.Body)
			decoded := map[string]any{}
			_ = json.Unmarshal(raw, &decoded)
			return response, decoded
		}

		if response, _ := send(http.MethodPost, "/kiosk/enroll", nil, "", `{"code":"ZZZZ-ZZZZ"}`); response.StatusCode != http.StatusBadRequest {
			t.Fatalf("a wrong code = %d", response.StatusCode)
		}
		// Letter case, spaces, and dashes do not matter.
		typed := strings.ToLower(strings.ReplaceAll(enrollment.Code, "-", " "))
		response, body := send(http.MethodPost, "/kiosk/enroll", nil, "", `{"code":"`+typed+`"}`)
		if response.StatusCode != http.StatusOK {
			t.Fatalf("enroll = %d %v", response.StatusCode, body)
		}
		var kioskCookie *http.Cookie
		for _, cookie := range response.Cookies() {
			if cookie.Name == kioskCookieName {
				kioskCookie = cookie
			}
		}
		if kioskCookie == nil || !kioskCookie.HttpOnly || kioskCookie.SameSite != http.SameSiteStrictMode {
			t.Fatalf("kiosk cookie = %+v", kioskCookie)
		}
		view := body["data"].(map[string]any)
		csrf := view["csrfToken"].(string)
		if view["route"] != "/sample-counter/keypad" || len(view["capabilities"].([]any)) != 1 {
			t.Fatalf("kiosk view = %v", view)
		}
		if response, _ := send(http.MethodPost, "/kiosk/enroll", nil, "", `{"code":"`+enrollment.Code+`"}`); response.StatusCode != http.StatusBadRequest {
			t.Fatalf("a used code = %d", response.StatusCode)
		}
		var hashed int
		if err := env.pool.QueryRow(ctx, `SELECT count(*) FROM plugin_kiosks WHERE credential_hash=$1`, kioskCookie.Value).Scan(&hashed); err != nil || hashed != 0 {
			t.Fatalf("the credential is stored in plain text: %d %v", hashed, err)
		}

		jar := []*http.Cookie{kioskCookie}
		if response, _ := send(http.MethodPost, "/kiosk/sign-out", nil, "", ""); response.StatusCode != http.StatusUnauthorized {
			t.Fatalf("unauthenticated sign-out = %d", response.StatusCode)
		}
		if response, _ := send(http.MethodPost, "/kiosk/sign-out", jar, "", ""); response.StatusCode != http.StatusForbidden {
			t.Fatalf("sign-out without CSRF = %d", response.StatusCode)
		}
		hash, err := auth.HashPassword("correct horse battery staple")
		if err != nil {
			t.Fatal(err)
		}
		if _, err = env.pool.Exec(ctx, `INSERT INTO users(id,name,username,password_hash,role,active) VALUES($1,'Kiosk owner','kiosk-owner',$2,'owner',TRUE)`, uuid.New(), hash); err != nil {
			t.Fatal(err)
		}
		login, err := authService.Login(ctx, auth.LoginInput{Username: "kiosk-owner", Password: "correct horse battery staple"}, auth.MFAPolicyNone)
		if err != nil || login.Session == nil {
			t.Fatalf("login: %v", err)
		}
		owner := *login.Session
		ownerSession := []*http.Cookie{{Name: "tilecast_session", Value: owner.Token}}
		for _, check := range []struct {
			name, method, path string
			cookies            []*http.Cookie
			csrf               string
			want               int
		}{
			{"kiosk advances", http.MethodPost, "/kiosk/plugins/sample-counter/advance", jar, csrf, http.StatusOK},
			{"kiosk reads", http.MethodGet, "/kiosk/plugins/sample-counter/value", jar, "", http.StatusOK},
			{"kiosk without CSRF", http.MethodPost, "/kiosk/plugins/sample-counter/advance", jar, "", http.StatusForbidden},
			{"kiosk without the capability", http.MethodPost, "/kiosk/plugins/sample-counter/reset", jar, csrf, http.StatusForbidden},
			{"kiosk on a staff-only route", http.MethodGet, "/kiosk/plugins/sample-counter/screens", jar, "", http.StatusNotFound},
			{"kiosk cookie on a dashboard route", http.MethodPost, "/plugins/sample-counter/advance", jar, csrf, http.StatusUnauthorized},
			{"kiosk cookie on core routes", http.MethodGet, "/screens", jar, "", http.StatusUnauthorized},
			{"dashboard session on a kiosk route", http.MethodPost, "/kiosk/plugins/sample-counter/advance", ownerSession, owner.CSRFToken, http.StatusUnauthorized},
			{"staff on the same route", http.MethodPost, "/plugins/sample-counter/advance", ownerSession, owner.CSRFToken, http.StatusOK},
		} {
			if response, body := send(check.method, check.path, check.cookies, check.csrf, ""); response.StatusCode != check.want {
				t.Errorf("%s = %d %v, want %d", check.name, response.StatusCode, body, check.want)
			}
		}
		response, _ = send(http.MethodPost, "/kiosk/plugins/sample-counter/advance", jar, csrf, "")
		if response.Header.Get("X-Sample-Kiosk") != "Front desk" {
			t.Fatalf("the plugin did not see the kiosk principal: %v", response.Header)
		}

		var surface, client, instance string
		var actor *uuid.UUID
		if err := env.pool.QueryRow(ctx, `SELECT calling_surface, client_id, client_instance, user_id FROM audit_logs WHERE action='plugin.kiosk.enrolled'`).Scan(&surface, &client, &instance, &actor); err != nil {
			t.Fatal(err)
		}
		if surface != "kiosk" || client != "kiosk:"+enrollment.Kiosk.ID.String() || instance != "Front desk" || actor == nil || *actor != ownerID {
			t.Fatalf("enrollment audit = %s %s %s %v", surface, client, instance, actor)
		}

		kiosks, err := service.ListKiosks(ctx)
		if err != nil || len(kiosks) != 1 || kiosks[0].Status != plugins.KioskActive || kiosks[0].LastUsedAt == nil {
			t.Fatalf("kiosks = %+v %v", kiosks, err)
		}
		if _, err := service.RevokeKiosk(ctx, enrollment.Kiosk.ID, ownerID); err != nil {
			t.Fatal(err)
		}
		if response, _ := send(http.MethodGet, "/kiosk/session", jar, "", ""); response.StatusCode != http.StatusUnauthorized {
			t.Fatalf("a revoked kiosk = %d", response.StatusCode)
		}
		if _, err := service.RenewKioskEnrollment(ctx, enrollment.Kiosk.ID, ownerID); err == nil {
			t.Fatal("renewed a revoked kiosk")
		}

		// Renewing a code signs the old device out; removal stops the kiosk.
		second, err := service.CreateKiosk(ctx, plugins.KioskInput{Name: "Lobby", PluginID: samplecapabilities.ID, PageID: "keypad",
			Capabilities: []string{"advance", "reset"}}, ownerID)
		if err != nil {
			t.Fatal(err)
		}
		response, body = send(http.MethodPost, "/kiosk/enroll", nil, "", `{"code":"`+second.Code+`"}`)
		if response.StatusCode != http.StatusOK {
			t.Fatalf("second enroll = %d", response.StatusCode)
		}
		lobby := response.Cookies()
		lobbyCSRF := body["data"].(map[string]any)["csrfToken"].(string)
		if response, _ := send(http.MethodPost, "/kiosk/plugins/sample-counter/reset", lobby, lobbyCSRF, ""); response.StatusCode != http.StatusOK {
			t.Fatalf("lobby reset = %d", response.StatusCode)
		}
		if err := service.Remove(ctx, samplecapabilities.ID, ownerID); err != nil {
			t.Fatal(err)
		}
		if response, _ := send(http.MethodPost, "/kiosk/plugins/sample-counter/reset", lobby, lobbyCSRF, ""); response.StatusCode != http.StatusUnauthorized {
			t.Fatalf("a kiosk of a removed plugin = %d", response.StatusCode)
		}
		if _, _, err := service.Install(ctx, samplecapabilities.ID, ownerID); err != nil {
			t.Fatal(err)
		}
		if _, err := service.RenewKioskEnrollment(ctx, second.Kiosk.ID, ownerID); err != nil {
			t.Fatal(err)
		}
		if response, _ := send(http.MethodGet, "/kiosk/session", lobby, "", ""); response.StatusCode != http.StatusUnauthorized {
			t.Fatalf("the old device after a new code = %d", response.StatusCode)
		}
	})
}

func ptrUUID(id uuid.UUID) *uuid.UUID { return &id }
