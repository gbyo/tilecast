package api

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

// Host transactions change which software owns the installation: adopting
// a Tilecast Container installation, returning to Tilecast Container, and
// restoring an installation onto a fresh host. They are offered only on
// the management socket, to a local administrator. Requests name a
// project, a reviewed fingerprint, archive names, and acknowledgements;
// never a host path, a Compose file, or a command.

// AdoptionPlanRequest asks for the plan of one project.
type AdoptionPlanRequest struct {
	Project      string `json:"project"`
	LocalAddress string `json:"localAddress,omitempty"`
}

// AdoptionApplyRequest applies a reviewed plan.
type AdoptionApplyRequest struct {
	Project          string   `json:"project"`
	Fingerprint      string   `json:"fingerprint"`
	LocalAddress     string   `json:"localAddress,omitempty"`
	Acknowledgements []string `json:"acknowledgements"`
}

// DetachApplyRequest returns the installation to Tilecast Container.
type DetachApplyRequest struct {
	Acknowledgements []string `json:"acknowledgements"`
	Confirm          string   `json:"confirm"`
}

// InstallationRestoreBody restores an installation onto this fresh host.
type InstallationRestoreBody struct {
	supervisor.InstallationRestoreRequest
	Confirm string `json:"confirm"`
}

// HostTransactions is the state of the host transactions.
type HostTransactions struct {
	Adoption        *supervisor.AdoptionTransaction `json:"adoption"`
	AdoptionHistory []supervisor.AdoptionResult     `json:"adoptionHistory"`
	Detach          *supervisor.DetachTransaction   `json:"detach"`
	Recovery        *supervisor.RecoveryTransaction `json:"recovery"`
	History         []supervisor.RecoveryResult     `json:"history"`
}

func registerHostRoutes(mux *http.ServeMux, s *Server) {
	mux.HandleFunc("GET /v1/host/transactions", s.hostTransactions)
	mux.HandleFunc("GET /v1/adoption/discover", s.discoverAdoption)
	mux.HandleFunc("POST /v1/adoption/plan", s.planAdoption)
	mux.HandleFunc("POST /v1/adoption/apply", s.applyAdoption)
	mux.HandleFunc("POST /v1/adoption/recover", s.recoverAdoption)
	mux.HandleFunc("GET /v1/detach/plan", s.planDetach)
	mux.HandleFunc("POST /v1/detach/apply", s.applyDetach)
	mux.HandleFunc("POST /v1/detach/recover", s.recoverDetach)
	mux.HandleFunc("POST /v1/attach", s.attach)
	mux.HandleFunc("GET /v1/recovery/installations", s.recoverableInstallations)
	mux.HandleFunc("PUT /v1/recovery/archives/{name}", s.importArchive)
	mux.HandleFunc("POST /v1/recovery/restore", s.restoreInstallation)
	mux.HandleFunc("POST /v1/recovery/recover", s.recoverRestore)
}

func (s *Server) hostTransactions(w http.ResponseWriter, _ *http.Request) {
	var view HostTransactions
	var err error
	if view.Adoption, err = s.supervisor.PendingAdoption(); err != nil {
		s.internalError(w, err)
		return
	}
	if view.AdoptionHistory, err = s.supervisor.AdoptionHistory(); err != nil {
		s.internalError(w, err)
		return
	}
	if view.AdoptionHistory == nil {
		view.AdoptionHistory = []supervisor.AdoptionResult{}
	}
	if view.Detach, err = s.supervisor.PendingDetach(); err != nil {
		s.internalError(w, err)
		return
	}
	if view.Recovery, err = s.supervisor.PendingRecovery(); err != nil {
		s.internalError(w, err)
		return
	}
	if view.History, err = s.supervisor.RecoveryHistory(); err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, view)
}

func (s *Server) discoverAdoption(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), time.Minute)
	defer cancel()
	discovery, err := s.supervisor.DiscoverAdoption(ctx)
	if writeOperationError(w, err) {
		return
	}
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, discovery)
}

func (s *Server) planAdoption(w http.ResponseWriter, r *http.Request) {
	var body AdoptionPlanRequest
	if !decode(w, r, &body) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
	defer cancel()
	plan, err := s.supervisor.PlanAdoption(ctx, supervisor.AdoptionRequest{Project: body.Project, LocalAddress: body.LocalAddress})
	if writeOperationError(w, err) {
		return
	}
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, plan)
}

func (s *Server) applyAdoption(w http.ResponseWriter, r *http.Request) {
	var body AdoptionApplyRequest
	if !decode(w, r, &body) {
		return
	}
	job, err := s.supervisor.StartAdoption(s.local(r), supervisor.AdoptionRequest{
		Project: body.Project, Fingerprint: body.Fingerprint, LocalAddress: body.LocalAddress, Acknowledgements: body.Acknowledgements,
	})
	s.writeOperationJob(w, job, err)
}

