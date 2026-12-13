package httpapi

import (
	"errors"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/tilecast/tilecast/apps/server/internal/managed"
)

// Automatic Cloudflare setup routes. The Supervisor calls Cloudflare and
// owns the operation. The Server admits only an Owner with CSRF, accepts an
// API token only from a secure browser context, never returns or records
// the token, and adds the passkey consequences of the new address.

// secureCredentialOrigin reports whether the browser sent the request from
// HTTPS or from a loopback address on the host or through an SSH tunnel.
// An API token typed into Studio over plain LAN HTTP could be read by
// anyone on the network, so the Server refuses it.
func secureCredentialOrigin(r *http.Request) bool {
	if r.Header.Get("Sec-Fetch-Site") == "cross-site" {
		return false
	}
	parsed, err := url.Parse(r.Header.Get("Origin"))
	if err != nil || parsed.Host == "" {
		return false
	}
	switch strings.ToLower(parsed.Scheme) {
	case "https":
		return true
	case "http":
		host := strings.ToLower(parsed.Hostname())
		if host == "localhost" {
			return true
		}
		address := net.ParseIP(host)
		return address != nil && address.IsLoopback()
	}
	return false
}

type cloudflareAuthorizeRequest struct {
	Token string `json:"token"`
}

func (s *server) authorizeManagedCloudflare(w http.ResponseWriter, r *http.Request) {
	if !secureCredentialOrigin(r) {
		writeError(w, http.StatusForbidden, "insecure_transport", "Open Studio over HTTPS, on the host, or through an SSH tunnel to enter a Cloudflare API token. You can also run tilecast-admin network cloudflare authorize on the host.")
		return
	}
	var body cloudflareAuthorizeRequest
	if err := decodeJSONLimit(w, r, &body, 4<<10); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", "token is required.")
		return
	}
	token := strings.TrimSpace(body.Token)
	if !managed.ValidCloudflareToken(token) {
		writeError(w, http.StatusUnprocessableEntity, "cloudflare_token_format", "Paste the API token that Cloudflare showed when you created it.")
		return
	}
	authorization, err := s.managedLink.AuthorizeCloudflare(r.Context(), token, actorFor(r))
	metadata := map[string]any{}
	if err == nil {
		metadata = map[string]any{"kind": authorization.Kind, "zones": len(authorization.Zones), "authorizationId": authorization.ID}
	}
	s.recordNetworkOperation(r, "system.managed.cloudflare_authorized", metadata, err)
	if err != nil {
		s.writeManagedCloudflareError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": authorizationView(authorization)})
}

func authorizationView(authorization managed.CloudflareAuthorization) managed.CloudflareAuthorization {
	if authorization.Zones == nil {
		authorization.Zones = []managed.CloudflareZone{}
	}
	return authorization
}

func (s *server) managedCloudflareAuthorization(w http.ResponseWriter, r *http.Request) {
	authorization, err := s.managedLink.CloudflareAuthorization(r.Context())
	if err != nil {
		s.writeManagedCloudflareError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": authorizationView(authorization)})
}

func (s *server) forgetManagedCloudflare(w http.ResponseWriter, r *http.Request) {
	err := s.managedLink.ForgetCloudflare(r.Context())
	s.recordNetworkOperation(r, "system.managed.cloudflare_authorization_discarded", map[string]any{}, err)
	if err != nil {
		s.writeManagedCloudflareError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]bool{"forgotten": true}})
}

type cloudflareHostnameRequest struct {
	AuthorizationID string `json:"authorizationId"`
	ZoneID          string `json:"zoneId"`
	Label           string `json:"label"`
}

