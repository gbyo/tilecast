package api

import (
	"errors"
	"net/http"

	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

// The Server socket offers the update and off-site backup operations an
// Owner starts in Studio. It does not offer local backup roots, offline
// backups and restores, or repository unlocking: those need a local
// administrator. Each request is validated again here and in the
// Supervisor, and each disruptive operation has its own cooldown.

func (s *LinkServer) registerUpdateRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/updates", s.versioned(s.updates))
	mux.HandleFunc("POST /v1/updates/check", s.versioned(s.checkUpdates))
	mux.HandleFunc("POST /v1/updates/plan", s.versioned(s.planUpdate))
	mux.HandleFunc("POST /v1/updates/install", s.versioned(s.installUpdate))
	mux.HandleFunc("PUT /v1/updates/policy", s.versioned(s.updatePolicy))
	mux.HandleFunc("POST /v1/updates/recover", s.versioned(s.recoverUpdate))
	mux.HandleFunc("POST /v1/supervisor-update", s.versioned(s.supervisorUpdate))
	mux.HandleFunc("GET /v1/backups/recovery-points", s.versioned(s.recoveryPoints))
	mux.HandleFunc("GET /v1/backups/offsite", s.versioned(s.offsite))
	mux.HandleFunc("PUT /v1/backups/offsite", s.versioned(s.configureOffsite))
	mux.HandleFunc("POST /v1/backups/offsite/host-key", s.versioned(s.hostKey))
	mux.HandleFunc("POST /v1/backups/offsite/copy", s.versioned(s.copyOffsite))
	mux.HandleFunc("POST /v1/backups/offsite/check", s.versioned(s.checkOffsite))
	mux.HandleFunc("GET /v1/backups/offsite/snapshots", s.versioned(s.offsiteSnapshots))
	mux.HandleFunc("POST /v1/backups/offsite/snapshots/{id}/stage", s.versioned(s.stageSnapshot))
	mux.HandleFunc("POST /v1/backups/offsite/prune", s.versioned(s.pruneOffsite))
}

func (s *LinkServer) origin(w http.ResponseWriter, actor *ActorRequest) (supervisor.Origin, bool) {
	value, err := actor.actor()
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return supervisor.Origin{}, false
	}
	return supervisor.Origin{Requester: supervisor.RequesterServer, Actor: value}, true
}

func (s *LinkServer) updates(w http.ResponseWriter, _ *http.Request) {
	view, err := s.supervisor.Updates()
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, view)
}

func (s *LinkServer) checkUpdates(w http.ResponseWriter, r *http.Request) {
	var body ActorOnlyRequest
	if !decode(w, r, &body) {
		return
	}
	if _, ok := s.origin(w, body.Actor); !ok {
		return
	}
	reservation := s.allow(w, "update-check")
	if reservation == nil {
		return
	}
	check, err := s.supervisor.CheckUpdates(r.Context())
	s.writeResult(w, reservation, check, err)
}

func (s *LinkServer) planUpdate(w http.ResponseWriter, r *http.Request) {
	var body VersionRequest
	if !decode(w, r, &body) {
		return
	}
	reservation := s.allow(w, "update-plan")
	if reservation == nil {
		return
	}
	plan, err := s.supervisor.PlanUpdate(r.Context(), body.Version)
	s.writeResult(w, reservation, plan, err)
}

func (s *LinkServer) installUpdate(w http.ResponseWriter, r *http.Request) {
	var body VersionRequest
	if !decode(w, r, &body) {
		return
	}
	origin, ok := s.origin(w, body.Actor)
	if !ok {
		return
	}
	reservation := s.allow(w, "update-install")
	if reservation == nil {
		return
	}
	job, err := s.supervisor.StartUpdate(origin, body.Version)
	s.writeOperation(w, reservation, job, err)
}

func (s *LinkServer) updatePolicy(w http.ResponseWriter, r *http.Request) {
	var body PolicyRequest
	if !decode(w, r, &body) {
		return
	}
	if _, ok := s.origin(w, body.Actor); !ok {
		return
	}
	reservation := s.allow(w, "update-policy")
	if reservation == nil {
		return
	}
	policy, err := s.supervisor.SetUpdatePolicy(r.Context(), supervisor.UpdatePolicy{Channel: body.Channel, PinnedVersion: body.PinnedVersion, AutomaticChecks: body.AutomaticChecks})
	s.writeResult(w, reservation, policy, err)
}

func (s *LinkServer) recoverUpdate(w http.ResponseWriter, r *http.Request) {
	var body ActorOnlyRequest
	if !decode(w, r, &body) {
		return
	}
	origin, ok := s.origin(w, body.Actor)
	if !ok {
		return
	}
	reservation := s.allow(w, "update-recover")
	if reservation == nil {
		return
	}
	job, err := s.supervisor.RecoverUpdateNow(origin)
	s.writeOperation(w, reservation, job, err)
}

func (s *LinkServer) supervisorUpdate(w http.ResponseWriter, r *http.Request) {
	var body VersionRequest
	if !decode(w, r, &body) {
		return
	}
	origin, ok := s.origin(w, body.Actor)
	if !ok {
		return
	}
	reservation := s.allow(w, "supervisor-update")
	if reservation == nil {
		return
	}
	job, err := s.supervisor.StartSupervisorUpdate(origin, body.Version)
	s.writeOperation(w, reservation, job, err)
}

