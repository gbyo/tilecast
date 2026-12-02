package httpapi

import (
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/tilecast/tilecast/apps/server/internal/backup"
	"github.com/tilecast/tilecast/apps/server/internal/managed"
)

// Managed updates and off-site backups. Studio names a release version, an
// archive of the Server catalog by its ID, or a snapshot ID; the Server
// turns an archive ID into the file name the Supervisor expects, and the
// Supervisor checks every value again. Updates need the Owner role;
// backups need system.backups, which only the Owner role holds. Every
// change needs CSRF and the operations rate limit, and the ones that stop
// the Server or store a credential also need the current password.

var versionPattern = regexp.MustCompile(`^(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})(-beta\.[1-9][0-9]{0,3})?$`)

func (s *server) managedUpdates(w http.ResponseWriter, r *http.Request) {
	value, err := s.managedLink.Updates(r.Context())
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	if value.History == nil {
		value.History = []managed.UpdateResult{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": value})
}

func (s *server) checkManagedUpdates(w http.ResponseWriter, r *http.Request) {
	var body struct{}
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	// Release provenance and disk inspection can exceed the normal HTTP deadline.
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(7 * time.Minute))
	value, err := s.managedLink.CheckUpdates(r.Context(), actorFor(r))
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": value})
}

type versionBody struct {
	Version string `json:"version"`
}

func (s *server) planManagedUpdate(w http.ResponseWriter, r *http.Request) {
	var body versionBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if body.Version != "" && !versionPattern.MatchString(body.Version) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_setting", "version must be a release version.")
		return
	}
	// Release provenance and disk inspection can exceed the normal HTTP deadline.
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(7 * time.Minute))
	value, err := s.managedLink.PlanUpdate(r.Context(), body.Version)
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	if value.Checks == nil {
		value.Checks = []managed.PlanItem{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": value})
}

type confirmedVersionBody struct {
	Version  string `json:"version"`
	Password string `json:"password"`
}

// reauthenticate checks the current password of the acting Owner.
func (s *server) reauthenticate(w http.ResponseWriter, r *http.Request, password string) bool {
	principal, ok := principalOf(r)
	if !ok || password == "" || !s.auth.VerifyCurrentPassword(r.Context(), principal.User.ID, password) {
		writeError(w, http.StatusUnauthorized, "reauthentication_required", "Confirm your current password to continue.")
		return false
	}
	return true
}

func (s *server) installManagedUpdate(w http.ResponseWriter, r *http.Request) {
	var body confirmedVersionBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if !versionPattern.MatchString(body.Version) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_setting", "version must be a release version.")
		return
	}
	if !s.reauthenticate(w, r, body.Password) {
		return
	}
	job, err := s.managedLink.InstallUpdate(r.Context(), body.Version, actorFor(r))
	s.recordManagedOperation(r, "system.managed.update_requested", job, err)
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"data": job})
}

type policyBody struct {
	Channel         string `json:"channel"`
	PinnedVersion   string `json:"pinnedVersion"`
	AutomaticChecks bool   `json:"automaticChecks"`
}

func (s *server) setManagedUpdatePolicy(w http.ResponseWriter, r *http.Request) {
	var body policyBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if body.Channel != "stable" && body.Channel != "beta" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_setting", "channel must be stable or beta.")
		return
	}
	if body.PinnedVersion != "" && !versionPattern.MatchString(body.PinnedVersion) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_setting", "pinnedVersion must be a release version.")
		return
	}
	// The Supervisor call can run past the normal HTTP deadline.
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(7 * time.Minute))
	value, err := s.managedLink.SetUpdatePolicy(r.Context(), managed.PolicyRequest{Channel: body.Channel, PinnedVersion: body.PinnedVersion, AutomaticChecks: body.AutomaticChecks, Actor: actorFor(r)})
	s.recordManagedOperation(r, "system.managed.update_policy_changed", managed.Job{}, err)
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": value})
}

type passwordBody struct {
	Password string `json:"password"`
}

func (s *server) recoverManagedUpdate(w http.ResponseWriter, r *http.Request) {
	var body passwordBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if !s.reauthenticate(w, r, body.Password) {
		return
	}
	job, err := s.managedLink.RecoverUpdate(r.Context(), actorFor(r))
	s.recordManagedOperation(r, "system.managed.update_recovery_requested", job, err)
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"data": job})
}

func (s *server) updateManagedSupervisor(w http.ResponseWriter, r *http.Request) {
	var body confirmedVersionBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if !versionPattern.MatchString(body.Version) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_setting", "version must be a release version.")
		return
	}
	if !s.reauthenticate(w, r, body.Password) {
		return
	}
	job, err := s.managedLink.UpdateSupervisor(r.Context(), body.Version, actorFor(r))
	s.recordManagedOperation(r, "system.managed.supervisor_update_requested", job, err)
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"data": job})
}