func (s *server) checkManagedCloudflareHostname(w http.ResponseWriter, r *http.Request) {
	var body cloudflareHostnameRequest
	if err := decodeJSONLimit(w, r, &body, 4<<10); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	check := managed.CloudflareRequest{AuthorizationID: body.AuthorizationID, ZoneID: body.ZoneID, Label: body.Label, Displays: "remote"}
	if err := managed.ValidateCloudflareRequest(check); err != nil {
		writeError(w, http.StatusUnprocessableEntity, "invalid_setting", err.Error())
		return
	}
	result, err := s.managedLink.CheckCloudflareHostname(r.Context(), body.AuthorizationID, body.ZoneID, strings.ToLower(body.Label), actorFor(r))
	if err != nil {
		s.writeManagedCloudflareError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": result})
}

// cloudflareSetupRequest is the Studio request to plan or start setup.
type cloudflareSetupRequest struct {
	AuthorizationID     string              `json:"authorizationId"`
	ZoneID              string              `json:"zoneId"`
	Label               string              `json:"label"`
	Revision            uint64              `json:"revision"`
	Displays            string              `json:"displays"`
	Local               managed.LocalAccess `json:"local"`
	Discovery           managed.Discovery   `json:"discovery"`
	Compatibility       bool                `json:"compatibility"`
	AcknowledgePasskeys bool                `json:"acknowledgePasskeys"`
	Confirm             bool                `json:"confirm"`
}

func (b cloudflareSetupRequest) request(r *http.Request) managed.CloudflareRequest {
	return managed.CloudflareRequest{
		AuthorizationID: b.AuthorizationID, ZoneID: b.ZoneID, Label: strings.ToLower(b.Label), Revision: b.Revision,
		Displays: b.Displays, Local: b.Local, Discovery: b.Discovery, Compatibility: b.Compatibility, Actor: actorFor(r),
	}
}

func (s *server) planManagedCloudflare(w http.ResponseWriter, r *http.Request) {
	var body cloudflareSetupRequest
	if err := decodeJSONLimit(w, r, &body, 16<<10); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	request := body.request(r)
	if err := managed.ValidateCloudflareRequest(request); err != nil {
		writeError(w, http.StatusUnprocessableEntity, "invalid_setting", err.Error())
		return
	}
	plan, err := s.managedLink.PlanCloudflare(r.Context(), request)
	if err != nil {
		s.writeManagedCloudflareError(w, r, err)
		return
	}
	impact, err := s.passkeyImpact(r, "https://"+plan.Hostname)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	if plan.Resources == nil {
		plan.Resources = []managed.CloudflareResource{}
	}
	if plan.Checks == nil {
		plan.Checks = []managed.NetworkCheck{}
	}
	if plan.Network.Checks == nil {
		plan.Network.Checks = []managed.NetworkCheck{}
	}
	if plan.Network.PlayerOrigins == nil {
		plan.Network.PlayerOrigins = []managed.PlayerOrigin{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"plan": plan, "passkeys": impact}})
}

func (s *server) provisionManagedCloudflare(w http.ResponseWriter, r *http.Request) {
	var body cloudflareSetupRequest
	if err := decodeJSONLimit(w, r, &body, 16<<10); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if !body.Confirm {
		writeError(w, http.StatusUnprocessableEntity, "confirmation_required", "Confirm the setup. Tilecast creates the listed Cloudflare resources, and Studio and screens may reconnect.")
		return
	}
	request := body.request(r)
	if err := managed.ValidateCloudflareRequest(request); err != nil {
		writeError(w, http.StatusUnprocessableEntity, "invalid_setting", err.Error())
		return
	}
	// The public name is the label under the chosen domain. The
	// Supervisor derives the same name and is the authority.
	authorization, err := s.managedLink.CloudflareAuthorization(r.Context())
	if err != nil {
		s.writeManagedCloudflareError(w, r, err)
		return
	}
	hostname := ""
	for _, zone := range authorization.Zones {
		if zone.ID == request.ZoneID {
			hostname = request.Label + "." + zone.Name
		}
	}
	if authorization.ID != request.AuthorizationID || hostname == "" {
		writeError(w, http.StatusConflict, "cloudflare_authorization_required", "Authorize Cloudflare again. The authorization expired, was used, or was replaced.")
		return
	}
	impact, err := s.passkeyImpact(r, "https://"+hostname)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	switch {
	case impact.Blocked:
		writeError(w, http.StatusConflict, "owner_recovery_required", "Your passkeys stop working at the new address, and you have no other second factor. Add an authenticator app or create recovery codes first.")
		return
	case impact.Changes && impact.AffectedUsers > 0 && !body.AcknowledgePasskeys:
		writeError(w, http.StatusUnprocessableEntity, "passkeys_acknowledgement_required", "Passkeys created for the current address stop working at the new one. Acknowledge this to continue.")
		return
	}
	job, err := s.managedLink.ProvisionCloudflare(r.Context(), request)
	s.recordNetworkOperation(r, "system.managed.cloudflare_setup_requested", map[string]any{
		"hostname": hostname, "zoneId": request.ZoneID, "displays": request.Displays, "compatibility": request.Compatibility,
		"previousOrigin": s.publicURL, "jobId": job.ID,
	}, err)
	if err != nil {
		s.writeManagedCloudflareError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"data": job})
}

