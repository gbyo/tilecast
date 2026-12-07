package httpapi

import (
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"
)

func TestSecurityHeadersContentSecurityPolicy(t *testing.T) {
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/", nil)
	handler := (&server{}).securityHeaders(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))

	handler.ServeHTTP(recorder, request)
	policy := recorder.Header().Get("Content-Security-Policy")
	if policy != dashboardContentSecurityPolicy {
		t.Fatalf("unexpected content security policy: %q", policy)
	}
	if strings.Contains(policy, "script-src 'self' 'unsafe-inline'") {
		t.Fatal("script-src must not allow unsafe inline scripts")
	}
	if !strings.Contains(policy, "connect-src 'self'") {
		t.Fatal("connect-src must allow same-origin map requests")
	}
	if strings.Contains(policy, "tiles.openfreemap.org") {
		t.Fatal("the browser must not connect directly to OpenFreeMap")
	}
	if !strings.Contains(policy, "img-src 'self' data: blob: https://images.unsplash.com") {
		t.Fatal("img-src must allow same-origin MapLibre resources and approved dashboard images")
	}
	if !strings.Contains(policy, "worker-src 'self'") {
		t.Fatal("worker-src must allow the same-origin bundled MapLibre worker")
	}
	frameSrc := ""
	for _, directive := range strings.Split(policy, ";") {
		if strings.HasPrefix(strings.TrimSpace(directive), "frame-src ") {
			frameSrc = strings.TrimSpace(directive)
		}
	}
	if frameSrc != "frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com" {
		t.Fatalf("frame-src must allow only the built-in YouTube preview origins: %q", frameSrc)
	}
	if !strings.Contains(policy, "connect-src 'self' https://setup.tilecast.org/v2/rendezvous;") {
		t.Fatal("connect-src must remain scoped to explicit trusted origins")
	}
}

func TestRateLimiter(t *testing.T) {
	limiter := newRateLimiter(2, time.Minute)
	now := time.Now()
	if !limiter.allow("client", now) || !limiter.allow("client", now) {
		t.Fatal("expected first two requests to pass")
	}
	if limiter.allow("client", now) {
		t.Fatal("expected third request to be limited")
	}
	if !limiter.allow("client", now.Add(2*time.Minute)) {
		t.Fatal("expected request after reset to pass")
	}
	if !limiter.allow("client", now.Add(2*time.Minute)) {
		t.Fatal("expected second request after reset to pass")
	}
	if limiter.allow("client", now.Add(2*time.Minute)) {
		t.Fatal("expected limit to apply to the new window")
	}

	boundary := newRateLimiter(1, time.Minute)
	if !boundary.allow("exact", now) || !boundary.allow("exact", now.Add(time.Minute)) {
		t.Fatal("expected an exact expiry boundary to start a new window")
	}

	cleanup := newRateLimiter(1, time.Minute)
	cleanup.allow("expired", now)
	cleanup.allow("expired-too", now)
	cleanup.allow("fresh", now.Add(time.Minute))
	if len(cleanup.entries) != 1 {
		t.Fatalf("expected expired entries to be evicted, got %d", len(cleanup.entries))
	}
}

// Behind a trusted proxy, sign-in attempts from one visitor do not use up the
// limit of another. Without a trusted proxy a forwarded header changes nothing.
func TestRateLimitCountsEachClientBehindATrustedProxy(t *testing.T) {
	for _, tc := range []struct {
		name    string
		trusted []string
		want    []int
	}{
		{"trusted proxy", []string{"10.0.0.0/8"}, []int{http.StatusNoContent, http.StatusNoContent, http.StatusTooManyRequests}},
		{"no trusted proxy", nil, []int{http.StatusNoContent, http.StatusTooManyRequests, http.StatusTooManyRequests}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := &server{}
			for _, value := range tc.trusted {
				s.trustedProxies = append(s.trustedProxies, netip.MustParsePrefix(value))
			}
			handler := s.rateLimit(newRateLimiter(1, time.Minute), false, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(http.StatusNoContent)
			}))
			for i, forwarded := range []string{"203.0.113.9", "198.51.100.4", "203.0.113.9"} {
				r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", nil)
				r.RemoteAddr = "10.0.0.2:5000"
				r.Header.Set("X-Forwarded-For", forwarded)
				w := httptest.NewRecorder()
				handler.ServeHTTP(w, r)
				if w.Code != tc.want[i] {
					t.Fatalf("request %d from %s = %d, want %d", i, forwarded, w.Code, tc.want[i])
				}
			}
		})
	}
}
