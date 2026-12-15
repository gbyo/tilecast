package httpapi

import (
	"context"
	"net"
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
	client := s.clientAddress(r)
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

// clientAddress is the address a rate-limited request is counted under.
// The peer of the connection is the address unless it is a configured trusted
// proxy; then the client is the nearest address in X-Forwarded-For that is
// not itself a trusted proxy. A malformed or exhausted header falls back to
// the peer, so a sender can choose its own count only if it already speaks
// for a trusted proxy.
func (s *server) clientAddress(r *http.Request) string {
	peer := remoteIP(r.RemoteAddr)
	if len(r.Header.Values("X-Forwarded-For")) == 0 {
		return peer
	}
	trusted := s.trustedProxies
	if s.trustedProxyService != "" {
		trusted = appendServiceProxy(r.Context(), trusted, s.trustedProxyService, net.DefaultResolver.LookupNetIP)
	}
	if addr, err := netip.ParseAddr(peer); err != nil || !trustedAddress(trusted, addr) {
		return peer
	}
	forwarded := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
	for i := len(forwarded) - 1; i >= 0; i-- {
		addr, err := netip.ParseAddr(strings.TrimSpace(forwarded[i]))
		if err != nil {
			return peer
		}
		if !trustedAddress(trusted, addr) {
			return addr.Unmap().String()
		}
	}
	return peer
}

// Resolve the bundled service on every forwarded request so a connector
// recreation cannot leave trust attached to an address Docker has reused.
// The trailing dot prevents resolver search domains from expanding the
// internal service label; a failed lookup adds no trust.
func appendServiceProxy(ctx context.Context, trusted []netip.Prefix, service string, lookup func(context.Context, string, string) ([]netip.Addr, error)) []netip.Prefix {
	ctx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	addresses, err := lookup(ctx, "ip", service+".")
	if err != nil {
		return trusted
	}
	result := append([]netip.Prefix(nil), trusted...)
	for _, address := range addresses {
		address = address.Unmap()
		if address.IsValid() {
			result = append(result, netip.PrefixFrom(address, address.BitLen()))
		}
	}
	return result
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
