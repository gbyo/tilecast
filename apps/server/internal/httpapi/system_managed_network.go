package httpapi

import (
	"errors"
	"net/http"
	"net/url"
	"strings"

	"github.com/tilecast/tilecast/apps/server/internal/audit"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/managed"
)

// Network routes. The Supervisor owns the network configuration of a
// Managed installation and validates, applies, verifies, and rolls back
// every change. The Server checks the session, the Owner role, CSRF, and
// the shape of the request, and adds what only it knows: the passkey
// consequences of a new Studio origin, and the origin of the browser
// request that confirms a change.

func (s *server) managedNetwork(w http.ResponseWriter, r *http.Request) {
	view, err := s.managedLink.Network(r.Context())
	if err != nil {
		s.writeManagedNetworkError(w, r, err)
		return
	}
	if view.PlayerOrigins == nil {
		view.PlayerOrigins = []managed.PlayerOrigin{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": view})
}

func (s *server) managedInterfaces(w http.ResponseWriter, r *http.Request) {
	report, err := s.managedLink.Interfaces(r.Context())
	if err != nil {
		s.writeManagedNetworkError(w, r, err)
		return
	}
	if report.Interfaces == nil {
		report.Interfaces = []managed.HostInterface{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": report})
}

// networkRequest is the Studio request body. The token is accepted only
// with the replace action and never returned or logged.
type networkRequest struct {
	Revision    uint64          `json:"revision"`
	Network     managed.Network `json:"network"`
	TokenAction string          `json:"tokenAction"`
	Token       string          `json:"token,omitempty"`
	// AcknowledgePasskeys confirms that passkeys bound to the current
	// address stop working at the new one.
	AcknowledgePasskeys bool `json:"acknowledgePasskeys"`
	Confirm             bool `json:"confirm"`
}

func (b networkRequest) change(r *http.Request) managed.NetworkChange {
	return managed.NetworkChange{
		Revision: b.Revision, Network: b.Network,
		Token: managed.TokenChange{Action: b.TokenAction, Value: b.Token},
		Actor: actorFor(r),
	}
}

// passkeyImpact is what a change of the Studio origin does to passkeys.
type passkeyImpact struct {
	// Changes is true when the relying party of the new origin differs.
	Changes bool `json:"changes"`
	// CurrentRPID and NextRPID are empty when passkeys are unavailable at
	// that origin, for example on plain HTTP.
	CurrentRPID string `json:"currentRpId,omitempty"`
	NextRPID    string `json:"nextRpId,omitempty"`
	// AffectedUsers counts the active accounts with passkeys.
	AffectedUsers int `json:"affectedUsers"`
	// OwnerHasFallback is true when the acting Owner can still complete
	// a second-factor sign-in without a passkey.
	OwnerHasFallback bool `json:"ownerHasFallback"`
	// Blocked is true when the change would leave the acting Owner
	// without any working second factor.
	Blocked bool `json:"blocked"`
}

func (s *server) passkeyImpact(r *http.Request, nextOrigin string) (passkeyImpact, error) {
	impact := passkeyImpact{CurrentRPID: s.auth.RelyingPartyID(), OwnerHasFallback: true}
	if s.webAuthnOverride.RPID != "" && s.webAuthnOverride.Origins != "" {
		// An explicit relying party does not follow the public URL.
		impact.NextRPID = impact.CurrentRPID
		return impact, nil
	}
	next, unavailable := auth.ResolveWebAuthnConfig("Tilecast", nextOrigin, "", "")
	if unavailable == "" {
		impact.NextRPID = next.RPID
	}
	impact.Changes = impact.CurrentRPID != "" && impact.CurrentRPID != impact.NextRPID
	if !impact.Changes {
		return impact, nil
	}
	count, err := s.auth.PasskeyUsers(r.Context())
	if err != nil {
		return impact, err
	}
	impact.AffectedUsers = count
	principal, ok := principalOf(r)
	if !ok {
		return impact, errors.New("no principal")
	}
	factors, err := s.auth.Factors(r.Context(), principal.User.ID)
	if err != nil {
		return impact, err
	}
	if len(factors.Passkeys) > 0 {
		impact.OwnerHasFallback = factors.TOTPEnrolled || factors.RecoveryCodesRemaining > 0
		impact.Blocked = !impact.OwnerHasFallback
	}
	return impact, nil
}

func (s *server) planManagedNetwork(w http.ResponseWriter, r *http.Request) {
	var body networkRequest
	if err := decodeJSONLimit(w, r, &body, 16<<10); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	change := body.change(r)
	if err := managed.ValidateNetworkChange(change); err != nil {
		writeError(w, http.StatusUnprocessableEntity, "invalid_setting", err.Error())
		return
	}
	plan, err := s.managedLink.PlanNetwork(r.Context(), change)
	if err != nil {
		s.writeManagedNetworkError(w, r, err)
		return
	}
	impact, err := s.passkeyImpact(r, plan.StudioOrigin)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	if plan.Checks == nil {
		plan.Checks = []managed.NetworkCheck{}
	}
	if plan.PlayerOrigins == nil {
		plan.PlayerOrigins = []managed.PlayerOrigin{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"plan": plan, "passkeys": impact}})
}

func (s *server) changeManagedNetwork(w http.ResponseWriter, r *http.Request) {
	var body networkRequest
	if err := decodeJSONLimit(w, r, &body, 16<<10); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if !body.Confirm {
		writeError(w, http.StatusUnprocessableEntity, "confirmation_required", "Confirm the network change. Studio and screens may reconnect.")
		return
	}
	change := body.change(r)
	if err := managed.ValidateNetworkChange(change); err != nil {
		writeError(w, http.StatusUnprocessableEntity, "invalid_setting", err.Error())
		return
	}
	// The Supervisor job runs the host checks again and refuses a
	// proposal that fails them before anything changes.
	studioOrigin := managed.StudioOrigin(change.Network)
	impact, err := s.passkeyImpact(r, studioOrigin)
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
	job, err := s.managedLink.ChangeNetwork(r.Context(), change)
	s.recordNetworkOperation(r, "system.managed.network_change_requested", map[string]any{
		"mode": change.Network.Remote.Mode, "studioOrigin": studioOrigin, "previousOrigin": s.publicURL,
		"tokenAction": change.Token.Action, "jobId": job.ID,
	}, err)
	if err != nil {
		s.writeManagedNetworkError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"data": job})
}

type transactionRequest struct {
	ID string `json:"id"`
}

// confirmManagedNetwork forwards the Origin of the browser request. The
// Supervisor commits only when it is the new Studio origin, which proves
// that an Owner reached Studio there. The Server never derives the origin
// from Host or forwarded headers.
func (s *server) confirmManagedNetwork(w http.ResponseWriter, r *http.Request) {
	var body transactionRequest
	if err := decodeJSON(w, r, &body); err != nil || body.ID == "" {
		writeError(w, http.StatusBadRequest, "invalid_request", "id is required.")
		return
	}
	origin := r.Header.Get("Origin")
	parsed, err := url.Parse(origin)
	if origin == "" || err != nil || parsed.Host == "" || r.Header.Get("Sec-Fetch-Site") == "cross-site" {
		writeError(w, http.StatusForbidden, "confirmation_origin", "Confirm the change from Studio at the new address.")
		return
	}
	err = s.managedLink.ConfirmNetwork(r.Context(), body.ID, strings.ToLower(parsed.Scheme+"://"+parsed.Host), actorFor(r))
	s.recordNetworkOperation(r, "system.managed.network_change_confirmed", map[string]any{"transactionId": body.ID, "origin": origin}, err)
	if err != nil {
		s.writeManagedNetworkError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"id": body.ID}})
}

