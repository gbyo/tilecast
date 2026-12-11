package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/config"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	"github.com/tilecast/tilecast/apps/server/pluginharness/webhookplugins"
)

func prefixes(t *testing.T, values ...string) []netip.Prefix {
	t.Helper()
	var out []netip.Prefix
	for _, value := range values {
		out = append(out, netip.MustParsePrefix(value))
	}
	return out
}

// A rate-limited request counts under the address of its own connection, unless that
// connection is a trusted proxy; then under the nearest forwarded address that
// is not a trusted proxy.
func TestClientAddress(t *testing.T) {
	for _, tc := range []struct {
		name    string
		trusted []netip.Prefix
		peer    string
		header  []string
		want    string
	}{
		{"no proxies configured ignores the header", nil, "10.0.0.2:5000", []string{"203.0.113.9"}, "10.0.0.2"},
		{"untrusted peer cannot choose its address", prefixes(t, "10.0.0.0/8"), "198.51.100.4:5000", []string{"203.0.113.9"}, "198.51.100.4"},
		{"trusted proxy reports the client", prefixes(t, "10.0.0.0/8"), "10.0.0.2:5000", []string{"203.0.113.9"}, "203.0.113.9"},
		{"a client cannot prepend a forged address", prefixes(t, "10.0.0.0/8"), "10.0.0.2:5000", []string{"1.2.3.4, 203.0.113.9"}, "203.0.113.9"},
		{"a chain of trusted proxies is skipped", prefixes(t, "10.0.0.0/8"), "10.0.0.2:5000", []string{"203.0.113.9, 10.0.0.7"}, "203.0.113.9"},
		{"several header lines are one list", prefixes(t, "10.0.0.0/8"), "10.0.0.2:5000", []string{"1.2.3.4", "203.0.113.9"}, "203.0.113.9"},
		{"empty first field cannot mask a client appended by a trusted proxy", prefixes(t, "10.0.0.0/8"), "10.0.0.2:5000", []string{"", "203.0.113.9"}, "203.0.113.9"},
		{"empty final field is malformed", prefixes(t, "10.0.0.0/8"), "10.0.0.2:5000", []string{"203.0.113.9", ""}, "10.0.0.2"},
		{"a malformed entry falls back to the peer", prefixes(t, "10.0.0.0/8"), "10.0.0.2:5000", []string{"not-an-address"}, "10.0.0.2"},
		{"no header falls back to the peer", prefixes(t, "10.0.0.0/8"), "10.0.0.2:5000", nil, "10.0.0.2"},
		{"IPv6 peer in a trusted range", prefixes(t, "fd00::/8"), "[fd00::2]:5000", []string{"2001:db8::1"}, "2001:db8::1"},
		{"mapped IPv4 matches its range", prefixes(t, "10.0.0.0/8"), "[::ffff:10.0.0.2]:5000", []string{"203.0.113.9"}, "203.0.113.9"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := &server{trustedProxies: tc.trusted}
			request := httptest.NewRequest(http.MethodPost, "/api/v1/hooks/x/y", nil)
			request.RemoteAddr = tc.peer
			for _, line := range tc.header {
				request.Header.Add("X-Forwarded-For", line)
			}
			if got := s.clientAddress(request); got != tc.want {
				t.Fatalf("address %q, want %q", got, tc.want)
			}
		})
	}
}

func TestServiceProxyTrustFollowsOnlyCurrentAddress(t *testing.T) {
	current := netip.MustParseAddr("172.18.0.3")
	lookup := func(_ context.Context, network, host string) ([]netip.Addr, error) {
		if network != "ip" || host != "tunnel." {
			t.Fatalf("unexpected lookup: %s %s", network, host)
		}
		return []netip.Addr{current}, nil
	}
	trusted := appendServiceProxy(context.Background(), nil, "tunnel", lookup)
	if !trustedAddress(trusted, current) || trustedAddress(trusted, netip.MustParseAddr("172.18.0.4")) {
		t.Fatalf("trust is not limited to connector: %v", trusted)
	}
	current = netip.MustParseAddr("172.18.0.5")
	trusted = appendServiceProxy(context.Background(), nil, "tunnel", lookup)
	if !trustedAddress(trusted, current) || trustedAddress(trusted, netip.MustParseAddr("172.18.0.3")) {
		t.Fatalf("trust did not follow connector recreation: %v", trusted)
	}
	trusted = appendServiceProxy(context.Background(), nil, "tunnel", func(context.Context, string, string) ([]netip.Addr, error) {
		return nil, context.DeadlineExceeded
	})
	if len(trusted) != 0 {
		t.Fatalf("failed lookup added trust: %v", trusted)
	}
}

// A proxy written as an IPv4-mapped IPv6 address is the same proxy as its IPv4
// form, so a plain IPv4 peer still matches it.
func TestWebhookClientAddressHonoursAMappedProxyEntry(t *testing.T) {
	trusted, err := config.ParseTrustedProxies("::ffff:10.0.0.2")
	if err != nil {
		t.Fatal(err)
	}
	s := &server{trustedProxies: trusted}
	request := httptest.NewRequest(http.MethodPost, "/api/v1/hooks/x/y", nil)
	request.RemoteAddr = "10.0.0.2:5000"
	request.Header.Set("X-Forwarded-For", "203.0.113.9")
	if got := s.clientAddress(request); got != "203.0.113.9" {
		t.Fatalf("address %q, want the forwarded client", got)
	}
}

// Junk aimed at an endpoint that does not exist costs one in-memory lookup and
// no quota, so the senders of real endpoints behind the same address keep
// theirs.
func TestWebhookQuotaIgnoresUndeclaredEndpoints(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		env.server.webhookLimiter = newRateLimiter(3, time.Minute)
		env.server.plugins = plugins.NewService(env.pool, nil, plugins.WithPlugins(webhookplugins.New()), plugins.WithPublicURL("https://signage.example"))
		if _, err := env.pool.Exec(context.Background(), `INSERT INTO users(id,name,username,password_hash,role,active) VALUES($1,'o','quota-owner','x','owner',TRUE)`, uuid.New()); err != nil {
			t.Fatal(err)
		}
		router := httptest.NewServer(env.server.routes())
		defer router.Close()
		post := func(path string) int {
			t.Helper()
			response, err := router.Client().Post(router.URL+path, "application/json", strings.NewReader("{}"))
			if err != nil {
				t.Fatal(err)
			}
			defer response.Body.Close()
			return response.StatusCode
		}
		for i := 0; i < 20; i++ {
			if got := post("/api/v1/hooks/" + webhookplugins.ID + "/missing"); got != http.StatusNotFound {
				t.Fatalf("undeclared webhook: %d", got)
			}
			if got := post("/api/v1/hooks/no_such_plugin/" + webhookplugins.Doors); got != http.StatusNotFound {
				t.Fatalf("undeclared plugin: %d", got)
			}
		}
		real := "/api/v1/hooks/" + webhookplugins.ID + "/" + webhookplugins.Doors
		for i := 0; i < 3; i++ {
			if got := post(real); got == http.StatusTooManyRequests {
				t.Fatalf("request %d of a real endpoint was limited after junk to missing ones", i+1)
			}
		}
		if got := post(real); got != http.StatusTooManyRequests {
			t.Fatalf("a fourth request to the real endpoint = %d, want 429", got)
		}
	})
}