type cloudflareOperationRequest struct {
	ID              string `json:"id"`
	AuthorizationID string `json:"authorizationId,omitempty"`
}

func (s *server) decodeCloudflareOperation(w http.ResponseWriter, r *http.Request) (cloudflareOperationRequest, bool) {
	var body cloudflareOperationRequest
	if err := decodeJSONLimit(w, r, &body, 4<<10); err != nil || !managed.ValidCloudflareID(body.ID) ||
		(body.AuthorizationID != "" && !managed.ValidCloudflareID(body.AuthorizationID)) {
		writeError(w, http.StatusBadRequest, "invalid_request", "id is required.")
		return body, false
	}
	return body, true
}

func (s *server) cancelManagedCloudflare(w http.ResponseWriter, r *http.Request) {
	body, ok := s.decodeCloudflareOperation(w, r)
	if !ok {
		return
	}
	err := s.managedLink.CancelCloudflare(r.Context(), body.ID, actorFor(r))
	s.recordNetworkOperation(r, "system.managed.cloudflare_setup_cancelled", map[string]any{"operationId": body.ID}, err)
	if err != nil {
		s.writeManagedCloudflareError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]string{"id": body.ID}})
}

func (s *server) cleanupManagedCloudflare(w http.ResponseWriter, r *http.Request) {
	body, ok := s.decodeCloudflareOperation(w, r)
	if !ok {
		return
	}
	if body.AuthorizationID == "" {
		writeError(w, http.StatusBadRequest, "invalid_request", "authorizationId is required.")
		return
	}
	job, err := s.managedLink.CleanupCloudflare(r.Context(), body.ID, body.AuthorizationID, actorFor(r))
	s.recordNetworkOperation(r, "system.managed.cloudflare_cleanup_requested", map[string]any{"operationId": body.ID, "jobId": job.ID}, err)
	if err != nil {
		s.writeManagedCloudflareError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"data": job})
}

func (s *server) dismissManagedCloudflare(w http.ResponseWriter, r *http.Request) {
	body, ok := s.decodeCloudflareOperation(w, r)
	if !ok {
		return
	}
	err := s.managedLink.DismissCloudflare(r.Context(), body.ID, actorFor(r))
	s.recordNetworkOperation(r, "system.managed.cloudflare_setup_dismissed", map[string]any{"operationId": body.ID}, err)
	if err != nil {
		s.writeManagedCloudflareError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]string{"id": body.ID}})
}

// writeManagedCloudflareError forwards the Supervisor refusals of
// automatic setup. The Supervisor wrote their messages; Cloudflare text
// in them is bounded and never contains the token. Studio explains them by
// code.
func (s *server) writeManagedCloudflareError(w http.ResponseWriter, r *http.Request, err error) {
	var apiErr *managed.APIError
	if errors.As(err, &apiErr) && strings.HasPrefix(apiErr.Code, "cloudflare_") {
		status := apiErr.Status
		if status < 400 || status > 599 {
			status = http.StatusBadGateway
		}
		if apiErr.RetryAfter > 0 {
			w.Header().Set("Retry-After", strconv.Itoa(int(apiErr.RetryAfter.Seconds())))
		}
		writeError(w, status, apiErr.Code, apiErr.Message)
		return
	}
	s.writeManagedNetworkError(w, r, err)
}
