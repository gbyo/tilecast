package supervisor

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestClassifyRouteRecognizesCommonFailures(t *testing.T) {
	const id = "5b0b4b0e-3c1f-4f7a-9e3e-2f1d1a0c9b8a"
	cases := map[string]struct {
		result IdentityResult
		err    error
		code   string
	}{
		"ok":                 {result: IdentityResult{Status: 200, Product: "tilecast", InstallationID: id}},
		"access login":       {result: IdentityResult{Status: 302, Location: "https://example.cloudflareaccess.com/cdn-cgi/access/login/signage.example.org"}, code: "cloudflare_access"},
		"challenge":          {result: IdentityResult{Status: 403, Mitigated: "challenge", Server: "cloudflare"}, code: "cloudflare_challenge"},
		"tunnel down":        {result: IdentityResult{Status: 530, Server: "cloudflare"}, code: "tunnel_no_route"},
		"wrong origin":       {result: IdentityResult{Status: 502, Server: "cloudflare"}, code: "tunnel_bad_origin"},
		"waf":                {result: IdentityResult{Status: 403, Server: "cloudflare"}, code: "cloudflare_blocked"},
		"redirect":           {result: IdentityResult{Status: 301, Location: "https://other.example.org/"}, code: "redirected"},
		"other installation": {result: IdentityResult{Status: 200, Product: "tilecast", InstallationID: "00000000-0000-4000-8000-000000000000"}, code: "identity_mismatch"},
		"other site":         {result: IdentityResult{Status: 200}, code: "not_tilecast"},
		"not found":          {result: IdentityResult{Status: 404}, code: "http_status"},
		"untrusted":          {err: x509.UnknownAuthorityError{}, code: "tls_invalid"},
		"timeout":            {err: context.DeadlineExceeded, code: "timeout"},
		"refused":            {err: errors.New("connect: connection refused"), code: "unreachable"},
	}
	for name, test := range cases {
		failure := classifyRoute("https://signage.example.org", test.result, test.err, id)
		switch {
		case test.code == "" && failure != nil:
			t.Errorf("%s: %v", name, failure)
		case test.code != "" && (failure == nil || failure.Code != test.code):
			t.Errorf("%s: got %+v, want %s", name, failure, test.code)
		}
	}
}

func TestRouteChecksRefuseUnsafeTargets(t *testing.T) {
	for _, raw := range []string{"169.254.169.254", "fe80::1", "0.0.0.0", "224.0.0.251", "::"} {
		if !blockedProbeTarget(netip.MustParseAddr(raw), true) {
			t.Errorf("%s is reachable", raw)
		}
	}
	if !blockedProbeTarget(netip.MustParseAddr("127.0.0.1"), false) || blockedProbeTarget(netip.MustParseAddr("127.0.0.1"), true) {
		t.Error("loopback is not limited to checks of this host")
	}
	if blockedProbeTarget(netip.MustParseAddr("192.168.1.10"), false) || blockedProbeTarget(netip.MustParseAddr("198.51.100.7"), false) {
		t.Error("an ordinary address is refused")
	}
}

func TestHostProberSendsNoCredentialsAndFollowsNoRedirect(t *testing.T) {
	var seen *http.Request
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = r
		if r.URL.Path != "/api/v1/system/identity" {
			http.Redirect(w, r, "/", http.StatusFound)
			return
		}
		http.Redirect(w, r, "http://169.254.169.254/latest/meta-data/", http.StatusFound)
	}))
	defer server.Close()
	prober := &hostProber{}
	result, err := prober.Identity(context.Background(), IdentityRequest{Origin: server.URL, AllowLoopback: true})
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != http.StatusFound || !strings.Contains(result.Location, "169.254.169.254") {
		t.Fatalf("result = %+v", result)
	}
	if seen.Header.Get("Authorization") != "" || seen.Header.Get("Cookie") != "" {
		t.Fatal("the probe sent credentials")
	}
	if _, err := prober.Identity(context.Background(), IdentityRequest{Origin: server.URL + "/path"}); err == nil {
		t.Fatal("accepted an origin with a path")
	}
	if _, err := prober.Identity(context.Background(), IdentityRequest{Origin: server.URL}); err == nil || !strings.Contains(err.Error(), "does not connect") {
		t.Fatalf("a DNS route check reached loopback: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if _, err := prober.Identity(ctx, IdentityRequest{Origin: "http://169.254.169.254"}); err == nil {
		t.Fatal("reached a link-local address")
	}
}

