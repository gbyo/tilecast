package api

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/release"
	"github.com/tilecast/tilecast/apps/supervisor/internal/restic"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

// Update and backup operations. The management socket and the Server
// socket share these request types and the error mapping. Every request
// names a version, an archive, or a snapshot that the Supervisor checks
// against signed metadata or its own records; none names an image, a
// package URL, a path, a command, or a unit.

// VersionRequest names a release version.
type VersionRequest struct {
	Version string        `json:"version"`
	Actor   *ActorRequest `json:"actor,omitempty"`
}

// PolicyRequest changes the update policy.
type PolicyRequest struct {
	Channel         string        `json:"channel"`
	PinnedVersion   string        `json:"pinnedVersion"`
	AutomaticChecks bool          `json:"automaticChecks"`
	Actor           *ActorRequest `json:"actor,omitempty"`
}

// ActorOnlyRequest carries only the asserted Studio user.
type ActorOnlyRequest struct {
	Actor *ActorRequest `json:"actor,omitempty"`
}

// ArchiveRequest names one archive of the Server backup root.
type ArchiveRequest struct {
	Archive string        `json:"archive"`
	Actor   *ActorRequest `json:"actor,omitempty"`
}

// RestoreRequest restores an archive. Confirm must be "RESTORE".
type RestoreRequest struct {
	Archive string `json:"archive"`
	Confirm string `json:"confirm"`
}

// CheckRequest checks the repository.
type CheckRequest struct {
	Full  bool          `json:"full"`
	Actor *ActorRequest `json:"actor,omitempty"`
}

// HostKeyRequest reads the host key of an SFTP server.
type HostKeyRequest struct {
	Host string `json:"host"`
	Port int    `json:"port"`
}

// RootRequest approves or removes a local backup root.
type RootRequest struct {
	Root string `json:"root"`
}

// OffsiteRequest configures the off-site destination. Credentials are
// write-only.
type OffsiteRequest struct {
	Destination     restic.Destination `json:"destination"`
	Retention       restic.Retention   `json:"retention"`
	AutomaticCopies bool               `json:"automaticCopies"`
	Create          bool               `json:"create"`
	Password        PasswordRequest    `json:"password"`
	S3Key           S3KeyRequest       `json:"s3Key"`
	Actor           *ActorRequest      `json:"actor,omitempty"`
}

// S3KeyRequest says what happens to the stored S3 access key.
type S3KeyRequest struct {
	Action          string `json:"action"`
	AccessKeyID     string `json:"accessKeyId,omitempty"`
	SecretAccessKey string `json:"secretAccessKey,omitempty"`
}

func (o OffsiteRequest) change() supervisor.OffsiteChange {
	return supervisor.OffsiteChange{
		Destination: o.Destination, Retention: o.Retention, AutomaticCopies: o.AutomaticCopies, Create: o.Create,
		Password: supervisor.CredentialAction(o.Password.Action), NewPassword: o.Password.Value,
		S3Key: supervisor.CredentialAction(o.S3Key.Action), S3AccessKeyID: o.S3Key.AccessKeyID, S3SecretKey: o.S3Key.SecretAccessKey,
	}
}

