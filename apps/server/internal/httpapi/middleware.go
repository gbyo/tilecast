package httpapi

import (
	"log/slog"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/go-chi/chi/v5/middleware"
	"github.com/tilecast/tilecast/apps/server/internal/audit"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
)

// Studio normally frames only same-origin content. The YouTube Widget preview is
// the one built-in cross-origin frame path, and may use either the server's
// youtube.com compatibility URL or the shared privacy-enhanced nocookie URL.
// Keep these origins explicit instead of opening frame-src to arbitrary HTTPS.
const dashboardContentSecurityPolicy = "default-src 'self'; script-src 'self' https://static.cloudflareinsights.com/beacon.min.js; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://images.unsplash.com; connect-src 'self' https://setup.tilecast.org/v2/rendezvous; worker-src 'self'; frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"

// 180 days.
const strictTransportSecurity = "max-age=15552000"

func (s *server) securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy", dashboardContentSecurityPolicy)
		w.Header().Set("Referrer-Policy", "same-origin")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		// Secure cookies mean the installation is reached over HTTPS. Browsers
		// ignore this header on plain HTTP. It names this host only, because
		// other hosts of the same domain are not Tilecast's to decide.
		if s.secureCookies {
			w.Header().Set("Strict-Transport-Security", strictTransportSecurity)
		}
		next.ServeHTTP(w, r)
	})
}

func (s *server) requestLog(next http.Handler) http.Handler {
	next = s.activityRoutes(s.loginBackgroundRoutes(s.previewRoutes(next)))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		wrapped := middleware.NewWrapResponseWriter(w, r.ProtoMajor)
		next.ServeHTTP(wrapped, r)
		s.logger.Log(r.Context(), slog.LevelInfo, "HTTP request",
			"method", r.Method,
			"path", r.URL.Path,
			"status", wrapped.Status(),
			"duration_ms", time.Since(start).Milliseconds(),
			"request_id", middleware.GetReqID(r.Context()),
		)
	})
}

type rateEntry struct {
	count   int
	resetAt time.Time
}

type rateLimiter struct {
	mu          sync.Mutex
	entries     map[string]rateEntry
	limit       int
	duration    time.Duration
	lastCleanup time.Time
}

func newRateLimiter(limit int, duration time.Duration) *rateLimiter {
	return &rateLimiter{entries: make(map[string]rateEntry), limit: limit, duration: duration}
}

func (r *rateLimiter) allow(key string, now time.Time) bool {
	_, ok := r.take(key, now)
	return ok
}

// take counts one request and returns the window it was counted in, which
// refund needs.
func (r *rateLimiter) take(key string, now time.Time) (time.Time, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.lastCleanup.IsZero() || !now.Before(r.lastCleanup.Add(r.duration)) {
		for entryKey, entry := range r.entries {
			if !now.Before(entry.resetAt) {
				delete(r.entries, entryKey)
			}
		}
		r.lastCleanup = now
	}
	entry, ok := r.entries[key]
	if !ok || !now.Before(entry.resetAt) {
		resetAt := now.Add(r.duration)
		r.entries[key] = rateEntry{count: 1, resetAt: resetAt}
		return resetAt, true
	}
	if entry.count >= r.limit {
		return entry.resetAt, false
	}
	entry.count++
	r.entries[key] = entry
	return entry.resetAt, true
}

// refund returns one request to the window that take counted it in. A later
// window is left alone.
func (r *rateLimiter) refund(key string, window time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	entry, ok := r.entries[key]
	if !ok || !entry.resetAt.Equal(window) || entry.count == 0 {
		return
	}
	entry.count--
	r.entries[key] = entry
}

// authRateLimit limits unsuccessful authentication requests. A request holds a
// place in the authLimiter window while it runs, so parallel guesses cannot
// pass the limit, and gives the place back when it succeeds. Many people who
// sign in from one address therefore do not use up each other's attempts.
// authRequestLimiter also bounds all requests, successful ones included.
func (s *server) authRateLimit(next http.Handler) http.Handler {
	limited := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := s.clientAddress(r)
		window, ok := s.authLimiter.take(key, time.Now())
		if !ok {
			writeRateLimited(w, s.authLimiter)
			return
		}
		recorder := middleware.NewWrapResponseWriter(w, r.ProtoMajor)
		next.ServeHTTP(recorder, r)
		if status := recorder.Status(); status >= http.StatusOK && status < http.StatusBadRequest {
			s.authLimiter.refund(key, window)
		}
	})
	if s.authRequestLimiter == nil {
		return limited
	}
	return s.rateLimit(s.authRequestLimiter, false, limited)
}

func (s *server) pairingRateLimit(next http.Handler) http.Handler {
	return s.rateLimit(s.pairingLimiter, false, next)
}

func (s *server) installRateLimit(next http.Handler) http.Handler {
	return s.rateLimit(s.installLimiter, false, next)
}

func (s *server) codeRateLimit(next http.Handler) http.Handler {
	return s.rateLimit(s.codeLimiter, true, next)
}

func (s *server) operationsRateLimit(next http.Handler) http.Handler {
	return s.rateLimit(s.operationsLimiter, true, next)
}

func (s *server) rateLimit(limiter *rateLimiter, includeUser bool, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Behind a configured proxy each client gets its own count, so one
		// visitor cannot use up the limit for the whole installation.
		key := s.clientAddress(r)
		if includeUser {
			if principal, ok := principalOf(r); ok {
				key += ":" + principal.User.ID.String()
			}
		}
		if !limiter.allow(key, time.Now()) {
			writeRateLimited(w, limiter)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func writeRateLimited(w http.ResponseWriter, limiter *rateLimiter) {
	retryAfter := int(limiter.duration / time.Second)
	if limiter.duration%time.Second != 0 {
		retryAfter++
	}
	w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
	writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many authentication attempts. Try again later.")
}

// withAuditContext records the calling surface and request ID for the
// shared audit path. requireUser already names the surface for every
// credential it accepts, so this only fills narrow gaps: an unset surface
// on a session request is Studio, and a Studio surface on a grant
// credential is corrected to the grant's own. An unset surface on a
// non-session request is left unset so Record fails loudly instead of
// misattributing the row.
func (s *server) withAuditContext(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		switch audit.SurfaceFrom(ctx) {
		case "":
			if principal, ok := principalOf(r); ok && principal.CredentialKind == auth.CredentialKindSession {
				ctx = audit.WithSurface(ctx, audit.SurfaceStudio)
			}
		case audit.SurfaceStudio:
			if principal, ok := principalOf(r); ok && principal.CredentialKind == auth.CredentialKindGrant {
				ctx = audit.WithSurface(ctx, auditSurfaceForGrant(grantKindOf(principal), principal.ClientID))
			}
		}
		ctx = audit.WithRequest(ctx, middleware.GetReqID(ctx))
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}
