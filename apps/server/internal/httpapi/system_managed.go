package httpapi

import (
	"context"
	"errors"
	"net/http"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/tilecast/tilecast/apps/server/internal/audit"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/config"
	"github.com/tilecast/tilecast/apps/server/internal/managed"
	"github.com/tilecast/tilecast/apps/server/internal/version"
)

// Installation methods.
const (
	installationManaged   = "managed"
	installationContainer = "container"
)

// Overall health of an installation.
const (
	healthHealthy   = "healthy"
	healthAttention = "attention"
	healthCritical  = "critical"
	healthUnknown   = "unknown"
)

// studioManagedOperations are the Supervisor operations Studio uses. The
// installation offers the ones the negotiated protocol includes.
var studioManagedOperations = []string{"diagnostics", "jobs", "logs", "repair", "restart", "email-settings", "tuning-settings", "resources", "network", "network-change", "network-cloudflare"}

// requireStudioSession admits only a Tilecast Studio browser session. Host
// management is not available to integration tokens, OAuth grants, the
// remote CLI, plugins, MCP tools, or Players, whatever their scope.
func (s *server) requireStudioSession(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		principal, ok := principalOf(r)
		if !ok {
			writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
			return
		}
		if principal.CredentialKind != auth.CredentialKindSession {
			writeError(w, http.StatusForbidden, "studio_session_required", "System management is available only in Tilecast Studio.")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// requireOwner admits only the built-in Owner role. Host operations and
// installation configuration changes are an Owner identity check, in
// addition to the system.manage capability, because they can make the
// installation unavailable to everyone.
func (s *server) requireOwner(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		principal, ok := principalOf(r)
		if !ok {
			writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
			return
		}
		if principal.User.Role != auth.RoleOwner {
			writeError(w, http.StatusForbidden, "owner_required", "Only an Owner can manage the installation.")
			return
		}
		next.ServeHTTP(w, r)
	})
}

type installationConnection struct {
	State         managed.LinkState `json:"state"`
	Reason        string            `json:"reason,omitempty"`
	CheckedAt     time.Time         `json:"checkedAt"`
	LastContactAt *time.Time        `json:"lastContactAt,omitempty"`
}

type installationSupervisor struct {
	Version  string `json:"version,omitempty"`
	Protocol int    `json:"protocol,omitempty"`
}

type installationRelease struct {
	// Verification is verified, unverified, not_applicable (Tilecast
	// Container verifies nothing itself), or unknown.
	Verification string     `json:"verification"`
	Channel      string     `json:"channel"`
	Version      string     `json:"version"`
	Commit       string     `json:"commit,omitempty"`
	VerifiedAt   *time.Time `json:"verifiedAt,omitempty"`
}

type installationServer struct {
	Version       string `json:"version"`
	Channel       string `json:"channel"`
	Commit        string `json:"commit"`
	BuildDate     string `json:"buildDate"`
	UptimeSeconds int64  `json:"uptimeSeconds"`
}

type installationCheck struct {
	ID     string `json:"id"`
	Status string `json:"status"`
}

type installationStatus struct {
	Method      string                  `json:"method"`
	Health      string                  `json:"health"`
	Server      installationServer      `json:"server"`
	Connection  *installationConnection `json:"connection,omitempty"`
	Supervisor  *installationSupervisor `json:"supervisor,omitempty"`
	Release     installationRelease     `json:"release"`
	Deployment  *managed.Deployment     `json:"deployment,omitempty"`
	Operations  []string                `json:"operations"`
	RunningJob  *managed.Job            `json:"runningJob,omitempty"`
	Issues      []managed.Issue         `json:"issues"`
	Services    []managed.Service       `json:"services"`
	Checks      []installationCheck     `json:"checks"`
	CheckedAt   time.Time               `json:"checkedAt"`
	Maintenance bool                    `json:"maintenance"`
}

