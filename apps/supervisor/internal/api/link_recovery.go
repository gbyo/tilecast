package api

import (
	"net/http"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

// RecoveryHeader carries the first-run recovery session from Studio,
// through the Server, to the Supervisor.
const RecoveryHeader = "X-Tilecast-Recovery"

// First-run recovery on the Server socket. Before setup there is no Studio
// account, so the Server proves a local administrator instead: it asks for
// a recovery session only after it verified the setup code, which is read
// on the host. Every other recovery request carries that session. The
// operations are the ones a fresh installation needs to take a restored
// one: connect an existing repository (never create one), list what it
// holds and the local archives, restore, and follow the job.

func (s *LinkServer) registerRecoveryRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /v1/recovery/session", s.versioned(s.issueRecoverySession))
	mux.HandleFunc("DELETE /v1/recovery/session", s.versioned(s.recovery(s.endRecoverySession)))
	mux.HandleFunc("GET /v1/recovery/archives", s.versioned(s.recovery(s.recoveryArchives)))
	mux.HandleFunc("GET /v1/recovery/offsite", s.versioned(s.recovery(s.offsite)))
	mux.HandleFunc("PUT /v1/recovery/offsite", s.versioned(s.recovery(s.connectRecoveryRepository)))
	mux.HandleFunc("POST /v1/recovery/offsite/host-key", s.versioned(s.recovery(s.hostKey)))
	mux.HandleFunc("GET /v1/recovery/installations", s.versioned(s.recovery(s.recoveryInstallations)))
	mux.HandleFunc("POST /v1/recovery/restore", s.versioned(s.recovery(s.recoveryRestore)))
	mux.HandleFunc("GET /v1/recovery/jobs/{id}", s.versioned(s.recoveryJob))
}

// recovery requires a valid recovery session.
func (s *LinkServer) recovery(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := s.supervisor.AuthorizeRecoveryRequest(r.Context(), r.Header.Get(RecoveryHeader)); err != nil {
			writeError(w, http.StatusUnauthorized, "recovery_unauthorized", "The recovery session is not valid. Enter the setup code again.")
			return
		}
		next(w, r)
	}
}

// RecoverySessionRequest states that the Server verified the setup code.
type RecoverySessionRequest struct {
	SetupCodeVerified bool `json:"setupCodeVerified"`
}

func (s *LinkServer) issueRecoverySession(w http.ResponseWriter, r *http.Request) {
	var body RecoverySessionRequest
	if !decode(w, r, &body) {
		return
	}
	if !body.SetupCodeVerified {
		writeError(w, http.StatusBadRequest, "setup_code_required", "Verify the setup code first.")
		return
	}
	reservation := s.allow(w, "recovery-session")
	if reservation == nil {
		return
	}
	session, err := s.supervisor.IssueRecoverySession(r.Context())
	s.writeResult(w, reservation, session, err)
}

func (s *LinkServer) endRecoverySession(w http.ResponseWriter, _ *http.Request) {
	if err := s.supervisor.EndRecoverySession(); err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, map[string]bool{"ended": true})
}

func (s *LinkServer) recoveryArchives(w http.ResponseWriter, r *http.Request) {
	archives, err := s.supervisor.LocalArchives(r.Context())
	// Listing archives is not rate limited, so there is no reservation.
	s.writeResult(w, nil, archives, err)
}

// connectRecoveryRepository connects an existing repository. A first-run
// recovery never creates one.
func (s *LinkServer) connectRecoveryRepository(w http.ResponseWriter, r *http.Request) {
	var body OffsiteRequest
	if !decode(w, r, &body) {
		return
	}
	if body.Create {
		writeError(w, http.StatusUnprocessableEntity, "invalid_destination", "A recovery connects an existing repository.")
		return
	}
	reservation := s.allow(w, "backup-offsite-configure")
	if reservation == nil {
		return
	}
	job, err := s.supervisor.ConfigureRecoveryOffsite(supervisor.Origin{Requester: supervisor.RequesterServer}, body.change(), r.Header.Get(RecoveryHeader))
	s.writeOperation(w, reservation, job, err)
}

func (s *LinkServer) recoveryInstallations(w http.ResponseWriter, r *http.Request) {
	reservation := s.allow(w, "recovery-installations")
	if reservation == nil {
		return
	}
	found, err := s.supervisor.RecoverableInstallations(r.Context())
	s.writeResult(w, reservation, found, err)
}

func (s *LinkServer) recoveryRestore(w http.ResponseWriter, r *http.Request) {
	var body supervisor.InstallationRestoreRequest
	if !decode(w, r, &body) {
		return
	}
	reservation := s.allow(w, "recovery-restore")
	if reservation == nil {
		return
	}
	job, err := s.supervisor.StartInstallationRestore(supervisor.Origin{Requester: supervisor.RequesterServer}, body)
	s.writeOperation(w, reservation, job, err)
}

// recoveryJob shows the jobs of a first-run recovery only.
func (s *LinkServer) recoveryJob(w http.ResponseWriter, r *http.Request) {
	if err := s.supervisor.AuthorizeRecoveryJob(r.Header.Get(RecoveryHeader)); err != nil {
		writeError(w, http.StatusUnauthorized, "recovery_unauthorized", "The recovery session is not valid. Enter the setup code again.")
		return
	}
	id := r.PathValue("id")
	if _, err := uuid.Parse(id); err != nil {
		writeError(w, http.StatusNotFound, "job_not_found", "The job does not exist.")
		return
	}
	job, err := s.supervisor.Job(id)
	if err != nil || job.Requester != supervisor.RequesterServer || job.Actor != nil || (job.Kind != supervisor.JobInstallationRestore && job.Kind != supervisor.JobBackupDestination) {
		writeError(w, http.StatusNotFound, "job_not_found", "The job does not exist.")
		return
	}
	writeData(w, http.StatusOK, supervisor.LinkJobView(job))
}
