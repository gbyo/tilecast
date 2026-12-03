package httpapi

import (
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/managed"
)

// First-run recovery on a fresh Tilecast Managed installation: instead of
// creating the first Owner, Studio restores an existing installation from
// a local archive or an off-site repository.
//
// There is no account yet, so the setup code is the proof of a local
// administrator. The Server verifies it without consuming it, and only
// then asks the Supervisor for a recovery session. Studio keeps the
// session token in memory and sends it in the X-Tilecast-Recovery header,
// which a cross-site form cannot set, so the header is also the CSRF
// defence. The Server checks only its shape; the Supervisor checks the
// token, its expiry, and that the installation is still fresh. The token
// never reaches a log, a URL, or the database.

var recoveryTokenPattern = regexp.MustCompile(`^tc_recovery_[0-9a-f]{64}$`)

// restoreAvailable says whether Studio may offer a first-run restore.
func (s *server) restoreAvailable() bool {
	return s.auth.SetupCodeRequired() && s.managedLink.Supports("recovery-session")
}

func (s *server) openRecoverySession(w http.ResponseWriter, r *http.Request) {
	var body setupCodeRequest
	if err := decodeJSONLimit(w, r, &body, 1<<10); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if !s.restoreAvailable() {
		writeError(w, http.StatusNotFound, "restore_unavailable", "This installation cannot restore another installation.")
		return
	}
	if err := s.auth.VerifySetupCode(r.Context(), body.SetupCode); err != nil {
		s.writeSetupCodeError(w, r, err)
		return
	}
	session, err := s.managedLink.OpenRecoverySession(r.Context())
	if err != nil {
		s.writeRecoveryError(w, r, err)
		return
	}
	s.logger.Info("first-run recovery session opened")
	writeJSON(w, http.StatusCreated, map[string]any{"data": session})
}

// recoveryToken returns the session token of the request, or answers 401.
func (s *server) recoveryToken(w http.ResponseWriter, r *http.Request) (string, bool) {
	token, ok := s.recoveryJobToken(w, r)
	if !ok {
		return "", false
	}
	required, err := s.auth.SetupRequired(r.Context())
	if err != nil || !required {
		writeError(w, http.StatusUnauthorized, "recovery_unauthorized", "The recovery session is not valid. Enter the setup code again.")
		return "", false
	}
	return token, true
}

// Job polling is read-only and may continue across a Server restart;
// all other recovery endpoints also check that no account exists.
func (s *server) recoveryJobToken(w http.ResponseWriter, r *http.Request) (string, bool) {
	token := r.Header.Get(managed.RecoveryHeader)
	if !recoveryTokenPattern.MatchString(token) || !s.managedLink.Managed() {
		writeError(w, http.StatusUnauthorized, "recovery_unauthorized", "The recovery session is not valid. Enter the setup code again.")
		return "", false
	}
	return token, true
}