func (s *Server) recoverAdoption(w http.ResponseWriter, r *http.Request) {
	job, err := s.supervisor.RecoverAdoptionNow(s.local(r))
	s.writeOperationJob(w, job, err)
}

func (s *Server) planDetach(w http.ResponseWriter, r *http.Request) {
	plan, err := s.supervisor.PlanDetach(r.Context())
	if writeOperationError(w, err) {
		return
	}
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, plan)
}

func (s *Server) applyDetach(w http.ResponseWriter, r *http.Request) {
	var body DetachApplyRequest
	if !decode(w, r, &body) {
		return
	}
	if body.Confirm != "DETACH" {
		writeError(w, http.StatusBadRequest, "confirmation_required", `Send "confirm": "DETACH" to stop the Managed services and write the Container files.`)
		return
	}
	job, err := s.supervisor.StartDetach(s.local(r), supervisor.DetachRequest{Acknowledgements: body.Acknowledgements})
	s.writeOperationJob(w, job, err)
}

func (s *Server) recoverDetach(w http.ResponseWriter, r *http.Request) {
	job, err := s.supervisor.RecoverDetachNow(s.local(r))
	s.writeOperationJob(w, job, err)
}

func (s *Server) attach(w http.ResponseWriter, r *http.Request) {
	job, err := s.supervisor.Attach(s.local(r))
	s.writeOperationJob(w, job, err)
}

func (s *Server) recoverableInstallations(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
	defer cancel()
	found, err := s.supervisor.RecoverableInstallations(ctx)
	if writeOperationError(w, err) {
		return
	}
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, found)
}

// importArchive receives the bytes of an archive file that tilecast-admin
// read on the host. The path stays with the client.
func (s *Server) importArchive(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Content-Type") != "application/octet-stream" {
		writeError(w, http.StatusUnsupportedMediaType, "unsupported_media_type", "Send application/octet-stream.")
		return
	}
	size, err := strconv.ParseInt(r.Header.Get("Content-Length"), 10, 64)
	if err != nil || size <= 0 {
		writeError(w, http.StatusLengthRequired, "length_required", "Send the archive size in Content-Length.")
		return
	}
	// An archive can take long to send over the local socket.
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(12 * time.Hour))
	job, err := s.supervisor.ImportArchive(r.Context(), s.local(r), r.PathValue("name"), size, r.Body)
	s.writeOperationJob(w, job, err)
}

func (s *Server) restoreInstallation(w http.ResponseWriter, r *http.Request) {
	var body InstallationRestoreBody
	if !decode(w, r, &body) {
		return
	}
	if body.Confirm != "RESTORE" {
		writeError(w, http.StatusBadRequest, "confirmation_required", `Send "confirm": "RESTORE" to replace this fresh installation.`)
		return
	}
	job, err := s.supervisor.StartInstallationRestore(s.local(r), body.InstallationRestoreRequest)
	s.writeOperationJob(w, job, err)
}

func (s *Server) recoverRestore(w http.ResponseWriter, r *http.Request) {
	job, err := s.supervisor.RecoverInstallationRestoreNow(s.local(r))
	s.writeOperationJob(w, job, err)
}

// hostOperationError maps the errors of host transactions.
func hostOperationError(w http.ResponseWriter, err error) bool {
	switch {
	case errors.Is(err, supervisor.ErrLocalOnly):
		writeError(w, http.StatusForbidden, "local_administrator_required", "Only a local administrator can do this, with tilecast-admin on the host.")
	case errors.Is(err, supervisor.ErrNotDetached):
		writeError(w, http.StatusConflict, "not_detached", "The installation is not detached.")
	case errors.Is(err, supervisor.ErrNoAdoption):
		writeError(w, http.StatusNotFound, "no_adoption", "No adoption needs recovery.")
	case errors.Is(err, supervisor.ErrNoDetach):
		writeError(w, http.StatusNotFound, "no_detach", "No return to Tilecast Container needs recovery.")
	case errors.Is(err, supervisor.ErrNoRecovery):
		writeError(w, http.StatusNotFound, "no_recovery", "No installation restore needs recovery.")
	case errors.Is(err, supervisor.ErrRecoveryUnavailable):
		writeError(w, http.StatusConflict, "recovery_unavailable", "Only a fresh installation that is not set up can take a restored installation.")
	case errors.Is(err, supervisor.ErrRecoveryUnauthorized):
		writeError(w, http.StatusUnauthorized, "recovery_unauthorized", "The recovery session is not valid. Enter the setup code again.")
	case errors.Is(err, supervisor.ErrTransactionPending):
		writeError(w, http.StatusConflict, "transaction_pending", err.Error())
	default:
		return false
	}
	return true
}