// localChecks are the facts the Server observes itself, on both
// installation methods.
func (s *server) localChecks(ctx context.Context) []installationCheck {
	checks := []installationCheck{{ID: "server", Status: "pass"}}
	pingCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	if err := s.db.Ping(pingCtx); err != nil {
		checks = append(checks, installationCheck{ID: "database", Status: "fail"})
	} else {
		checks = append(checks, installationCheck{ID: "database", Status: "pass"})
	}
	switch {
	case s.media == nil:
		checks = append(checks, installationCheck{ID: "media", Status: "skip"})
	default:
		diagnostics, err := s.media.Diagnostics()
		if err != nil || diagnostics["ffmpegAvailable"] != true || diagnostics["ffprobeAvailable"] != true {
			checks = append(checks, installationCheck{ID: "media", Status: "fail"})
		} else {
			checks = append(checks, installationCheck{ID: "media", Status: "pass"})
		}
	}
	return checks
}

func (s *server) systemInstallation(w http.ResponseWriter, r *http.Request) {
	status := installationStatus{
		Method: installationContainer,
		Server: installationServer{
			Version: version.Display(), Channel: version.Channel, Commit: version.Commit, BuildDate: version.Date,
			UptimeSeconds: int64(time.Since(s.startedAt).Seconds()),
		},
		Release:    installationRelease{Verification: "not_applicable", Channel: version.Channel, Version: version.Display()},
		Operations: []string{},
		Issues:     []managed.Issue{},
		Services:   []managed.Service{},
		Checks:     s.localChecks(r.Context()),
		CheckedAt:  time.Now().UTC(),
	}
	localFailure := slices.ContainsFunc(status.Checks, func(c installationCheck) bool { return c.Status == "fail" })
	if !s.managedLink.Managed() {
		status.Health = healthHealthy
		if localFailure {
			status.Health = healthCritical
		}
		writeJSON(w, http.StatusOK, map[string]any{"data": status})
		return
	}

	status.Method = installationManaged
	status.Release = installationRelease{Verification: "unknown", Channel: version.Channel, Version: version.Display()}
	supervisorStatus, err := s.managedLink.Status(r.Context())
	snapshot := s.managedLink.Snapshot()
	status.Connection = &installationConnection{State: snapshot.State, Reason: snapshot.Reason, CheckedAt: snapshot.CheckedAt, LastContactAt: snapshot.LastContactAt}
	if snapshot.Handshake != nil {
		status.Supervisor = &installationSupervisor{Version: snapshot.Handshake.SupervisorVersion, Protocol: snapshot.Handshake.Protocol}
	}
	if err != nil {
		// The installation stays Managed while the Supervisor is away.
		status.Health = healthUnknown
		if localFailure {
			status.Health = healthCritical
		}
		writeJSON(w, http.StatusOK, map[string]any{"data": status})
		return
	}
	status.Supervisor = &installationSupervisor{Version: supervisorStatus.Supervisor.Version, Protocol: supervisorStatus.Supervisor.Protocol}
	for _, operation := range studioManagedOperations {
		if s.managedLink.Supports(operation) {
			status.Operations = append(status.Operations, operation)
		}
	}
	status.Deployment = supervisorStatus.Deployment
	status.Issues = supervisorStatus.Issues
	status.Services = supervisorStatus.Services
	if status.Issues == nil {
		status.Issues = []managed.Issue{}
	}
	if status.Services == nil {
		status.Services = []managed.Service{}
	}
	if release := supervisorStatus.Release; release != nil {
		status.Release.Verification = "unverified"
		if release.Verified {
			status.Release.Verification = "verified"
			status.Release.Commit = release.Commit
			verifiedAt := release.VerifiedAt
			status.Release.VerifiedAt = &verifiedAt
		}
	}
	if supervisorStatus.Deployment != nil {
		status.Release.Channel = supervisorStatus.Deployment.Channel
		status.Release.Version = supervisorStatus.Deployment.ServerVersion
	}
	if supervisorStatus.RunningJob != "" {
		status.Maintenance = true
		if job, err := s.managedLink.Job(r.Context(), supervisorStatus.RunningJob); err == nil {
			status.RunningJob = &job
		}
	}
	status.Health = healthHealthy
	for _, issue := range status.Issues {
		switch issue.Severity {
		case "critical":
			status.Health = healthCritical
		case "warning":
			if status.Health != healthCritical {
				status.Health = healthAttention
			}
		}
	}
	if localFailure {
		status.Health = healthCritical
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": status})
}

// writeManagedError maps a Supervisor failure to a Studio response. Raw
// Supervisor messages are returned only for validation problems, which are
// written for administrators.
func (s *server) writeManagedError(w http.ResponseWriter, r *http.Request, err error) {
	var apiErr *managed.APIError
	switch {
	case errors.Is(err, managed.ErrNotManaged):
		writeError(w, http.StatusConflict, "not_managed", "This installation is not Tilecast Managed.")
	case errors.Is(err, managed.ErrIncompatible):
		writeError(w, http.StatusServiceUnavailable, "supervisor_incompatible", "The Tilecast Supervisor on this host speaks a different protocol. Update the Supervisor and Tilecast together.")
	case errors.As(err, &apiErr):
		switch apiErr.Code {
		case "operation_in_progress":
			writeError(w, http.StatusConflict, "maintenance_in_progress", "Another maintenance operation is running. Wait for it to finish.")
		case "rate_limited":
			if apiErr.RetryAfter > 0 {
				w.Header().Set("Retry-After", strconv.Itoa(int(apiErr.RetryAfter.Seconds())))
			}
			writeError(w, http.StatusTooManyRequests, "maintenance_rate_limited", "This operation ran recently. Try again shortly.")
		case "revision_conflict":
			writeError(w, http.StatusConflict, "configuration_changed", "The installation configuration changed. Reload it and try again.")
		case "invalid_setting", "invalid_request":
			writeError(w, http.StatusUnprocessableEntity, "invalid_setting", apiErr.Message)
		case "job_not_found":
			writeError(w, http.StatusNotFound, "job_not_found", "The maintenance job does not exist.")
		case "no_deployment":
			writeError(w, http.StatusConflict, "no_deployment", "The Supervisor has no deployment configured.")
		case "invalid_credential":
			writeError(w, http.StatusServiceUnavailable, "supervisor_unavailable", "The Tilecast Supervisor refused this Server. Run tilecast-admin repair on the host.")
		case "busy":
			writeError(w, http.StatusServiceUnavailable, "supervisor_busy", "The Tilecast Supervisor is busy. Try again in a moment.")
		case "docker_unavailable":
			writeError(w, http.StatusServiceUnavailable, "container_runtime_unavailable", "The container runtime on the host did not answer.")
		default:
			if status, ok := forwardedManagedCodes[apiErr.Code]; ok {
				// The Supervisor wrote these messages; they never contain
				// a credential, and Studio translates them by code.
				writeError(w, status, apiErr.Code, apiErr.Message)
				return
			}
			s.logger.Warn("Supervisor request failed", "code", apiErr.Code, "status", apiErr.Status)
			writeError(w, http.StatusBadGateway, "supervisor_error", "The Tilecast Supervisor could not complete the request.")
		}
	case errors.Is(err, managed.ErrUnavailable), errors.Is(err, context.DeadlineExceeded):
		writeError(w, http.StatusServiceUnavailable, "supervisor_unavailable", "The Tilecast Supervisor is not reachable. Tilecast keeps running; system management returns when it is back.")
	default:
		s.internalError(w, r, err)
	}
}

// forwardedManagedCodes are update and backup refusals that Studio
// explains by code.
var forwardedManagedCodes = map[string]int{
	"update_pending": http.StatusConflict, "update_changed": http.StatusConflict, "network_change_pending": http.StatusConflict,
	"no_update_recovery": http.StatusNotFound, "no_destination": http.StatusConflict,
	"restic_unavailable": http.StatusServiceUnavailable, "invalid_destination": http.StatusUnprocessableEntity,
	"destination_unreachable": http.StatusBadGateway, "release_not_configured": http.StatusServiceUnavailable,
	"metadata_expired": http.StatusBadGateway, "metadata_unavailable": http.StatusBadGateway, "unknown_release": http.StatusNotFound,
	"verification_failed": http.StatusBadGateway, "provenance_failed": http.StatusBadGateway, "wrong_password": http.StatusBadGateway,
	"repository_missing": http.StatusBadGateway, "repository_locked": http.StatusConflict, "host_key_mismatch": http.StatusBadGateway,
	"repository_unreachable": http.StatusBadGateway, "credentials_missing": http.StatusUnprocessableEntity,
}

func (s *server) managedDiagnostics(w http.ResponseWriter, r *http.Request) {
	result, err := s.managedLink.Diagnostics(r.Context())
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	if result.Checks == nil {
		result.Checks = []managed.Check{}
	}
	if result.Issues == nil {
		result.Issues = []managed.Issue{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": result})
}

func (s *server) managedJobs(w http.ResponseWriter, r *http.Request) {
	limit := 20
	if raw := r.URL.Query().Get("limit"); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 || value > 50 {
			writeError(w, http.StatusBadRequest, "invalid_request", "limit must be between 1 and 50.")
			return
		}
		limit = value
	}
	list, err := s.managedLink.Jobs(r.Context(), limit)
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	if list == nil {
		list = []managed.Job{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"items": list}})
}

func (s *server) managedJob(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusNotFound, "job_not_found", "The maintenance job does not exist.")
		return
	}
	job, err := s.managedLink.Job(r.Context(), id.String())
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": job})
}

