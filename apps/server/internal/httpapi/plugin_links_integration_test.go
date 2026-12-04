package httpapi

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugintest/samplelinks"
)

// GET /api/v1/links/{code} answers 303 to the stored target with no cookie
// and no referrer, counts one scan for each address, code, and 10
// minutes, rate-limits each address, and answers an unknown code with a
// page that names only the installation.
func TestPublicLinkRoute(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		ctx := context.Background()
		if _, err := env.pool.Exec(ctx, `TRUNCATE plugin_links, plugin_link_origins CASCADE`); err != nil {
			t.Fatal(err)
		}
		service := plugins.NewService(env.pool, nil, plugins.WithPlugins(samplelinks.New()), plugins.WithPublicURL("https://signs.example.org"))
		env.server.plugins = service
		env.server.linkAddressLimiter = newRateLimiter(5, time.Minute)
		env.server.linkCodeLimiter = newRateLimiter(linkCodeLimit, time.Minute)
		env.server.linkScans = newRateLimiter(1, linkScanWindow)
		if _, _, err := service.Install(ctx, samplelinks.ID, env.owner.User.ID); err != nil {
			t.Fatal(err)
		}
		link, err := service.CreateLink(ctx, samplelinks.ID, plugin.LinkCreate{Kind: "signup", Target: "https://forms.example.org/join"})
		if err != nil {
			t.Fatal(err)
		}
		router := httptest.NewServer(env.server.routes())
		defer router.Close()
		client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		open := func(code string) *http.Response {
			t.Helper()
			request, _ := http.NewRequest(http.MethodGet, router.URL+"/api/v1/links/"+code, nil)
			request.Header.Set("Referer", "https://elsewhere.example.net/")
			response, err := client.Do(request)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { response.Body.Close() })
			return response
		}

		response := open(link.Code)
		if response.StatusCode != http.StatusSeeOther || response.Header.Get("Location") != "https://forms.example.org/join" {
			t.Fatalf("status %d location %q", response.StatusCode, response.Header.Get("Location"))
		}
		if response.Header.Get("Referrer-Policy") != "no-referrer" || response.Header.Get("Cache-Control") != "no-store" || len(response.Cookies()) != 0 {
			t.Fatalf("headers = %v", response.Header)
		}
		open(link.Code)
		open(link.Code)

		missing := open("0000000000")
		body, _ := io.ReadAll(missing.Body)
		if missing.StatusCode != http.StatusNotFound || !strings.Contains(string(body), "no longer available") || strings.Contains(string(body), samplelinks.ID) {
			t.Fatalf("404 page: %d %s", missing.StatusCode, body)
		}
		if bad := open("not-a-code"); bad.StatusCode != http.StatusNotFound {
			t.Fatalf("malformed code: %d", bad.StatusCode)
		}
		// A malformed code never reaches the limiter or the database; the
		// address has used four of its five requests.
		open(link.Code)
		if limited := open(link.Code); limited.StatusCode != http.StatusTooManyRequests {
			t.Fatalf("over the address limit: %d", limited.StatusCode)
		}

		var scans int64
		if err := env.pool.QueryRow(ctx, `SELECT COALESCE(sum(scans),0) FROM plugin_link_scans WHERE code=$1`, link.Code).Scan(&scans); err != nil {
			t.Fatal(err)
		}
		if scans != 1 {
			t.Fatalf("scans = %d, want one for one address in 10 minutes", scans)
		}
		var stored int
		if err := env.pool.QueryRow(ctx, `SELECT count(*) FROM information_schema.columns WHERE table_name LIKE 'plugin_link%' AND column_name ~ '(address|agent|referr|ip)'`).Scan(&stored); err != nil || stored != 0 {
			t.Fatalf("link tables store request data: %d, %v", stored, err)
		}
	})
}
