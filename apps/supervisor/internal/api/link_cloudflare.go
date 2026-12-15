package api

import (
	"errors"
	"net/http"

	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

// Automatic Cloudflare setup on the Server socket. The Server accepts an
// API token only from an Owner over HTTPS or a loopback address and passes
// it here once; it is never returned. Every other request names the
// authorization by its ID.

// CloudflareAuthorizeRequest carries an API token.
type CloudflareAuthorizeRequest struct {
	Token string        `json:"token"`
	Actor *ActorRequest `json:"actor,omitempty"`
}

// CloudflareHostnameRequest checks a name under a zone.
type CloudflareHostnameRequest struct {
	AuthorizationID string        `json:"authorizationId"`
	ZoneID          string        `json:"zoneId"`
	Label           string        `json:"label"`
	Actor           *ActorRequest `json:"actor,omitempty"`
}

// CloudflareSetupRequest plans or starts automatic setup.
type CloudflareSetupRequest struct {
	supervisor.CloudflareRequest
	Actor *ActorRequest `json:"actor,omitempty"`
}

// CloudflareOperationRequest names an operation, and for cleanup, a new
// authorization.
type CloudflareOperationRequest struct {
	ID              string        `json:"id"`
	AuthorizationID string        `json:"authorizationId,omitempty"`
	Actor           *ActorRequest `json:"actor,omitempty"`
}

func (s *LinkServer) authorizeCloudflare(w http.ResponseWriter, r *http.Request) {
	var body CloudflareAuthorizeRequest
	if !decode(w, r, &body) {
		return
	}
	if _, err := body.Actor.actor(); err != nil || body.Token == "" || len(body.Token) > 512 {
		writeError(w, http.StatusBadRequest, "invalid_request", "token and a valid actor are required.")
		return
	}
	reservation := s.allow(w, "network-cloudflare-authorize")
	if reservation == nil {
		return
	}
	authorization, err := s.supervisor.AuthorizeCloudflare(r.Context(), body.Token, supervisor.AuthorizedInStudio)
	if err != nil {
		s.writeCloudflareError(w, err)
		return
	}
	writeData(w, http.StatusOK, authorization)
}

func (s *LinkServer) getCloudflareAuthorization(w http.ResponseWriter, _ *http.Request) {
	authorization, err := s.supervisor.CurrentCloudflareAuthorization()
	if err != nil {
		s.writeCloudflareError(w, err)
		return
	}
	writeData(w, http.StatusOK, authorization)
}

func (s *LinkServer) forgetCloudflareAuthorization(w http.ResponseWriter, _ *http.Request) {
	s.supervisor.ForgetCloudflareAuthorization()
	writeData(w, http.StatusOK, map[string]bool{"forgotten": true})
}

func (s *LinkServer) checkCloudflareHostname(w http.ResponseWriter, r *http.Request) {
	var body CloudflareHostnameRequest
	if !decode(w, r, &body) {
		return
	}
	if _, err := body.Actor.actor(); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	reservation := s.allow(w, "network-cloudflare-hostname")
	if reservation == nil {
		return
	}
	result, err := s.supervisor.CheckCloudflareHostname(r.Context(), body.AuthorizationID, body.ZoneID, body.Label)
	if err != nil {
		s.limiter.refund(reservation)
		s.writeCloudflareError(w, err)
		return
	}
	writeData(w, http.StatusOK, result)
}

func (s *LinkServer) planCloudflare(w http.ResponseWriter, r *http.Request) {
	var body CloudflareSetupRequest
	if !decode(w, r, &body) {
		return
	}
	if _, err := body.Actor.actor(); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	reservation := s.allow(w, "network-plan")
	if reservation == nil {
		return
	}
	plan, err := s.supervisor.PlanCloudflare(r.Context(), body.CloudflareRequest)
	if err != nil {
		s.limiter.refund(reservation)
		s.writeCloudflareError(w, err)
		return
	}
	writeData(w, http.StatusOK, plan)
}

func (s *LinkServer) provisionCloudflare(w http.ResponseWriter, r *http.Request) {
	var body CloudflareSetupRequest
	if !decode(w, r, &body) {
		return
	}
	actor, err := body.Actor.actor()
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	reservation := s.allow(w, "network-change")
	if reservation == nil {
		return
	}
	job, err := s.supervisor.ProvisionCloudflare(supervisor.Origin{Requester: supervisor.RequesterServer, Actor: actor}, body.CloudflareRequest)
	if err != nil {
		s.limiter.refund(reservation)
		s.writeCloudflareError(w, err)
		return
	}
	writeData(w, http.StatusAccepted, supervisor.LinkJobView(job))
}

func (s *LinkServer) cancelCloudflare(w http.ResponseWriter, r *http.Request) {
	var body CloudflareOperationRequest
	if !decode(w, r, &body) {
		return
	}
	if _, err := body.Actor.actor(); err != nil || body.ID == "" || len(body.ID) > 64 {
		writeError(w, http.StatusBadRequest, "invalid_request", "id and a valid actor are required.")
		return
	}
	if err := s.supervisor.CancelCloudflare(body.ID); err != nil {
		s.writeCloudflareError(w, err)
		return
	}
	writeData(w, http.StatusOK, map[string]string{"id": body.ID})
}

func (s *LinkServer) cleanupCloudflare(w http.ResponseWriter, r *http.Request) {
	var body CloudflareOperationRequest
	if !decode(w, r, &body) {
		return
	}
	actor, err := body.Actor.actor()
	if err != nil || body.ID == "" || len(body.ID) > 64 || body.AuthorizationID == "" {
		writeError(w, http.StatusBadRequest, "invalid_request", "id, authorizationId and a valid actor are required.")
		return
	}
	reservation := s.allow(w, "network-cancel")
	if reservation == nil {
		return
	}
	job, err := s.supervisor.CleanupCloudflare(supervisor.Origin{Requester: supervisor.RequesterServer, Actor: actor}, body.ID, body.AuthorizationID)
	if err != nil {
		s.limiter.refund(reservation)
		s.writeCloudflareError(w, err)
		return
	}
	writeData(w, http.StatusAccepted, supervisor.LinkJobView(job))
}

func (s *LinkServer) dismissCloudflare(w http.ResponseWriter, r *http.Request) {
	var body CloudflareOperationRequest
	if !decode(w, r, &body) {
		return
	}
	if _, err := body.Actor.actor(); err != nil || body.ID == "" || len(body.ID) > 64 {
		writeError(w, http.StatusBadRequest, "invalid_request", "id and a valid actor are required.")
		return
	}
	if err := s.supervisor.DismissCloudflare(body.ID); err != nil {
		s.writeCloudflareError(w, err)
		return
	}
	s.logger.Info("Cloudflare setup dismissed", "operation", body.ID)
	writeData(w, http.StatusOK, map[string]string{"id": body.ID})
}

func (s *LinkServer) writeCloudflareError(w http.ResponseWriter, err error) {
	var refusal *supervisor.CloudflareError
	switch {
	case errors.As(err, &refusal):
		status := http.StatusUnprocessableEntity
		switch refusal.Code {
		case "rate_limited":
			status = http.StatusTooManyRequests
		case "cloudflare_unavailable":
			status = http.StatusBadGateway
		}
		writeError(w, status, "cloudflare_"+refusal.Code, refusal.Message)
	case errors.Is(err, supervisor.ErrCloudflareAuthorization):
		writeError(w, http.StatusConflict, "cloudflare_authorization_required", "Authorize Cloudflare again. The authorization expired, was used, or was replaced.")
	case errors.Is(err, supervisor.ErrCloudflarePending):
		writeError(w, http.StatusConflict, "cloudflare_operation_pending", "An automatic Cloudflare setup is in progress or needs cleanup.")
	case errors.Is(err, supervisor.ErrNoCloudflareOperation):
		writeError(w, http.StatusNotFound, "cloudflare_operation_not_found", "No automatic Cloudflare setup matches.")
	case errors.Is(err, jobs.ErrBusy):
		writeError(w, http.StatusConflict, "operation_in_progress", "Another maintenance operation is running. Wait for it to finish.")
	default:
		s.writeNetworkError(w, err)
	}
}