func (s *server) managedLogs(w http.ResponseWriter, r *http.Request) {
	service := r.URL.Query().Get("service")
	if service != "server" && service != "postgres" {
		writeError(w, http.StatusBadRequest, "invalid_request", "service must be server or postgres.")
		return
	}
	tail := 200
	if raw := r.URL.Query().Get("tail"); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 || value > 1000 {
			writeError(w, http.StatusBadRequest, "invalid_request", "tail must be between 1 and 1000.")
			return
		}
		tail = value
	}
	result, err := s.managedLink.Logs(r.Context(), service, tail)
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	lines := strings.Split(strings.TrimRight(string(result.Text), "\n"), "\n")
	if len(lines) == 1 && lines[0] == "" {
		lines = []string{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"service": service, "lines": lines, "truncated": result.Truncated}})
}

// actorFor is the Studio user a Supervisor request is made for. The
// Supervisor records it as attribution that the Server asserts.
func actorFor(r *http.Request) *managed.ActorRequest {
	principal, ok := principalOf(r)
	if !ok {
		return nil
	}
	return &managed.ActorRequest{ID: principal.User.ID.String(), Name: principal.User.Name}
}

type confirmRequest struct {
	Confirm bool `json:"confirm"`
}

func (s *server) managedRepair(w http.ResponseWriter, r *http.Request) {
	var body confirmRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if !body.Confirm {
		writeError(w, http.StatusUnprocessableEntity, "confirmation_required", "Confirm the repair. It may restart Tilecast.")
		return
	}
	job, err := s.managedLink.Repair(r.Context(), actorFor(r))
	s.recordManagedOperation(r, "system.managed.repair_requested", job, err)
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"data": job})
}

