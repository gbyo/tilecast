package api

import (
	"errors"
	"net/http"
	"net/url"
	"strings"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

// NetworkRequest proposes network settings. The Supervisor validates every
// field again; the Server is not trusted to have done it.
type NetworkRequest struct {
	Revision uint64             `json:"revision"`
	Network  deployment.Network `json:"network"`
	Token    TokenRequest       `json:"token"`
	Actor    *ActorRequest      `json:"actor,omitempty"`
}

// TokenRequest says what happens to the Cloudflare Tunnel connector token.
// The value is accepted only with replace and is never returned.
type TokenRequest struct {
	Action string `json:"action"`
	Value  string `json:"value,omitempty"`
}

func (r NetworkRequest) change() supervisor.NetworkChange {
	return supervisor.NetworkChange{Revision: r.Revision, Network: r.Network, TokenAction: r.Token.Action, Token: r.Token.Value}
}

// TransactionRequest names a pending network change. Origin is the origin
// of the browser request that confirms it, as the Server received it.
type TransactionRequest struct {
	ID     string        `json:"id"`
	Origin string        `json:"origin,omitempty"`
	Actor  *ActorRequest `json:"actor,omitempty"`
}

func (s *LinkServer) getNetwork(w http.ResponseWriter, r *http.Request) {
	view, err := s.supervisor.Network(r.Context())
	if err != nil {
		s.writeNetworkError(w, err)
		return
	}
	writeData(w, http.StatusOK, view)
}

func (s *LinkServer) networkInterfaces(w http.ResponseWriter, _ *http.Request) {
	report, err := s.supervisor.Interfaces()
	if err != nil {
		s.logger.Warn("read host interfaces", "error", err)
		writeError(w, http.StatusServiceUnavailable, "interfaces_unavailable", "The host interfaces could not be read.")
		return
	}
	writeData(w, http.StatusOK, report)
}

func (s *LinkServer) planNetwork(w http.ResponseWriter, r *http.Request) {
	var body NetworkRequest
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
	plan, err := s.supervisor.PlanNetwork(r.Context(), body.change())
	if err != nil {
		s.limiter.refund(reservation)
		s.writeNetworkError(w, err)
		return
	}
	writeData(w, http.StatusOK, plan)
}

func (s *LinkServer) changeNetwork(w http.ResponseWriter, r *http.Request) {
	var body NetworkRequest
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
	job, err := s.supervisor.ChangeNetwork(supervisor.Origin{Requester: supervisor.RequesterServer, Actor: actor}, body.change())
	if err != nil {
		s.limiter.refund(reservation)
		s.writeNetworkError(w, err)
		return
	}
	writeData(w, http.StatusAccepted, supervisor.LinkJobView(job))
}

func (s *LinkServer) confirmNetwork(w http.ResponseWriter, r *http.Request) {
	var body TransactionRequest
	if !decode(w, r, &body) {
		return
	}
	if _, err := body.Actor.actor(); err != nil || body.ID == "" || len(body.ID) > 64 {
		writeError(w, http.StatusBadRequest, "invalid_request", "id and a valid actor are required.")
		return
	}
	parsed, err := url.Parse(body.Origin)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" || parsed.Path != "" || len(body.Origin) > 300 {
		writeError(w, http.StatusBadRequest, "invalid_request", "origin must be the origin of the confirming request.")
		return
	}
	if err := s.supervisor.ConfirmNetwork(body.ID, strings.ToLower(parsed.Scheme)+"://"+strings.ToLower(parsed.Host)); err != nil {
		s.writeNetworkError(w, err)
		return
	}
	s.logger.Info("network change confirmed", "transaction", body.ID)
	writeData(w, http.StatusOK, map[string]string{"id": body.ID})
}

func (s *LinkServer) cancelNetwork(w http.ResponseWriter, r *http.Request) {
	var body TransactionRequest
	if !decode(w, r, &body) {
		return
	}
	if _, err := body.Actor.actor(); err != nil || body.ID == "" || len(body.ID) > 64 {
		writeError(w, http.StatusBadRequest, "invalid_request", "id and a valid actor are required.")
		return
	}
	reservation := s.allow(w, "network-cancel")
	if reservation == nil {
		return
	}
	if err := s.supervisor.CancelNetwork(body.ID); err != nil {
		s.limiter.refund(reservation)
		s.writeNetworkError(w, err)
		return
	}
	writeData(w, http.StatusOK, map[string]string{"id": body.ID})
}

func (s *LinkServer) writeNetworkError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, jobs.ErrBusy):
		writeError(w, http.StatusConflict, "operation_in_progress", "Another maintenance operation is running. Wait for it to finish.")
	case errors.Is(err, supervisor.ErrNoDeployment):
		writeError(w, http.StatusConflict, "no_deployment", "No managed deployment is configured.")
	case errors.Is(err, supervisor.ErrRevisionConflict):
		writeError(w, http.StatusConflict, "revision_conflict", "The installation configuration changed. Reload it and try again.")
	case errors.Is(err, supervisor.ErrNetworkPending):
		writeError(w, http.StatusConflict, "network_change_pending", "A network change is waiting for confirmation. Confirm or cancel it first.")
	case errors.Is(err, supervisor.ErrNoNetworkChange):
		writeError(w, http.StatusNotFound, "network_change_not_found", "No network change is waiting.")
	case errors.Is(err, supervisor.ErrNotReady):
		writeError(w, http.StatusConflict, "network_change_not_ready", "The network change is still being applied. Try again in a moment.")
	case errors.Is(err, supervisor.ErrWrongOrigin):
		writeError(w, http.StatusForbidden, "confirmation_origin", "Confirm the change from the new Studio address.")
	case errors.Is(err, supervisor.ErrModeUnavailable):
		writeError(w, http.StatusUnprocessableEntity, "mode_unavailable", "This release does not include the service for that remote access method.")
	case errors.Is(err, deployment.ErrInvalid):
		writeError(w, http.StatusUnprocessableEntity, "invalid_setting", strings.TrimPrefix(err.Error(), deployment.ErrInvalid.Error()+": "))
	default:
		s.internalError(w, err)
	}
}