// writeOperationError maps the errors of update and backup operations.
// It reports whether it wrote a response.
func writeOperationError(w http.ResponseWriter, err error) bool {
	var coded *jobs.CodedError
	switch {
	case err == nil:
		return false
	case hostOperationError(w, err):
		return true
	case errors.Is(err, jobs.ErrBusy):
		writeError(w, http.StatusConflict, "operation_in_progress", "Another maintenance operation is running. Wait for it to finish.")
	case errors.Is(err, supervisor.ErrNoDeployment):
		writeError(w, http.StatusConflict, "no_deployment", "No managed deployment is configured.")
	case errors.Is(err, supervisor.ErrUpdatePending):
		writeError(w, http.StatusConflict, "update_pending", "An update is in progress or needs recovery.")
	case errors.Is(err, supervisor.ErrNetworkPending):
		writeError(w, http.StatusConflict, "network_change_pending", "A network change is not finished. Confirm or cancel it first.")
	case errors.Is(err, supervisor.ErrUpdateChanged):
		writeError(w, http.StatusConflict, "update_changed", "The available update changed. Check for updates again.")
	case errors.Is(err, supervisor.ErrNoUpdateRecord):
		writeError(w, http.StatusNotFound, "no_update_recovery", "No interrupted update needs recovery.")
	case errors.Is(err, supervisor.ErrNoDestination):
		writeError(w, http.StatusConflict, "no_destination", "No off-site backup destination is configured.")
	case errors.Is(err, restic.ErrUnavailable):
		writeError(w, http.StatusServiceUnavailable, "restic_unavailable", "Restic "+restic.MinimumVersion+" or later is not installed on the host.")
	case errors.Is(err, deployment.ErrInvalid):
		writeError(w, http.StatusUnprocessableEntity, "invalid_setting", strings.TrimPrefix(err.Error(), deployment.ErrInvalid.Error()+": "))
	case errors.Is(err, restic.ErrInvalid):
		writeError(w, http.StatusUnprocessableEntity, "invalid_destination", strings.TrimPrefix(err.Error(), restic.ErrInvalid.Error()+": "))
	case errors.Is(err, restic.ErrUnreachable):
		writeError(w, http.StatusBadGateway, "destination_unreachable", "The destination could not be reached.")
	case errors.Is(err, release.ErrNotConfigured), errors.Is(err, release.ErrMetadataExpired), errors.Is(err, release.ErrMetadataInvalid),
		errors.Is(err, release.ErrUnreachable), errors.Is(err, release.ErrUnknownRelease):
		failure := supervisor.ClassifyRelease(err)
		writeError(w, http.StatusBadGateway, failure.Code, failure.Message)
	case errors.As(err, &coded):
		writeError(w, http.StatusConflict, coded.Code, coded.Message)
	default:
		return false
	}
	return true
}

func registerUpdateRoutes(mux *http.ServeMux, s *Server) {
	mux.HandleFunc("GET /v1/updates", s.updates)
	mux.HandleFunc("POST /v1/updates/check", s.checkUpdates)
	mux.HandleFunc("POST /v1/updates/plan", s.planUpdate)
	mux.HandleFunc("POST /v1/updates/install", s.installUpdate)
	mux.HandleFunc("PUT /v1/updates/policy", s.updatePolicy)
	mux.HandleFunc("POST /v1/updates/recover", s.recoverUpdate)
	mux.HandleFunc("POST /v1/supervisor-update", s.supervisorUpdate)
	mux.HandleFunc("GET /v1/backups", s.localArchives)
	mux.HandleFunc("POST /v1/backups/create", s.createBackup)
	mux.HandleFunc("POST /v1/backups/verify", s.verifyBackup)
	mux.HandleFunc("POST /v1/backups/restore/plan", s.planRestore)
	mux.HandleFunc("POST /v1/backups/restore", s.restoreBackup)
	mux.HandleFunc("GET /v1/backups/recovery-points", s.recoveryPoints)
	mux.HandleFunc("GET /v1/backups/roots", s.roots)
	mux.HandleFunc("POST /v1/backups/roots", s.approveRoot)
	mux.HandleFunc("DELETE /v1/backups/roots", s.removeRoot)
	mux.HandleFunc("GET /v1/backups/offsite", s.offsite)
	mux.HandleFunc("PUT /v1/backups/offsite", s.configureOffsite)
	mux.HandleFunc("DELETE /v1/backups/offsite", s.removeOffsite)
	mux.HandleFunc("POST /v1/backups/offsite/host-key", s.hostKey)
	mux.HandleFunc("POST /v1/backups/offsite/client-key", s.clientKey)
	mux.HandleFunc("POST /v1/backups/offsite/copy", s.copyOffsite)
	mux.HandleFunc("POST /v1/backups/offsite/check", s.checkOffsite)
	mux.HandleFunc("GET /v1/backups/offsite/snapshots", s.offsiteSnapshots)
	mux.HandleFunc("POST /v1/backups/offsite/snapshots/{id}/stage", s.stageSnapshot)
	mux.HandleFunc("POST /v1/backups/offsite/prune", s.pruneOffsite)
	mux.HandleFunc("POST /v1/backups/offsite/unlock", s.unlockOffsite)
}

