package httpapi

import (
	"errors"
	"html"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
)

// Public plugin links (docs/plugin-api-v3.md, "Public links").
//
// GET /api/v1/links/{code} takes no credential and runs no plugin code. It
// answers 303 to the target the host stored with the code, so a request
// cannot choose where it goes. The host keeps a client address in memory
// only, to apply the rate limit and to count one scan for each address,
// code, and 10 minutes. It stores no address, user agent, or referrer.
const (
	linkAddressLimit = 60
	linkCodeLimit    = 600
	linkScanWindow   = 10 * time.Minute
)

func (s *server) openPluginLink(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	code := chi.URLParam(r, "code")
	if !plugins.IsLinkCode(code) {
		s.linkNotFound(w, r)
		return
	}
	now := time.Now()
	client := s.webhookClientAddress(r)
	if (s.linkAddressLimiter != nil && !s.linkAddressLimiter.allow(client, now)) ||
		(s.linkCodeLimiter != nil && !s.linkCodeLimiter.allow(code, now)) {
		w.Header().Set("Retry-After", "60")
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte("Too many requests. Try again in a minute.\n"))
		return
	}
	count := s.linkScans == nil || s.linkScans.allow(code+"\x00"+client, now)
	link, err := s.plugins.ResolveLink(r.Context(), code, count)
	if errors.Is(err, plugins.ErrLinkNotFound) {
		s.linkNotFound(w, r)
		return
	}
	if err != nil {
		s.logger.Error("plugin link failed", "error", err)
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte("This link is not available now. Try again later.\n"))
		return
	}
	w.Header().Set("Location", link.Target)
	w.WriteHeader(http.StatusSeeOther)
}

// linkNotFound answers an unknown, expired, or deleted code with a page
// that names the installation and nothing else.
func (s *server) linkNotFound(w http.ResponseWriter, r *http.Request) {
	name := "Tilecast"
	if identity, err := s.devices.Identity(r.Context()); err == nil && identity.OrganizationName != "" {
		name = identity.OrganizationName
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
	w.WriteHeader(http.StatusNotFound)
	escaped := html.EscapeString(name)
	_, _ = w.Write([]byte(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>` +
		escaped + `</title><style>body{font-family:system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;text-align:center;padding:1.5rem}h1{font-size:1.5rem;font-weight:600}p{color:#555}</style></head><body><main><h1>` +
		escaped + `</h1><p>This link has expired or is no longer available.</p></main></body></html>`))
}

func (s *server) listPluginLinks(w http.ResponseWriter, r *http.Request) {
	links, err := s.plugins.ListLinksPage(r.Context(), chi.URLParam(r, "pluginId"), r.URL.Query().Get("kind"), r.URL.Query().Get("cursor"))
	if err != nil {
		s.writePluginError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": links})
}

func (s *server) deletePluginLink(w http.ResponseWriter, r *http.Request) {
	userID, ok := s.actingUser(w, r)
	if !ok {
		return
	}
	if err := s.plugins.DeleteLink(r.Context(), chi.URLParam(r, "pluginId"), chi.URLParam(r, "code"), userID); err != nil {
		s.writePluginError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type linkOriginRequest struct {
	Origin string `json:"origin"`
}

func (s *server) approvePluginLinkOrigin(w http.ResponseWriter, r *http.Request) {
	userID, ok := s.actingUser(w, r)
	if !ok {
		return
	}
	var body linkOriginRequest
	if err := decodeJSONLimit(w, r, &body, 4<<10); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", "The request body is not valid JSON for this operation.")
		return
	}
	origin, err := s.plugins.ApproveLinkOrigin(r.Context(), chi.URLParam(r, "pluginId"), chi.URLParam(r, "kind"), body.Origin, userID)
	if err != nil {
		s.writePluginError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": origin})
}

func (s *server) revokePluginLinkOrigin(w http.ResponseWriter, r *http.Request) {
	userID, ok := s.actingUser(w, r)
	if !ok {
		return
	}
	// An origin is not a secret, so it may be in the query.
	if err := s.plugins.RevokeLinkOrigin(r.Context(), chi.URLParam(r, "pluginId"), chi.URLParam(r, "kind"), r.URL.Query().Get("origin"), userID); err != nil {
		s.writePluginError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