type restartRequest struct {
	Service string `json:"service"`
	Confirm bool   `json:"confirm"`
}

func (s *server) managedRestart(w http.ResponseWriter, r *http.Request) {
	var body restartRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	var services []string
	switch body.Service {
	case "all":
	case "server", "postgres":
		services = []string{body.Service}
	default:
		writeError(w, http.StatusUnprocessableEntity, "invalid_request", "service must be server, postgres, or all.")
		return
	}
	if !body.Confirm {
		writeError(w, http.StatusUnprocessableEntity, "confirmation_required", "Confirm the restart. Studio and screens lose the connection briefly.")
		return
	}
	job, err := s.managedLink.Restart(r.Context(), services, actorFor(r))
	s.recordManagedOperation(r, "system.managed.restart_requested", job, err)
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"data": job})
}

func (s *server) managedEmail(w http.ResponseWriter, r *http.Request) {
	view, err := s.managedLink.Email(r.Context())
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": view})
}

type emailRequest struct {
	Revision uint64 `json:"revision"`
	// Enabled false turns email off and removes the password.
	Enabled            bool   `json:"enabled"`
	Host               string `json:"host"`
	Port               int    `json:"port"`
	Username           string `json:"username"`
	TLS                string `json:"tls"`
	AllowInsecure      bool   `json:"allowInsecure"`
	AllowPlaintextAuth bool   `json:"allowPlaintextAuth"`
	// PasswordAction is keep, replace, or clear. Password is accepted
	// only with replace and is never returned.
	PasswordAction string `json:"passwordAction"`
	Password       string `json:"password,omitempty"`
}