func (s *server) managedRecoveryPoints(w http.ResponseWriter, r *http.Request) {
	value, err := s.managedLink.RecoveryPoints(r.Context())
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	if value == nil {
		value = []managed.UpdateResult{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": value})
}

func (s *server) managedOffsite(w http.ResponseWriter, r *http.Request) {
	value, err := s.managedLink.Offsite(r.Context())
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	if value.ApprovedRoots == nil {
		value.ApprovedRoots = []string{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": value})
}

type offsiteBody struct {
	Destination     managed.Destination `json:"destination"`
	Retention       managed.Retention   `json:"retention"`
	AutomaticCopies bool                `json:"automaticCopies"`
	Create          bool                `json:"create"`
	Password        struct {
		Action string `json:"action"`
		Value  string `json:"value"`
	} `json:"password"`
	S3Key struct {
		Action          string `json:"action"`
		AccessKeyID     string `json:"accessKeyId"`
		SecretAccessKey string `json:"secretAccessKey"`
	} `json:"s3Key"`
	CurrentPassword string `json:"currentPassword"`
}

func (s *server) configureManagedOffsite(w http.ResponseWriter, r *http.Request) {
	var body offsiteBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	switch body.Password.Action {
	case "keep", "replace":
	default:
		writeError(w, http.StatusUnprocessableEntity, "invalid_setting", "password.action must be keep or replace.")
		return
	}
	if body.Destination.Type == "s3" {
		switch body.S3Key.Action {
		case "keep", "replace":
		default:
			writeError(w, http.StatusUnprocessableEntity, "invalid_setting", "s3Key.action must be keep or replace.")
			return
		}
	} else {
		body.S3Key.Action = "keep"
	}
	if !s.reauthenticate(w, r, body.CurrentPassword) {
		return
	}
	change := managed.OffsiteChange{
		Destination: body.Destination, Retention: body.Retention, AutomaticCopies: body.AutomaticCopies, Create: body.Create,
		Password: managed.PasswordChange{Action: body.Password.Action, Value: body.Password.Value},
		S3Key:    managed.S3KeyChange{Action: body.S3Key.Action, AccessKeyID: body.S3Key.AccessKeyID, SecretAccessKey: body.S3Key.SecretAccessKey},
		Actor:    actorFor(r),
	}
	job, err := s.managedLink.ConfigureOffsite(r.Context(), change)
	s.recordManagedOperation(r, "system.managed.offsite_configured", job, err)
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"data": job})
}

type hostKeyBody struct {
	Host string `json:"host"`
	Port int    `json:"port"`
}

func (s *server) scanManagedHostKey(w http.ResponseWriter, r *http.Request) {
	var body hostKeyBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if body.Host == "" || len(body.Host) > 253 || body.Port < 1 || body.Port > 65535 {
		writeError(w, http.StatusUnprocessableEntity, "invalid_setting", "Enter a host name and a port.")
		return
	}
	// The Supervisor call can run past the normal HTTP deadline.
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(7 * time.Minute))
	value, err := s.managedLink.ScanHostKey(r.Context(), strings.ToLower(body.Host), body.Port)
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": value})
}

type archiveBody struct {
	ArchiveID uuid.UUID `json:"archiveId"`
}

// copyManagedOffsite copies an archive of the Server catalog. Studio names
// the catalog ID; a file name never comes from the browser.
func (s *server) copyManagedOffsite(w http.ResponseWriter, r *http.Request) {
	var body archiveBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	archive, err := s.backups.Get(r.Context(), body.ArchiveID)
	if errors.Is(err, backup.ErrArchiveNotFound) {
		writeError(w, http.StatusNotFound, "backup_not_found", "The backup does not exist.")
		return
	}
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	if archive.Status != "complete" || archive.Verification != "verified" {
		writeError(w, http.StatusConflict, "backup_not_usable", "Only a complete, verified backup can be copied off-site.")
		return
	}
	job, err := s.managedLink.CopyOffsite(r.Context(), archive.FileName, actorFor(r))
	s.recordManagedOperation(r, "system.managed.offsite_copy_requested", job, err)
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"data": job})
}

type checkBody struct {
	Full bool `json:"full"`
}

func (s *server) checkManagedOffsite(w http.ResponseWriter, r *http.Request) {
	var body checkBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	job, err := s.managedLink.CheckOffsite(r.Context(), body.Full, actorFor(r))
	s.recordManagedOperation(r, "system.managed.offsite_check_requested", job, err)
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"data": job})
}

func (s *server) managedSnapshots(w http.ResponseWriter, r *http.Request) {
	// The Supervisor call can run past the normal HTTP deadline.
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(7 * time.Minute))
	value, err := s.managedLink.Snapshots(r.Context())
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	if value == nil {
		value = []managed.OffsiteSnapshot{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": value})
}

var snapshotPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

func (s *server) stageManagedSnapshot(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if !snapshotPattern.MatchString(id) {
		writeError(w, http.StatusNotFound, "snapshot_not_found", "The snapshot does not exist.")
		return
	}
	var body struct{}
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	job, err := s.managedLink.StageSnapshot(r.Context(), id, actorFor(r))
	s.recordManagedOperation(r, "system.managed.offsite_restore_staged", job, err)
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"data": job})
}

func (s *server) pruneManagedOffsite(w http.ResponseWriter, r *http.Request) {
	var body struct{}
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	job, err := s.managedLink.PruneOffsite(r.Context(), actorFor(r))
	s.recordManagedOperation(r, "system.managed.offsite_prune_requested", job, err)
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"data": job})
}
