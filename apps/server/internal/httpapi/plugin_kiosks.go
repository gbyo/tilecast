package httpapi

import (
	"context"
	"crypto/subtle"
	"errors"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/audit"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// Plugin kiosks (docs/plugin-api-v3.md, "Kiosks").
//
// A kiosk credential is a fifth authentication boundary. It lives in its own
// cookie, reaches only POST /kiosk/sign-out, GET /kiosk/session, and the
// AccessKiosk routes of its own plugin below /api/v1/kiosk, and only with
// the kiosk's capabilities. A dashboard session is never accepted there,
// and the kiosk cookie is never read anywhere else.

const kioskCookieName = "tilecast_kiosk"

type kioskContextKey struct{}

func kioskFrom(ctx context.Context) (plugins.KioskIdentity, bool) {
	identity, ok := ctx.Value(kioskContextKey{}).(plugins.KioskIdentity)
	return identity, ok
}

// requireKiosk authenticates the kiosk cookie, and the kiosk CSRF token on
// unsafe requests.
func (s *server) requireKiosk(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		cookie, err := r.Cookie(kioskCookieName)
		if err != nil || s.plugins == nil {
			writeError(w, http.StatusUnauthorized, "kiosk_not_enrolled", "This device is not an enrolled kiosk.")
			return
		}
		identity, err := s.plugins.AuthenticateKiosk(r.Context(), cookie.Value)
		if errors.Is(err, plugins.ErrKioskCredential) {
			s.clearKioskCookie(w)
			writeError(w, http.StatusUnauthorized, "kiosk_not_enrolled", "This device is not an enrolled kiosk.")
			return
		}
		if err != nil {
			s.internalError(w, r, err)
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			provided := r.Header.Get("X-CSRF-Token")
			if len(provided) != len(identity.CSRFToken) || subtle.ConstantTimeCompare([]byte(provided), []byte(identity.CSRFToken)) != 1 {
				writeError(w, http.StatusForbidden, "csrf_failed", "The request could not be verified.")
				return
			}
		}
		ctx := context.WithValue(r.Context(), kioskContextKey{}, identity)
		ctx = audit.WithSurface(ctx, audit.SurfaceKiosk)
		ctx = audit.WithClient(ctx, "kiosk:"+identity.ID.String(), identity.Name)
		ctx = audit.WithRequest(ctx, middleware.GetReqID(ctx))
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (s *server) setKioskCookie(w http.ResponseWriter, value string, expires time.Time) {
	http.SetCookie(w, &http.Cookie{Name: kioskCookieName, Value: value, Path: "/", Expires: expires,
		HttpOnly: true, Secure: s.secureCookies, SameSite: http.SameSiteStrictMode})
}

func (s *server) clearKioskCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{Name: kioskCookieName, Value: "", Path: "/", MaxAge: -1,
		HttpOnly: true, Secure: s.secureCookies, SameSite: http.SameSiteStrictMode})
}

// kioskView is what the kiosk shell reads about itself.
type kioskView struct {
	ID           uuid.UUID  `json:"id"`
	Name         string     `json:"name"`
	PluginID     string     `json:"pluginId"`
	PageID       string     `json:"pageId"`
	Route        string     `json:"route"`
	InstanceID   *uuid.UUID `json:"instanceId,omitempty"`
	Capabilities []string   `json:"capabilities"`
	CSRFToken    string     `json:"csrfToken"`
	ExpiresAt    time.Time  `json:"expiresAt"`
}

func viewOfKiosk(identity plugins.KioskIdentity) kioskView {
	return kioskView{ID: identity.ID, Name: identity.Name, PluginID: identity.PluginID, PageID: identity.PageID, Route: identity.Route,
		InstanceID: identity.InstanceID, Capabilities: identity.Capabilities, CSRFToken: identity.CSRFToken, ExpiresAt: identity.ExpiresAt}
}

type kioskEnrollRequest struct {
	Code string `json:"code"`
}

func (s *server) enrollKiosk(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var body kioskEnrollRequest
	if err := decodeJSONLimit(w, r, &body, 1<<10); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", "The request body is not valid JSON for this operation.")
		return
	}
	if s.plugins == nil {
		writeError(w, http.StatusBadRequest, "invalid_kiosk_code", "The code is not valid. Ask for a new code.")
		return
	}
	session, err := s.plugins.EnrollKiosk(r.Context(), body.Code)
	if errors.Is(err, plugins.ErrKioskEnrollment) {
		writeError(w, http.StatusBadRequest, "invalid_kiosk_code", "The code is not valid. Ask for a new code.")
		return
	}
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	s.setKioskCookie(w, session.Credential, session.Identity.ExpiresAt)
	writeJSON(w, http.StatusOK, map[string]any{"data": viewOfKiosk(session.Identity)})
}