func (s *server) endRecoverySession(w http.ResponseWriter, r *http.Request) {
	token, ok := s.recoveryToken(w, r)
	if !ok {
		return
	}
	if err := s.managedLink.EndRecoverySession(r.Context(), token); err != nil {
		s.writeRecoveryError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) recoveryArchives(w http.ResponseWriter, r *http.Request) {
	token, ok := s.recoveryToken(w, r)
	if !ok {
		return
	}
	archives, err := s.managedLink.RecoveryArchives(r.Context(), token)
	if err != nil {
		s.writeRecoveryError(w, r, err)
		return
	}
	if archives == nil {
		archives = []managed.LocalArchive{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": archives})
}

func (s *server) recoveryOffsite(w http.ResponseWriter, r *http.Request) {
	token, ok := s.recoveryToken(w, r)
	if !ok {
		return
	}
	value, err := s.managedLink.RecoveryOffsite(r.Context(), token)
	if err != nil {
		s.writeRecoveryError(w, r, err)
		return
	}
	if value.ApprovedRoots == nil {
		value.ApprovedRoots = []string{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": value})
}

// recoveryRepositoryBody connects an existing repository. It has no
// create flag and no retention: a recovery never creates or prunes one.
type recoveryRepositoryBody struct {
	Destination managed.Destination `json:"destination"`
	Password    string              `json:"password"`
	S3Key       struct {
		AccessKeyID     string `json:"accessKeyId"`
		SecretAccessKey string `json:"secretAccessKey"`
	} `json:"s3Key"`
}

func (s *server) connectRecoveryRepository(w http.ResponseWriter, r *http.Request) {
	token, ok := s.recoveryToken(w, r)
	if !ok {
		return
	}
	var body recoveryRepositoryBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if body.Password == "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_setting", "Enter the repository password.")
		return
	}
	change := managed.OffsiteChange{
		Destination: body.Destination,
		Password:    managed.PasswordChange{Action: "replace", Value: body.Password},
		S3Key:       managed.S3KeyChange{Action: "keep"},
	}
	if body.Destination.Type == "s3" {
		change.S3Key = managed.S3KeyChange{Action: "replace", AccessKeyID: body.S3Key.AccessKeyID, SecretAccessKey: body.S3Key.SecretAccessKey}
	}
	job, err := s.managedLink.ConnectRecoveryRepository(r.Context(), token, change)
	if err != nil {
		s.writeRecoveryError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"data": job})
}

func (s *server) recoveryHostKey(w http.ResponseWriter, r *http.Request) {
	token, ok := s.recoveryToken(w, r)
	if !ok {
		return
	}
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
	value, err := s.managedLink.RecoveryHostKey(r.Context(), token, strings.ToLower(body.Host), body.Port)
	if err != nil {
		s.writeRecoveryError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": value})
}

func (s *server) recoverableInstallations(w http.ResponseWriter, r *http.Request) {
	token, ok := s.recoveryToken(w, r)
	if !ok {
		return
	}
	found, err := s.managedLink.RecoverableInstallations(r.Context(), token)
	if err != nil {
		s.writeRecoveryError(w, r, err)
		return
	}
	if found == nil {
		found = []managed.RecoverableInstallation{}
	}
	for i := range found {
		if found[i].ReenterCredentials == nil {
			found[i].ReenterCredentials = []string{}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": found})
}

// recoveryRestoreBody names what replaces this installation. Studio names
// a local archive by its catalog ID; the Server turns it into the file
// name, so a file name never comes from the browser.
type recoveryRestoreBody struct {
	Source                 string    `json:"source"`
	ArchiveID              uuid.UUID `json:"archiveId"`
	InstallationID         uuid.UUID `json:"installationId"`
	PresentationNetworkKey string    `json:"presentationNetworkKey"`
	Confirm                string    `json:"confirm"`
}

var presentationKeyPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

func (s *server) restoreInstallation(w http.ResponseWriter, r *http.Request) {
	token, ok := s.recoveryToken(w, r)
	if !ok {
		return
	}
	var body recoveryRestoreBody
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if body.Confirm != "RESTORE" {
		writeError(w, http.StatusUnprocessableEntity, "confirmation_required", "Type RESTORE to replace this installation.")
		return
	}
	request := managed.InstallationRestore{Source: body.Source}
	switch body.Source {
	case "local":
		if body.ArchiveID == uuid.Nil || body.InstallationID != uuid.Nil {
			writeError(w, http.StatusUnprocessableEntity, "invalid_setting", "Choose one local archive.")
			return
		}
		key := strings.ToLower(strings.TrimSpace(body.PresentationNetworkKey))
		if key != "" && !presentationKeyPattern.MatchString(key) {
			writeError(w, http.StatusUnprocessableEntity, "invalid_setting", "The Presentation Network key is 64 hexadecimal digits.")
			return
		}
		archives, err := s.managedLink.RecoveryArchives(r.Context(), token)
		if err != nil {
			s.writeRecoveryError(w, r, err)
			return
		}
		for _, archive := range archives {
			if archive.ID == body.ArchiveID.String() {
				request.Archive = archive.FileName
			}
		}
		if request.Archive == "" {
			writeError(w, http.StatusNotFound, "archive_not_found", "The archive does not exist.")
			return
		}
		request.PresentationNetworkKey = key
	case "offsite":
		if body.InstallationID == uuid.Nil || body.ArchiveID != uuid.Nil || body.PresentationNetworkKey != "" {
			writeError(w, http.StatusUnprocessableEntity, "invalid_setting", "Choose one installation of the repository.")
			return
		}
		request.InstallationID = body.InstallationID.String()
	default:
		writeError(w, http.StatusUnprocessableEntity, "invalid_setting", "source must be local or offsite.")
		return
	}
	job, err := s.managedLink.RestoreInstallation(r.Context(), token, request)
	if err != nil {
		s.writeRecoveryError(w, r, err)
		return
	}
	s.logger.Info("first-run restore started", "source", request.Source, "job", job.ID)
	writeJSON(w, http.StatusAccepted, map[string]any{"data": job})
}

func (s *server) recoveryJob(w http.ResponseWriter, r *http.Request) {
	token, ok := s.recoveryJobToken(w, r)
	if !ok {
		return
	}
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusNotFound, "job_not_found", "The maintenance job does not exist.")
		return
	}
	job, err := s.managedLink.RecoveryJob(r.Context(), token, id.String())
	if err != nil {
		s.writeRecoveryError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": job})
}

// writeRecoveryError adds the recovery refusals to the managed errors.
func (s *server) writeRecoveryError(w http.ResponseWriter, r *http.Request, err error) {
	var apiErr *managed.APIError
	if errors.As(err, &apiErr) {
		switch apiErr.Code {
		case "recovery_unauthorized":
			writeError(w, http.StatusUnauthorized, "recovery_unauthorized", "The recovery session is not valid. Enter the setup code again.")
			return
		case "recovery_unavailable":
			writeError(w, http.StatusConflict, "restore_unavailable", "This installation is no longer fresh, so it cannot be replaced by a restore.")
			return
		case "transaction_pending":
			writeError(w, http.StatusConflict, "transaction_pending", "Another host operation is unfinished. Run tilecast-admin status on the host.")
			return
		}
	}
	s.writeManagedError(w, r, err)
}

// writeSetupCodeError answers a setup code that did not verify.
func (s *server) writeSetupCodeError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, auth.ErrSetupCodeNotUsed):
		writeError(w, http.StatusNotFound, "setup_code_not_used", err.Error())
	case errors.Is(err, auth.ErrSetupComplete):
		writeError(w, http.StatusConflict, "setup_complete", err.Error())
	case errors.Is(err, auth.ErrSetupCodeRequired):
		writeError(w, http.StatusForbidden, "setup_code_required", err.Error())
	case errors.Is(err, auth.ErrSetupCodeInvalid):
		writeError(w, http.StatusForbidden, "setup_code_invalid", err.Error())
	case errors.Is(err, auth.ErrSetupCodeExpired):
		writeError(w, http.StatusForbidden, "setup_code_expired", err.Error())
	case errors.Is(err, auth.ErrSetupCodeLocked):
		writeError(w, http.StatusTooManyRequests, "setup_code_locked", err.Error())
	default:
		s.internalError(w, r, err)
	}
}
