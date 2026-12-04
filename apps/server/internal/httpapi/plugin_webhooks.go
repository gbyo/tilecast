package httpapi

import (
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
)

// Inbound plugin webhooks (docs/plugin-webhooks.md).
//
// POST /api/v1/hooks/{pluginId}/{webhookId} is a fourth authentication
// boundary, next to the dashboard cookie, the device credential, and
// integration tokens. It takes no session and no CSRF token: the plugin
// host authenticates each request in the webhook's declared mode. The
// handler counts a request under the address of its own connection, or, for
// a connection from a configured trusted proxy, under the client address that
// proxy reports. It never reads a proxy header from any other peer, and the
// host never derives the endpoint address from the request.
//
// The token and state routes below /plugins/{pluginId}/webhooks are Studio
// routes: reading needs plugins.use, and creating or revoking a token needs
// plugins.manage.

// webhookAddressLimit bounds requests to each declared webhook from one
// directly connected address before any database work. A provider that
// sends a burst larger than this retries.
const (
	webhookAddressLimit  = 600
	webhookAddressWindow = time.Minute
)

func (s *server) receivePluginWebhook(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	pluginID, webhookID := chi.URLParam(r, "pluginId"), chi.URLParam(r, "webhookId")
	if !s.plugins.HasWebhookEndpoint(pluginID, webhookID) {
		writeError(w, http.StatusNotFound, "not_found", "The webhook was not found.")
		return
	}
	// Only a request for a declared webhook counts against the address, so
	// junk aimed at addresses that name nothing cannot use up the quota that
	// the real senders behind the same proxy share.
	client := s.webhookClientAddress(r)
	if s.webhookLimiter != nil && !s.webhookLimiter.allow(pluginID+"/"+webhookID+"/"+client, time.Now()) {
		w.Header().Set("Retry-After", strconv.Itoa(int(webhookAddressWindow/time.Second)))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many webhook requests. Try again later.")
		return
	}
	response := s.plugins.ReceiveWebhook(r.Context(), plugins.WebhookRequest{
		PluginID: pluginID, WebhookID: webhookID,
		Method: r.Method, Header: r.Header, Query: r.URL.Query(),
		ContentLength: r.ContentLength, Body: r.Body, RemoteAddr: client,
	})
	if response.Allow != "" {
		w.Header().Set("Allow", response.Allow)
	}
	if response.RetryAfter > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(response.RetryAfter))
	}
	switch {
	case response.Handshake != nil:
		// The handshake value is the only text the host echoes. It is never
		// HTML and never cached.
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.WriteHeader(response.Status)
		_, _ = w.Write(response.Handshake)
	case response.Code != "":
		writeError(w, response.Status, response.Code, response.Message)
	default:
		w.WriteHeader(response.Status)
	}
}

// webhookClientAddress is the address a webhook request is counted under.
// The peer of the connection is the address unless it is a configured trusted
// proxy; then the client is the nearest address in X-Forwarded-For that is
// not itself a trusted proxy. A malformed or exhausted header falls back to
// the peer, so a sender can choose its own count only if it already speaks
// for a trusted proxy.
func (s *server) webhookClientAddress(r *http.Request) string {
	peer := remoteIP(r.RemoteAddr)
	if len(s.trustedProxies) == 0 {
		return peer
	}
	if addr, err := netip.ParseAddr(peer); err != nil || !trustedAddress(s.trustedProxies, addr) {
		return peer
	}
	forwarded := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
	for i := len(forwarded) - 1; i >= 0; i-- {
		addr, err := netip.ParseAddr(strings.TrimSpace(forwarded[i]))
		if err != nil {
			return peer
		}
		if !trustedAddress(s.trustedProxies, addr) {
			return addr.Unmap().String()
		}
	}
	return peer
}

func trustedAddress(trusted []netip.Prefix, addr netip.Addr) bool {
	addr = addr.Unmap()
	for _, prefix := range trusted {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}

func (s *server) listPluginWebhooks(w http.ResponseWriter, r *http.Request) {
	items, err := s.plugins.Webhooks(r.Context(), chi.URLParam(r, "pluginId"))
	if err != nil {
		s.writePluginError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": items})
}

type webhookTokenRequest struct {
	Name string `json:"name"`
}

func (s *server) createPluginWebhookToken(w http.ResponseWriter, r *http.Request) {
	userID, ok := s.actingUser(w, r)
	if !ok {
		return
	}
	var body webhookTokenRequest
	if err := decodeJSONLimit(w, r, &body, 4<<10); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json", "The request body is not valid JSON for this operation.")
		return
	}
	token, err := s.plugins.CreateWebhookToken(r.Context(), chi.URLParam(r, "pluginId"), chi.URLParam(r, "webhookId"), body.Name, userID)
	if err != nil {
		s.writePluginError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"data": token})
}

func (s *server) revokePluginWebhookToken(w http.ResponseWriter, r *http.Request) {
	userID, ok := s.actingUser(w, r)
	if !ok {
		return
	}
	id, err := uuid.Parse(chi.URLParam(r, "tokenId"))
	if err != nil {
		writeError(w, http.StatusNotFound, "plugin_webhook_token_not_found", "The active webhook token was not found.")
		return
	}
	token, err := s.plugins.RevokeWebhookToken(r.Context(), chi.URLParam(r, "pluginId"), chi.URLParam(r, "webhookId"), id, userID)
	if err != nil {
		s.writePluginError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": token})
}

func (s *server) enablePublicPluginWebhook(w http.ResponseWriter, r *http.Request) {
	s.setPublicPluginWebhook(w, r, true)
}

func (s *server) disablePublicPluginWebhook(w http.ResponseWriter, r *http.Request) {
	s.setPublicPluginWebhook(w, r, false)
}

func (s *server) setPublicPluginWebhook(w http.ResponseWriter, r *http.Request, enabled bool) {
	userID, ok := s.actingUser(w, r)
	if !ok {
		return
	}
	state, err := s.plugins.SetPublicWebhook(r.Context(), chi.URLParam(r, "pluginId"), chi.URLParam(r, "webhookId"), enabled, userID)
	if err != nil {
		s.writePluginError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": state})
}