func (s *LinkServer) recoveryPoints(w http.ResponseWriter, _ *http.Request) {
	writeData(w, http.StatusOK, s.supervisor.ProtectedRecoveryPoints())
}

func (s *LinkServer) offsite(w http.ResponseWriter, r *http.Request) {
	view, err := s.supervisor.Offsite(r.Context())
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, view)
}

func (s *LinkServer) configureOffsite(w http.ResponseWriter, r *http.Request) {
	var body OffsiteRequest
	if !decode(w, r, &body) {
		return
	}
	origin, ok := s.origin(w, body.Actor)
	if !ok {
		return
	}
	reservation := s.allow(w, "backup-offsite-configure")
	if reservation == nil {
		return
	}
	job, err := s.supervisor.ConfigureOffsite(origin, body.change())
	s.writeOperation(w, reservation, job, err)
}

func (s *LinkServer) hostKey(w http.ResponseWriter, r *http.Request) {
	var body HostKeyRequest
	if !decode(w, r, &body) {
		return
	}
	reservation := s.allow(w, "backup-offsite-host-key")
	if reservation == nil {
		return
	}
	key, err := s.supervisor.ScanHostKey(r.Context(), body.Host, body.Port)
	if err == nil {
		// The SFTP client key is created with the first host key request,
		// so Studio can show the public key to authorize.
		if _, keyErr := s.supervisor.EnsureClientKey(); keyErr != nil {
			err = keyErr
		}
	}
	s.writeResult(w, reservation, key, err)
}

func (s *LinkServer) copyOffsite(w http.ResponseWriter, r *http.Request) {
	var body ArchiveRequest
	if !decode(w, r, &body) {
		return
	}
	origin, ok := s.origin(w, body.Actor)
	if !ok {
		return
	}
	reservation := s.allow(w, "backup-offsite-copy")
	if reservation == nil {
		return
	}
	job, err := s.supervisor.Replicate(origin, body.Archive)
	s.writeOperation(w, reservation, job, err)
}

func (s *LinkServer) checkOffsite(w http.ResponseWriter, r *http.Request) {
	var body CheckRequest
	if !decode(w, r, &body) {
		return
	}
	origin, ok := s.origin(w, body.Actor)
	if !ok {
		return
	}
	reservation := s.allow(w, "backup-offsite-check")
	if reservation == nil {
		return
	}
	job, err := s.supervisor.CheckOffsite(origin, body.Full)
	s.writeOperation(w, reservation, job, err)
}

func (s *LinkServer) offsiteSnapshots(w http.ResponseWriter, r *http.Request) {
	snapshots, err := s.supervisor.OffsiteSnapshots(r.Context())
	if writeOperationError(w, err) {
		return
	}
	if err != nil {
		code, message := supervisor.ResticFailure(err)
		writeError(w, http.StatusBadGateway, code, message)
		return
	}
	writeData(w, http.StatusOK, snapshots)
}

func (s *LinkServer) stageSnapshot(w http.ResponseWriter, r *http.Request) {
	var body ActorOnlyRequest
	if !decode(w, r, &body) {
		return
	}
	origin, ok := s.origin(w, body.Actor)
	if !ok {
		return
	}
	reservation := s.allow(w, "backup-offsite-stage")
	if reservation == nil {
		return
	}
	job, err := s.supervisor.StageSnapshot(origin, r.PathValue("id"))
	s.writeOperation(w, reservation, job, err)
}

func (s *LinkServer) pruneOffsite(w http.ResponseWriter, r *http.Request) {
	var body ActorOnlyRequest
	if !decode(w, r, &body) {
		return
	}
	origin, ok := s.origin(w, body.Actor)
	if !ok {
		return
	}
	reservation := s.allow(w, "backup-offsite-prune")
	if reservation == nil {
		return
	}
	job, err := s.supervisor.PruneOffsite(origin)
	s.writeOperation(w, reservation, job, err)
}

// writeOperation writes an accepted job or the mapped error, and refunds
// the cooldown of a refused request.
func (s *LinkServer) writeOperation(w http.ResponseWriter, reservation *reservation, job state.Job, err error) {
	if err == nil {
		writeData(w, http.StatusAccepted, supervisor.LinkJobView(job))
		return
	}
	if writeOperationError(w, err) {
		s.limiter.refund(reservation)
		return
	}
	// writeJob refunds the cooldown itself.
	s.writeJob(w, reservation, job, err)
}

func (s *LinkServer) writeResult(w http.ResponseWriter, reservation *reservation, value any, err error) {
	if err == nil {
		writeData(w, http.StatusOK, value)
		return
	}
	s.limiter.refund(reservation)
	if writeOperationError(w, err) {
		return
	}
	if errors.Is(err, supervisor.ErrNoDeployment) {
		writeError(w, http.StatusConflict, "no_deployment", "No managed deployment is configured.")
		return
	}
	s.internalError(w, err)
}