func (s *server) updateManagedEmail(w http.ResponseWriter, r *http.Request) {
	var body emailRequest
	if err := decodeJSONLimit(w, r, &body, 16<<10); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	change := managed.EmailChange{
		Revision: body.Revision,
		Password: managed.PasswordChange{Action: body.PasswordAction, Value: body.Password},
		Actor:    actorFor(r),
	}
	if body.Enabled {
		change.Email = &managed.EmailSettings{
			Host: strings.TrimSpace(body.Host), Port: body.Port, Username: strings.TrimSpace(body.Username), TLS: body.TLS,
			AllowInsecure: body.AllowInsecure, AllowPlaintextAuth: body.AllowPlaintextAuth,
		}
	}
	// The Server validates independently of the Supervisor, so a request
	// that both would refuse never reaches the host.
	if err := managed.ValidateEmailChange(change); err != nil {
		writeError(w, http.StatusUnprocessableEntity, "invalid_setting", err.Error())
		return
	}
	job, err := s.managedLink.UpdateEmail(r.Context(), change)
	s.recordManagedOperation(r, "system.managed.email_changed", job, err)
	if err != nil {
		s.writeManagedError(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"data": job})
}

// recordManagedOperation writes the audit row of a Studio request to the
// Supervisor. It never records a password or the Server credential.
func (s *server) recordManagedOperation(r *http.Request, action string, job managed.Job, err error) {
	event := audit.Event{Action: action, ResourceType: "installation", ResourceID: "managed", Result: audit.ResultSuccess}
	if err != nil {
		event.Result = audit.ResultFailure
		var apiErr *managed.APIError
		if errors.As(err, &apiErr) {
			event.Metadata = map[string]any{"code": apiErr.Code}
		} else {
			event.Metadata = map[string]any{"code": "supervisor_unavailable"}
		}
	} else {
		event.Metadata = map[string]any{"jobId": job.ID, "kind": job.Kind}
	}
	if recordErr := audit.Record(r.Context(), s.db, event); recordErr != nil {
		s.logger.Warn("record managed operation", "action", action, "error", recordErr)
	}
}

func (s *server) systemConfiguration(w http.ResponseWriter, r *http.Request) {
	var managedNames, editable []string
	// Configuration and status are fetched concurrently by Studio. Negotiate
	// the link before classifying ownership rather than caching a provisional
	// inventory while the first status request is still in flight.
	if s.managedLink.Managed() && s.managedLink.Snapshot().Handshake == nil {
		_, _ = s.managedLink.Status(r.Context())
	}
	if snapshot := s.managedLink.Snapshot(); s.managedLink.Managed() && snapshot.Handshake != nil {
		managedNames = snapshot.Handshake.ManagedSettings
		if snapshot.State == managed.LinkConnected {
			for _, name := range snapshot.Handshake.EditableSettings {
				operation := "tuning-settings"
				if strings.HasPrefix(name, "TILECAST_SMTP_") {
					operation = "email-settings"
				}
				if slices.Contains(snapshot.Handshake.Operations, operation) {
					editable = append(editable, name)
				}
			}
		}
	}
	method := installationContainer
	if s.managedLink.Managed() {
		method = installationManaged
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
		"method":   method,
		"settings": managed.Describe(s.deploymentInventory, s.managedLink.Managed(), managedNames, editable),
	}})
}