func TestHostProberTLSNegotiation(t *testing.T) {
	for _, test := range []struct {
		name    string
		config  *tls.Config
		version uint16
		curve   tls.CurveID
	}{
		{"hybrid", &tls.Config{MinVersion: tls.VersionTLS13}, tls.VersionTLS13, tls.X25519MLKEM768},
		{"classical TLS 1.3", &tls.Config{MinVersion: tls.VersionTLS13, CurvePreferences: []tls.CurveID{tls.X25519}}, tls.VersionTLS13, tls.X25519},
		{"classical TLS 1.2", &tls.Config{MinVersion: tls.VersionTLS12, MaxVersion: tls.VersionTLS12, CurvePreferences: []tls.CurveID{tls.X25519}}, tls.VersionTLS12, tls.X25519},
	} {
		t.Run(test.name, func(t *testing.T) {
			seen := make(chan tls.ConnectionState, 1)
			server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
					t.Error("the probe sent credentials")
				}
				seen <- *r.TLS
				_, _ = w.Write([]byte(`{"data":{"product":"tilecast","installationId":"test-installation"}}`))
			}))
			server.TLS = test.config
			server.StartTLS()
			defer server.Close()
			pool := x509.NewCertPool()
			pool.AddCert(server.Certificate())
			prober := HostProber(func() *x509.CertPool { return pool })
			result, err := prober.Identity(t.Context(), IdentityRequest{Origin: server.URL, AllowLoopback: true})
			if err != nil || result.Product != "tilecast" {
				t.Fatalf("identity = %+v, error = %v", result, err)
			}
			state := <-seen
			if state.Version != test.version || state.CurveID != test.curve {
				t.Fatalf("negotiated %s with %s; want %s with %s", tls.VersionName(state.Version), state.CurveID, tls.VersionName(test.version), test.curve)
			}
			// Neither hybrid nor classical compatibility permits bypassing trust.
			untrusted := HostProber(x509.NewCertPool)
			_, err = untrusted.Identity(t.Context(), IdentityRequest{Origin: server.URL, AllowLoopback: true})
			var unknownAuthority x509.UnknownAuthorityError
			if !errors.As(err, &unknownAuthority) {
				t.Fatalf("untrusted certificate: want unknown authority, got %v", err)
			}
		})
	}
}

func TestHostProberResolvesLocalNameWithoutChangingHost(t *testing.T) {
	seenHost := make(chan string, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenHost <- r.Host
		_, _ = w.Write([]byte(`{"data":{"product":"tilecast","installationId":"test-installation"}}`))
	}))
	defer server.Close()
	_, port, err := net.SplitHostPort(server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	prober := &hostProber{
		lookupLocal: func(_ context.Context, host string) ([]netip.Addr, error) {
			if host != "signage.local" {
				t.Errorf("resolved %s", host)
			}
			return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
		},
	}
	origin := "http://signage.local:" + port
	result, err := prober.Identity(context.Background(), IdentityRequest{Origin: origin, AllowLoopback: true})
	if err != nil || result.Product != "tilecast" || result.InstallationID != "test-installation" {
		t.Fatalf("identity = %+v, error = %v", result, err)
	}
	if host := <-seenHost; host != "signage.local:"+port {
		t.Fatalf("Host = %q", host)
	}
	if _, err := prober.Identity(context.Background(), IdentityRequest{Origin: origin}); err == nil || !strings.Contains(err.Error(), "does not connect") {
		t.Fatalf("resolved loopback bypassed route restrictions: %v", err)
	}
	prober.lookupLocal = func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("169.254.169.254")}, nil
	}
	if _, err := prober.Identity(context.Background(), IdentityRequest{Origin: origin}); err == nil || !strings.Contains(err.Error(), "does not connect") {
		t.Fatalf("resolved link-local bypassed route restrictions: %v", err)
	}
}

func TestParseNSSAddresses(t *testing.T) {
	output := "192.168.1.10 STREAM signage.local\n192.168.1.10 DGRAM\nfd00::10 STREAM\n::ffff:192.168.1.10 RAW\ninvalid\n"
	want := []netip.Addr{netip.MustParseAddr("192.168.1.10"), netip.MustParseAddr("fd00::10")}
	if got := parseNSSAddresses(output); !slices.Equal(got, want) {
		t.Fatalf("addresses = %v, want %v", got, want)
	}
}

func TestPortTakenCoversWildcards(t *testing.T) {
	listeners := []netip.AddrPort{netip.MustParseAddrPort("0.0.0.0:80"), netip.MustParseAddrPort("[::]:443"), netip.MustParseAddrPort("192.168.1.10:8080")}
	for _, test := range []struct {
		address string
		port    int
		taken   bool
	}{
		{"192.168.1.10", 80, true}, {"192.168.1.10", 443, true}, {"fd00::10", 443, true},
		{"192.168.1.10", 8080, true}, {"192.168.1.11", 8080, false}, {"fd00::10", 80, false},
	} {
		if got := portTaken(listeners, netip.MustParseAddr(test.address), test.port); got != test.taken {
			t.Errorf("%s:%d taken = %v", test.address, test.port, got)
		}
	}
}