func (s *Server) local(r *http.Request) supervisor.Origin { return supervisor.Local(requesterOf(r)) }

func (s *Server) updates(w http.ResponseWriter, _ *http.Request) {
	view, err := s.supervisor.Updates()
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, view)
}

func (s *Server) checkUpdates(w http.ResponseWriter, r *http.Request) {
	var body emptyRequest
	if !decode(w, r, &body) {
		return
	}
	check, err := s.supervisor.CheckUpdates(r.Context())
	if writeOperationError(w, err) {
		return
	}
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, check)
}

func (s *Server) planUpdate(w http.ResponseWriter, r *http.Request) {
	var body VersionRequest
	if !decode(w, r, &body) {
		return
	}
	plan, err := s.supervisor.PlanUpdate(r.Context(), body.Version)
	if writeOperationError(w, err) {
		return
	}
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, plan)
}

func (s *Server) installUpdate(w http.ResponseWriter, r *http.Request) {
	var body VersionRequest
	if !decode(w, r, &body) {
		return
	}
	job, err := s.supervisor.StartUpdate(s.local(r), body.Version)
	s.writeOperationJob(w, job, err)
}

func (s *Server) updatePolicy(w http.ResponseWriter, r *http.Request) {
	var body PolicyRequest
	if !decode(w, r, &body) {
		return
	}
	policy, err := s.supervisor.SetUpdatePolicy(r.Context(), supervisor.UpdatePolicy{Channel: body.Channel, PinnedVersion: body.PinnedVersion, AutomaticChecks: body.AutomaticChecks})
	if writeOperationError(w, err) {
		return
	}
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, policy)
}

func (s *Server) recoverUpdate(w http.ResponseWriter, r *http.Request) {
	var body emptyRequest
	if !decode(w, r, &body) {
		return
	}
	job, err := s.supervisor.RecoverUpdateNow(s.local(r))
	s.writeOperationJob(w, job, err)
}

func (s *Server) supervisorUpdate(w http.ResponseWriter, r *http.Request) {
	var body VersionRequest
	if !decode(w, r, &body) {
		return
	}
	job, err := s.supervisor.StartSupervisorUpdate(s.local(r), body.Version)
	s.writeOperationJob(w, job, err)
}

func (s *Server) localArchives(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
	defer cancel()
	archives, err := s.supervisor.LocalArchives(ctx)
	if writeOperationError(w, err) {
		return
	}
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, archives)
}

func (s *Server) createBackup(w http.ResponseWriter, r *http.Request) {
	var body emptyRequest
	if !decode(w, r, &body) {
		return
	}
	job, err := s.supervisor.CreateLocalBackup(s.local(r))
	s.writeOperationJob(w, job, err)
}

func (s *Server) verifyBackup(w http.ResponseWriter, r *http.Request) {
	var body ArchiveRequest
	if !decode(w, r, &body) {
		return
	}
	job, err := s.supervisor.VerifyLocalArchive(s.local(r), body.Archive)
	s.writeOperationJob(w, job, err)
}

func (s *Server) planRestore(w http.ResponseWriter, r *http.Request) {
	var body ArchiveRequest
	if !decode(w, r, &body) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Minute)
	defer cancel()
	plan, err := s.supervisor.PlanLocalRestore(ctx, body.Archive)
	if writeOperationError(w, err) {
		return
	}
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, plan)
}

func (s *Server) restoreBackup(w http.ResponseWriter, r *http.Request) {
	var body RestoreRequest
	if !decode(w, r, &body) {
		return
	}
	if body.Confirm != "RESTORE" {
		writeError(w, http.StatusBadRequest, "confirmation_required", `Send "confirm": "RESTORE" to replace the database and media.`)
		return
	}
	job, err := s.supervisor.RestoreLocalArchive(s.local(r), body.Archive)
	s.writeOperationJob(w, job, err)
}