type processResources struct {
	CPUs          int    `json:"cpus"`
	Goroutines    int    `json:"goroutines"`
	HeapBytes     uint64 `json:"heapBytes"`
	ReservedBytes uint64 `json:"reservedBytes"`
	UptimeSeconds int64  `json:"uptimeSeconds"`
}

type databasePool struct {
	Connections int32 `json:"connections"`
	InUse       int32 `json:"inUse"`
	Idle        int32 `json:"idle"`
	Maximum     int32 `json:"maximum"`
}

type workResources struct {
	MediaWorkers     int `json:"mediaWorkers"`
	MediaJobsQueued  int `json:"mediaJobsQueued"`
	MediaJobsRunning int `json:"mediaJobsRunning"`
	ConnectedScreens int `json:"connectedScreens"`
	PendingCommands  int `json:"pendingCommands"`
}

type hostResources struct {
	CPUs        int   `json:"cpus,omitempty"`
	MemoryBytes int64 `json:"memoryBytes,omitempty"`
}

// systemResources separates what the Server measures about itself, what
// the container runtime measures about the Tilecast containers, and the
// host capacity. Each part is absent when nothing measured it.
func (s *server) systemResources(w http.ResponseWriter, r *http.Request) {
	var memory runtime.MemStats
	runtime.ReadMemStats(&memory)
	process := processResources{
		CPUs: runtime.NumCPU(), Goroutines: runtime.NumGoroutine(), HeapBytes: memory.HeapAlloc, ReservedBytes: memory.Sys,
		UptimeSeconds: int64(time.Since(s.startedAt).Seconds()),
	}
	stat := s.db.Stat()
	pool := databasePool{Connections: stat.TotalConns(), InUse: stat.AcquiredConns(), Idle: stat.IdleConns(), Maximum: stat.MaxConns()}
	var work workResources
	if s.media != nil {
		if diagnostics, err := s.media.Diagnostics(); err == nil {
			if workers, ok := diagnostics["workerCount"].(int); ok {
				work.MediaWorkers = workers
			}
		}
	}
	if err := s.db.QueryRow(r.Context(), `SELECT count(*) FILTER (WHERE status='queued'), count(*) FILTER (WHERE status='running') FROM media_jobs`).Scan(&work.MediaJobsQueued, &work.MediaJobsRunning); err != nil {
		writeError(w, http.StatusServiceUnavailable, "database_unavailable", "Resource measurements are unavailable.")
		return
	}
	if s.devices != nil {
		work.ConnectedScreens = s.devices.ConnectedCount()
	}
	if err := s.db.QueryRow(r.Context(), `SELECT count(*) FROM player_commands WHERE state IN('pending','delivered','acknowledged','running')`).Scan(&work.PendingCommands); err != nil {
		writeError(w, http.StatusServiceUnavailable, "database_unavailable", "Resource measurements are unavailable.")
		return
	}

	result := map[string]any{"process": process, "database": pool, "work": work, "method": installationContainer}
	if s.managedLink.Managed() {
		result["method"] = installationManaged
		if usage, err := s.managedLink.Resources(r.Context()); err == nil {
			result["containers"] = usage
		}
		if status, err := s.managedLink.Status(r.Context()); err == nil && status.Engine != nil {
			result["host"] = hostResources{CPUs: status.Engine.CPUs, MemoryBytes: status.Engine.MemoryBytes}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": result})
}

// deploymentSettings returns the inventory for a test or a Server without
// one.
func deploymentSettings(cfg []config.Variable) []config.Variable {
	if cfg == nil {
		return []config.Variable{}
	}
	return cfg
}