func (s *server) kioskSession(w http.ResponseWriter, r *http.Request) {
	identity, _ := kioskFrom(r.Context())
	writeJSON(w, http.StatusOK, map[string]any{"data": viewOfKiosk(identity)})
}

func (s *server) kioskSignOut(w http.ResponseWriter, r *http.Request) {
	// Signing out only forgets the cookie on this device; the kiosk stays
	// enrolled until an operator renews its code or revokes it.
	s.clearKioskCookie(w)
	w.WriteHeader(http.StatusNoContent)
}

// kioskPluginHandler serves an AccessKiosk route to a kiosk of the same
// plugin that holds the route's capability.
func (s *server) kioskPluginHandler(route plugins.Route) http.Handler {
	key := string(route.Capability)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		identity, ok := kioskFrom(r.Context())
		if !ok || identity.PluginID != route.PluginID || !containsString(identity.Capabilities, key) {
			writeError(w, http.StatusForbidden, "forbidden", "This kiosk cannot do that.")
			return
		}
		ctx := plugin.WithPrincipal(r.Context(), plugin.Principal{UserID: identity.CreatedBy, Capabilities: identity.Capabilities,
			Kiosk: &plugin.KioskPrincipal{ID: identity.ID, Name: identity.Name, Page: identity.PageID, InstanceID: identity.InstanceID}})
		if err := route.Handler(w, r.WithContext(ctx)); err != nil {
			s.writePluginError(w, r, err)
		}
	})
}

func containsString(values []string, value string) bool {
	for _, candidate := range values {
		if candidate == value {
			return true
		}
	}
	return false
}

// ------------------------------------------------------------------ Studio

func (s *server) listKiosks(w http.ResponseWriter, r *http.Request) {
	kiosks, err := s.plugins.ListKiosks(r.Context())
	if err != nil {
		s.writePluginError(w, r, err)
		return
	}
	pages, err := s.plugins.KioskPages(r.Context())
	if err != nil {
		s.writePluginError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"kiosks": kiosks, "pages": pages, "enrollUrl": s.kioskEnrollURL()}})
}

// kioskEnrollURL is the address Studio shows with an enrollment code. It is
// empty when the installation has no public URL; Studio then names the path.
func (s *server) kioskEnrollURL() string {
	if s.publicURL == "" {
		return ""
	}
	return trimTrailingSlash(s.publicURL) + "/kiosk/enroll"
}

func trimTrailingSlash(value string) string {
	for len(value) > 0 && value[len(value)-1] == '/' {
		value = value[:len(value)-1]
	}
	return value
}

func (s *server) createKiosk(w http.ResponseWriter, r *http.Request) {
	userID, ok := s.actingUser(w, r)
	if !ok {
		return
	}
	var body plugins.KioskInput
	if err := decodeJSONLimit(w, r, &body, 8<<10); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", "The request body is not valid JSON for this operation.")
		return
	}
	enrollment, err := s.plugins.CreateKiosk(r.Context(), body, userID)
	if err != nil {
		s.writePluginError(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusCreated, map[string]any{"data": enrollment})
}

func (s *server) renewKioskEnrollment(w http.ResponseWriter, r *http.Request) {
	userID, ok := s.actingUser(w, r)
	if !ok {
		return
	}
	id, err := uuid.Parse(chi.URLParam(r, "kioskId"))
	if err != nil {
		s.writePluginError(w, r, plugins.ErrKioskNotFound)
		return
	}
	enrollment, err := s.plugins.RenewKioskEnrollment(r.Context(), id, userID)
	if err != nil {
		s.writePluginError(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"data": enrollment})
}

func (s *server) revokeKiosk(w http.ResponseWriter, r *http.Request) {
	userID, ok := s.actingUser(w, r)
	if !ok {
		return
	}
	id, err := uuid.Parse(chi.URLParam(r, "kioskId"))
	if err != nil {
		s.writePluginError(w, r, plugins.ErrKioskNotFound)
		return
	}
	kiosk, err := s.plugins.RevokeKiosk(r.Context(), id, userID)
	if err != nil {
		s.writePluginError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": kiosk})
}