func (s *server) cancelManagedNetwork(w http.ResponseWriter, r *http.Request) {
	var body transactionRequest
	if err := decodeJSON(w, r, &body); err != nil || body.ID == "" {
		writeError(w, http.StatusBadRequest, "invalid_request", "id is required.")
		return
	}
	err := s.managedLink.CancelNetwork(r.Context(), body.ID, actorFor(r))
	s.recordNetworkOperation(r, "system.managed.network_change_cancelled", map[string]any{"transactionId": body.ID}, err)
	if err != nil {
		s.writeManagedNetworkError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"id": body.ID}})
}

func (s *server) writeManagedNetworkError(w http.ResponseWriter, r *http.Request, err error) {
	var apiErr *managed.APIError
	if errors.As(err, &apiErr) {
		switch apiErr.Code {
		case "network_change_pending":
			writeError(w, http.StatusConflict, "network_change_pending", "A network change is waiting for confirmation. Confirm or cancel it first.")
			return
		case "network_change_not_found":
			writeError(w, http.StatusNotFound, "network_change_not_found", "No network change is waiting.")
			return
		case "network_change_not_ready":
			writeError(w, http.StatusConflict, "network_change_not_ready", "The network change is still being applied. Try again in a moment.")
			return
		case "confirmation_origin":
			writeError(w, http.StatusForbidden, "confirmation_origin", "Confirm the change from Studio at the new address.")
			return
		case "mode_unavailable":
			writeError(w, http.StatusUnprocessableEntity, "mode_unavailable", "This release does not include the service for that remote access method.")
			return
		case "interfaces_unavailable":
			writeError(w, http.StatusServiceUnavailable, "interfaces_unavailable", "The host interfaces could not be read.")
			return
		}
	}
	s.writeManagedError(w, r, err)
}

// recordNetworkOperation writes an audit row. It never records a token.
func (s *server) recordNetworkOperation(r *http.Request, action string, metadata map[string]any, err error) {
	event := audit.Event{Action: action, ResourceType: "installation", ResourceID: "managed-network", Result: audit.ResultSuccess, Metadata: metadata}
	if err != nil {
		event.Result = audit.ResultFailure
		var apiErr *managed.APIError
		if errors.As(err, &apiErr) {
			metadata["code"] = apiErr.Code
		} else {
			metadata["code"] = "supervisor_unavailable"
		}
	}
	if recordErr := audit.Record(r.Context(), s.db, event); recordErr != nil {
		s.logger.Warn("record managed network operation", "action", action, "error", recordErr)
	}
}