func (s *Server) recoveryPoints(w http.ResponseWriter, _ *http.Request) {
	writeData(w, http.StatusOK, s.supervisor.ProtectedRecoveryPoints())
}

func (s *Server) roots(w http.ResponseWriter, _ *http.Request) {
	roots := s.supervisor.ApprovedRoots()
	if roots == nil {
		roots = []string{}
	}
	writeData(w, http.StatusOK, roots)
}

func (s *Server) approveRoot(w http.ResponseWriter, r *http.Request) {
	var body RootRequest
	if !decode(w, r, &body) {
		return
	}
	roots, err := s.supervisor.ApproveRoot(body.Root)
	if writeOperationError(w, err) {
		return
	}
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, roots)
}

func (s *Server) removeRoot(w http.ResponseWriter, r *http.Request) {
	var body RootRequest
	if !decode(w, r, &body) {
		return
	}
	roots, err := s.supervisor.RemoveRoot(body.Root)
	if writeOperationError(w, err) {
		return
	}
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, roots)
}

func (s *Server) offsite(w http.ResponseWriter, r *http.Request) {
	view, err := s.supervisor.Offsite(r.Context())
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, view)
}

func (s *Server) configureOffsite(w http.ResponseWriter, r *http.Request) {
	var body OffsiteRequest
	if !decode(w, r, &body) {
		return
	}
	job, err := s.supervisor.ConfigureOffsite(s.local(r), body.change())
	s.writeOperationJob(w, job, err)
}

func (s *Server) removeOffsite(w http.ResponseWriter, r *http.Request) {
	var body emptyRequest
	if !decode(w, r, &body) {
		return
	}
	err := s.supervisor.RemoveOffsite()
	if writeOperationError(w, err) {
		return
	}
	if err != nil {
		s.internalError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) hostKey(w http.ResponseWriter, r *http.Request) {
	var body HostKeyRequest
	if !decode(w, r, &body) {
		return
	}
	key, err := s.supervisor.ScanHostKey(r.Context(), body.Host, body.Port)
	if writeOperationError(w, err) {
		return
	}
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, key)
}

func (s *Server) clientKey(w http.ResponseWriter, r *http.Request) {
	var body emptyRequest
	if !decode(w, r, &body) {
		return
	}
	key, err := s.supervisor.EnsureClientKey()
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, map[string]string{"publicKey": key})
}

func (s *Server) copyOffsite(w http.ResponseWriter, r *http.Request) {
	var body ArchiveRequest
	if !decode(w, r, &body) {
		return
	}
	job, err := s.supervisor.Replicate(s.local(r), body.Archive)
	s.writeOperationJob(w, job, err)
}

func (s *Server) checkOffsite(w http.ResponseWriter, r *http.Request) {
	var body CheckRequest
	if !decode(w, r, &body) {
		return
	}
	job, err := s.supervisor.CheckOffsite(s.local(r), body.Full)
	s.writeOperationJob(w, job, err)
}

func (s *Server) offsiteSnapshots(w http.ResponseWriter, r *http.Request) {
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

func (s *Server) stageSnapshot(w http.ResponseWriter, r *http.Request) {
	var body emptyRequest
	if !decode(w, r, &body) {
		return
	}
	job, err := s.supervisor.StageSnapshot(s.local(r), r.PathValue("id"))
	s.writeOperationJob(w, job, err)
}

func (s *Server) pruneOffsite(w http.ResponseWriter, r *http.Request) {
	var body emptyRequest
	if !decode(w, r, &body) {
		return
	}
	job, err := s.supervisor.PruneOffsite(s.local(r))
	s.writeOperationJob(w, job, err)
}

func (s *Server) unlockOffsite(w http.ResponseWriter, r *http.Request) {
	var body emptyRequest
	if !decode(w, r, &body) {
		return
	}
	job, err := s.supervisor.UnlockOffsite(s.local(r))
	s.writeOperationJob(w, job, err)
}

func (s *Server) writeOperationJob(w http.ResponseWriter, job state.Job, err error) {
	if err == nil {
		writeData(w, http.StatusAccepted, job)
		return
	}
	if writeOperationError(w, err) {
		return
	}
	s.writeJob(w, job, err)
}
