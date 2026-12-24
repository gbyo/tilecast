package api

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/google/uuid"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/runtime"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

// The Server socket is the only path from Tilecast Server to the
// Supervisor. It serves a smaller set of operations than the management
// socket, and each one validates its input again: the Supervisor does not
// trust the Server, which an attacker may control.

// ServerUID is the account of the Server process in the Server image.
const ServerUID = 100

const (
	linkMaxConcurrent = 4
	linkMaxJobList    = 50
	linkMaxLogTail    = 1000
	linkMaxLogBytes   = 512 << 10
	linkDefaultTail   = 200
	// linkHourlyLimit caps disruptive operations of every kind together.
	linkHourlyLimit = 12
)

// LinkOperations are the operations of the Server socket, in protocol 1.
var LinkOperations = []string{
	"status", "diagnostics", "jobs", "resources", "logs",
	"repair", "restart", "email-settings", "tuning-settings",
	"network", "network-interfaces", "network-plan", "network-change", "network-confirm", "network-cancel",
	"network-cloudflare",
	"updates", "update-check", "update-plan", "update-install", "update-policy", "update-recover", "supervisor-update",
	"backup-offsite", "backup-offsite-configure", "backup-offsite-host-key", "backup-offsite-copy",
	"backup-offsite-check", "backup-offsite-snapshots", "backup-offsite-stage", "backup-offsite-prune",
	"backup-recovery-points",
	"recovery-session", "recovery-archives", "recovery-installations", "recovery-restore",
}

// cooldowns separate two requests of one kind.
var cooldowns = map[string]time.Duration{
	"repair":          30 * time.Second,
	"restart":         60 * time.Second,
	"email-settings":  10 * time.Second,
	"tuning-settings": 10 * time.Second,
	"network-change":  30 * time.Second,
	// A plan resolves DNS and reads host listeners, but changes nothing.
	"network-plan":   2 * time.Second,
	"network-cancel": 5 * time.Second,
	// Each Cloudflare request is a few API calls; the limits keep a
	// client from turning Studio into a request loop against the API.
	"network-cloudflare-authorize": 5 * time.Second,
	"network-cloudflare-hostname":  time.Second,
	// A release check refreshes signed metadata from the Internet.
	"update-check":   60 * time.Second,
	"update-plan":    10 * time.Second,
	"update-install": 60 * time.Second,
	"update-policy":  5 * time.Second,
	"update-recover": 60 * time.Second,
	// A Supervisor update stops this socket; one request is enough.
	"supervisor-update":        5 * time.Minute,
	"backup-offsite-configure": 10 * time.Second,
	"backup-offsite-host-key":  5 * time.Second,
	"backup-offsite-copy":      60 * time.Second,
	"backup-offsite-check":     60 * time.Second,
	"backup-offsite-stage":     60 * time.Second,
	"backup-offsite-prune":     5 * time.Minute,
	"recovery-session":         5 * time.Second,
	"recovery-archives":        2 * time.Second,
	"recovery-installations":   10 * time.Second,
	"recovery-restore":         60 * time.Second,
}

// hourly lists the operations that share the hourly limit: the ones that
// can interrupt the installation.
var hourly = map[string]bool{
	"repair": true, "restart": true, "email-settings": true, "tuning-settings": true, "network-change": true,
	"update-install": true, "update-recover": true, "supervisor-update": true, "backup-offsite-configure": true,
	"backup-offsite-stage": true, "recovery-restore": true,
}

// CredentialSource returns the current Server credential. The Supervisor
// reads the secret file on each request, so a rotated credential takes
// effect at once.
type CredentialSource func() ([]byte, error)

// LinkServer serves the Server socket.
type LinkServer struct {
	supervisor *supervisor.Supervisor
	credential CredentialSource
	allowUIDs  []int
	logger     *slog.Logger
	slots      chan struct{}
	limiter    *limiter
}

// NewLinkServer returns the Server socket API. allowUIDs are the kernel
// peer accounts that may connect at all; the credential is still required.
func NewLinkServer(s *supervisor.Supervisor, credential CredentialSource, allowUIDs []int, logger *slog.Logger) *LinkServer {
	return &LinkServer{
		supervisor: s, credential: credential, allowUIDs: allowUIDs, logger: logger,
		slots: make(chan struct{}, linkMaxConcurrent), limiter: newLimiter(time.Now),
	}
}

// Serve accepts connections on listener until ctx ends.
func (s *LinkServer) Serve(ctx context.Context, listener net.Listener) error {
	return serveHTTP(ctx, listener, s.Handler(), s.logger)
}

// Handler returns the routed and authenticated handler.
func (s *LinkServer) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/handshake", s.handshake)
	mux.HandleFunc("GET /v1/status", s.versioned(s.status))
	mux.HandleFunc("GET /v1/diagnostics", s.versioned(s.diagnostics))
	mux.HandleFunc("GET /v1/jobs", s.versioned(s.listJobs))
	mux.HandleFunc("GET /v1/jobs/{id}", s.versioned(s.getJob))
	mux.HandleFunc("GET /v1/resources", s.versioned(s.resources))
	mux.HandleFunc("GET /v1/logs", s.versioned(s.logs))
	mux.HandleFunc("POST /v1/repair", s.versioned(s.repair))
	mux.HandleFunc("POST /v1/restart", s.versioned(s.restart))
	mux.HandleFunc("GET /v1/settings/email", s.versioned(s.getEmail))
	mux.HandleFunc("PUT /v1/settings/email", s.versioned(s.putEmail))
	mux.HandleFunc("GET /v1/settings/tuning", s.versioned(s.getTuning))
	mux.HandleFunc("PUT /v1/settings/tuning", s.versioned(s.putTuning))
	mux.HandleFunc("GET /v1/network", s.versioned(s.getNetwork))
	mux.HandleFunc("GET /v1/network/interfaces", s.versioned(s.networkInterfaces))
	mux.HandleFunc("POST /v1/network/plan", s.versioned(s.planNetwork))
	mux.HandleFunc("POST /v1/network/changes", s.versioned(s.changeNetwork))
	mux.HandleFunc("POST /v1/network/transaction/confirm", s.versioned(s.confirmNetwork))
	mux.HandleFunc("POST /v1/network/transaction/cancel", s.versioned(s.cancelNetwork))
	mux.HandleFunc("POST /v1/network/cloudflare/authorization", s.versioned(s.authorizeCloudflare))
	mux.HandleFunc("GET /v1/network/cloudflare/authorization", s.versioned(s.getCloudflareAuthorization))
	mux.HandleFunc("DELETE /v1/network/cloudflare/authorization", s.versioned(s.forgetCloudflareAuthorization))
	mux.HandleFunc("POST /v1/network/cloudflare/hostname", s.versioned(s.checkCloudflareHostname))
	mux.HandleFunc("POST /v1/network/cloudflare/plan", s.versioned(s.planCloudflare))
	mux.HandleFunc("POST /v1/network/cloudflare/provision", s.versioned(s.provisionCloudflare))
	mux.HandleFunc("POST /v1/network/cloudflare/cancel", s.versioned(s.cancelCloudflare))
	mux.HandleFunc("POST /v1/network/cloudflare/cleanup", s.versioned(s.cleanupCloudflare))
	mux.HandleFunc("POST /v1/network/cloudflare/dismiss", s.versioned(s.dismissCloudflare))
	s.registerUpdateRoutes(mux)
	s.registerRecoveryRoutes(mux)
	// Everything else, including every management socket operation, does
	// not exist here.
	mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, http.StatusNotFound, "not_found", "The operation is not available to Tilecast Server.")
	})
	return s.authenticate(mux)
}

func (s *LinkServer) authenticate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set(ProtocolHeader, strconv.Itoa(state.ProtocolVersion))
		w.Header().Set("Cache-Control", "no-store")
		result, ok := r.Context().Value(contextKey{}).(peerResult)
		if !ok || result.err != nil {
			writeError(w, http.StatusUnauthorized, "unauthenticated", "The caller could not be identified.")
			return
		}
		if !slices.Contains(s.allowUIDs, result.peer.UID) {
			s.logger.Warn("refused Server socket caller", "uid", result.peer.UID, "pid", result.peer.PID, "path", r.URL.Path)
			writeError(w, http.StatusForbidden, "forbidden", "Only Tilecast Server may use this socket.")
			return
		}
		if !s.validCredential(r) {
			s.logger.Warn("refused Server socket request without a valid credential", "uid", result.peer.UID, "pid", result.peer.PID, "path", r.URL.Path)
			writeError(w, http.StatusUnauthorized, "invalid_credential", "The Server credential is missing or not valid.")
			return
		}
		select {
		case s.slots <- struct{}{}:
			defer func() { <-s.slots }()
		default:
			writeError(w, http.StatusServiceUnavailable, "busy", "Too many requests are in progress.")
			return
		}
		s.supervisor.NoteServerContact()
		if r.Method != http.MethodGet {
			s.logger.Info("Server request", "method", r.Method, "path", r.URL.Path)
		}
		next.ServeHTTP(w, r)
	})
}

// validCredential compares digests in constant time, so neither the
// content nor the length of the credential leaks through timing.
func (s *LinkServer) validCredential(r *http.Request) bool {
	presented, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok || presented == "" {
		return false
	}
	expected, err := s.credential()
	if err != nil {
		s.logger.Error("read Server credential", "error", err)
		return false
	}
	want := sha256.Sum256(bytes.TrimSpace(expected))
	got := sha256.Sum256([]byte(presented))
	return subtle.ConstantTimeCompare(want[:], got[:]) == 1
}

// versioned requires the negotiated protocol on every request after the
// handshake.
func (s *LinkServer) versioned(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get(ProtocolHeader) != strconv.Itoa(state.ProtocolVersion) {
			writeError(w, http.StatusBadRequest, "protocol_mismatch", fmt.Sprintf("Send %s: %d. Negotiate the protocol with a handshake first.", ProtocolHeader, state.ProtocolVersion))
			return
		}
		next(w, r)
	}
}

// HandshakeRequest is the protocol negotiation.
type HandshakeRequest struct {
	Protocols     []int  `json:"protocols"`
	ServerVersion string `json:"serverVersion"`
}

// HandshakeResponse names the chosen protocol and what it offers.
type HandshakeResponse struct {
	Protocol          int      `json:"protocol"`
	SupervisorVersion string   `json:"supervisorVersion"`
	InstallationID    string   `json:"installationId,omitempty"`
	Operations        []string `json:"operations"`
	// ManagedSettings lists the Server settings that the Supervisor
	// provides, so Studio can show who owns each one.
	ManagedSettings []string `json:"managedSettings"`
	// EditableSettings lists the managed settings Studio may change.
	EditableSettings []string `json:"editableSettings"`
}

func (s *LinkServer) handshake(w http.ResponseWriter, r *http.Request) {
	var body HandshakeRequest
	if !decode(w, r, &body) {
		return
	}
	if len(body.Protocols) == 0 || len(body.Protocols) > 16 || len(body.ServerVersion) > 64 {
		writeError(w, http.StatusBadRequest, "invalid_request", "protocols must list 1 to 16 versions.")
		return
	}
	if !slices.Contains(body.Protocols, state.ProtocolVersion) {
		writeError(w, http.StatusBadRequest, "protocol_unsupported", fmt.Sprintf("This Supervisor speaks protocol %d.", state.ProtocolVersion))
		return
	}
	response := HandshakeResponse{
		Protocol:          state.ProtocolVersion,
		SupervisorVersion: supervisor.Version,
		Operations:        LinkOperations,
		ManagedSettings:   deployment.ServerOwnedVariables(),
		EditableSettings:  deployment.ServerEditableVariables(),
	}
	if installation, err := s.supervisor.Installation(); err == nil {
		response.InstallationID = installation.ID
	}
	writeData(w, http.StatusOK, response)
}

func (s *LinkServer) status(w http.ResponseWriter, r *http.Request) {
	writeData(w, http.StatusOK, supervisor.LinkView(s.supervisor.Status(r.Context())))
}

func (s *LinkServer) diagnostics(w http.ResponseWriter, r *http.Request) {
	checks, status := s.supervisor.Doctor(r.Context())
	view := supervisor.LinkView(status)
	writeData(w, http.StatusOK, map[string]any{"checks": supervisor.LinkChecks(checks), "issues": view.Issues})
}

func (s *LinkServer) listJobs(w http.ResponseWriter, r *http.Request) {
	limit := 20
	if raw := r.URL.Query().Get("limit"); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 || value > linkMaxJobList {
			writeError(w, http.StatusBadRequest, "invalid_request", fmt.Sprintf("limit must be between 1 and %d.", linkMaxJobList))
			return
		}
		limit = value
	}
	list, err := s.supervisor.Jobs(limit)
	if err != nil {
		s.internalError(w, err)
		return
	}
	views := make([]supervisor.LinkJob, 0, len(list))
	for _, job := range list {
		views = append(views, supervisor.LinkJobView(job))
	}
	writeData(w, http.StatusOK, views)
}

func (s *LinkServer) getJob(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, err := uuid.Parse(id); err != nil {
		writeError(w, http.StatusNotFound, "job_not_found", "The job does not exist.")
		return
	}
	job, err := s.supervisor.Job(id)
	if errors.Is(err, state.ErrNotFound) {
		writeError(w, http.StatusNotFound, "job_not_found", "The job does not exist.")
		return
	}
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, supervisor.LinkJobView(job))
}

func (s *LinkServer) resources(w http.ResponseWriter, r *http.Request) {
	usage, err := s.supervisor.Resources(r.Context())
	switch {
	case err == nil:
		writeData(w, http.StatusOK, usage)
	case errors.Is(err, supervisor.ErrNoDeployment):
		writeError(w, http.StatusConflict, "no_deployment", "No managed deployment is configured.")
	default:
		s.logger.Warn("sample container resources", "error", err)
		writeError(w, http.StatusServiceUnavailable, "docker_unavailable", "The container runtime did not report resource use.")
	}
}

// ActorRequest is the Studio user that the Server acts for. The Server
// asserts it; the Supervisor records it for attribution only.
type ActorRequest struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func (a *ActorRequest) actor() (*state.Actor, error) {
	if a == nil {
		return nil, nil
	}
	if _, err := uuid.Parse(a.ID); err != nil {
		return nil, errors.New("actor.id must be a UUID")
	}
	name := strings.TrimSpace(a.Name)
	// Graphic characters include Unicode space separators such as a
	// nonbreaking space, but still exclude control and format characters.
	if len(name) > 120 || strings.IndexFunc(name, func(r rune) bool { return !unicode.IsGraphic(r) }) >= 0 {
		return nil, errors.New("actor.name must be at most 120 printable characters")
	}
	return &state.Actor{Kind: "studio-user", ID: a.ID, Name: name, AssertedBy: supervisor.RequesterServer}, nil
}

// RepairRequest asks for a reconcile.
type RepairRequest struct {
	Actor *ActorRequest `json:"actor,omitempty"`
}

func (s *LinkServer) repair(w http.ResponseWriter, r *http.Request) {
	var body RepairRequest
	if !decode(w, r, &body) {
		return
	}
	actor, err := body.Actor.actor()
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	reservation := s.allow(w, "repair")
	if reservation == nil {
		return
	}
	job, err := s.supervisor.Reconcile(supervisor.Origin{Requester: supervisor.RequesterServer, Actor: actor})
	s.writeJob(w, reservation, job, err)
}

// RestartRequest restarts managed services. An empty list restarts both.
type RestartRequest struct {
	Services []string      `json:"services"`
	Actor    *ActorRequest `json:"actor,omitempty"`
}

func (s *LinkServer) restart(w http.ResponseWriter, r *http.Request) {
	var body RestartRequest
	if !decode(w, r, &body) {
		return
	}
	actor, err := body.Actor.actor()
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if len(body.Services) > len(deployment.Services) {
		writeError(w, http.StatusBadRequest, "invalid_request", "Too many services.")
		return
	}
	for _, service := range body.Services {
		if !slices.Contains(deployment.Services, service) {
			writeError(w, http.StatusBadRequest, "invalid_request", "services may name only server and postgres.")
			return
		}
	}
	reservation := s.allow(w, "restart")
	if reservation == nil {
		return
	}
	job, err := s.supervisor.ServiceAction(supervisor.JobRestart, supervisor.Origin{Requester: supervisor.RequesterServer, Actor: actor}, body.Services)
	s.writeJob(w, reservation, job, err)
}

func (s *LinkServer) getEmail(w http.ResponseWriter, _ *http.Request) {
	view, err := s.supervisor.Email()
	if errors.Is(err, supervisor.ErrNoDeployment) {
		writeError(w, http.StatusConflict, "no_deployment", "No managed deployment is configured.")
		return
	}
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, view)
}

// EmailRequest changes the mail relay. Email null turns email off.
type EmailRequest struct {
	Revision uint64                    `json:"revision"`
	Email    *deployment.EmailSettings `json:"email"`
	Password PasswordRequest           `json:"password"`
	Actor    *ActorRequest             `json:"actor,omitempty"`
}

// PasswordRequest says what happens to the stored mail password. The
// value is accepted only with the replace action and is never returned.
type PasswordRequest struct {
	Action string `json:"action"`
	Value  string `json:"value,omitempty"`
}

func (s *LinkServer) putEmail(w http.ResponseWriter, r *http.Request) {
	var body EmailRequest
	if !decode(w, r, &body) {
		return
	}
	actor, err := body.Actor.actor()
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if body.Email != nil && body.Email.PasswordSet {
		writeError(w, http.StatusBadRequest, "invalid_request", "passwordSet is derived from password.action.")
		return
	}
	// A stale request is answered before it uses the cooldown. The job
	// checks the revision again atomically.
	if current, err := s.supervisor.Email(); err == nil && current.Revision != body.Revision {
		writeError(w, http.StatusConflict, "revision_conflict", "The installation configuration changed. Reload it and try again.")
		return
	}
	reservation := s.allow(w, "email-settings")
	if reservation == nil {
		return
	}
	job, err := s.supervisor.UpdateEmail(supervisor.Origin{Requester: supervisor.RequesterServer, Actor: actor}, supervisor.EmailChange{
		Revision: body.Revision, Email: body.Email,
		Password: supervisor.PasswordAction(body.Password.Action), NewPassword: body.Password.Value,
	})
	s.writeJob(w, reservation, job, err)
}

func (s *LinkServer) logs(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	service := query.Get("service")
	if !slices.Contains(deployment.Services, service) {
		writeError(w, http.StatusBadRequest, "invalid_request", "service must be server or postgres.")
		return
	}
	tail := linkDefaultTail
	if raw := query.Get("tail"); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 || value > linkMaxLogTail {
			writeError(w, http.StatusBadRequest, "invalid_request", fmt.Sprintf("tail must be between 1 and %d.", linkMaxLogTail))
			return
		}
		tail = value
	}
	var buffer limitedBuffer
	buffer.limit = linkMaxLogBytes
	err := s.supervisor.Logs(r.Context(), service, runtime.LogOptions{Tail: tail, Timestamps: true}, &buffer)
	switch {
	case err == nil || errors.Is(err, errLogLimit):
	case errors.Is(err, supervisor.ErrNoDeployment):
		writeError(w, http.StatusConflict, "no_deployment", "No managed deployment is configured.")
		return
	case errors.Is(err, runtime.ErrNotManaged):
		writeError(w, http.StatusNotFound, "not_managed", "The service has no container.")
		return
	default:
		s.logger.Warn("read service logs", "error", err)
		writeError(w, http.StatusServiceUnavailable, "docker_unavailable", "The container runtime did not return the log.")
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if buffer.truncated {
		w.Header().Set("Tilecast-Log-Truncated", "true")
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(RedactLog(buffer.Bytes()))
}

var errLogLimit = errors.New("log output reached its size limit")

// limitedBuffer keeps the first limit bytes and then refuses more.
type limitedBuffer struct {
	bytes.Buffer
	limit     int
	truncated bool
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	room := b.limit - b.Len()
	if room <= 0 {
		b.truncated = true
		return 0, errLogLimit
	}
	if len(p) > room {
		b.Buffer.Write(p[:room])
		b.truncated = true
		return room, errLogLimit
	}
	return b.Buffer.Write(p)
}

var redactions = []struct {
	pattern     *regexp.Regexp
	replacement string
}{
	{regexp.MustCompile(`(?i)(postgres(?:ql)?://)[^\s/@]+@`), "${1}[redacted]@"},
	{regexp.MustCompile(`(?i)\b(bearer|pairing)\s+[A-Za-z0-9._~+/=-]{8,}`), "${1} [redacted]"},
	{regexp.MustCompile(`tc_device_[A-Za-z0-9._-]+`), "tc_device_[redacted]"},
	{regexp.MustCompile(`(?i)\b(password|passwd|secret|token|api[_-]?key|credential)(["']?\s*[:=]\s*["']?)[^\s"',;&]+`), "${1}${2}[redacted]"},
}

// RedactLog removes credentials that a misbehaving process might print.
// The Server never logs a secret; this is a second barrier for output that
// Studio displays.
func RedactLog(raw []byte) []byte {
	out := raw
	for _, rule := range redactions {
		out = rule.pattern.ReplaceAll(out, []byte(rule.replacement))
	}
	return out
}

func (s *LinkServer) allow(w http.ResponseWriter, operation string) *reservation {
	reservation, wait := s.limiter.take(operation)
	if wait > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(int(wait.Round(time.Second).Seconds())))
		writeError(w, http.StatusTooManyRequests, "rate_limited", fmt.Sprintf("This operation ran recently. Try again in %s.", wait.Round(time.Second)))
		return nil
	}
	return reservation
}

func (s *LinkServer) writeJob(w http.ResponseWriter, reservation *reservation, job state.Job, err error) {
	switch {
	case err == nil:
		writeData(w, http.StatusAccepted, supervisor.LinkJobView(job))
		return
	case errors.Is(err, jobs.ErrBusy):
		writeError(w, http.StatusConflict, "operation_in_progress", "Another maintenance operation is running. Wait for it to finish.")
	case errors.Is(err, supervisor.ErrNoDeployment):
		writeError(w, http.StatusConflict, "no_deployment", "No managed deployment is configured.")
	case errors.Is(err, supervisor.ErrRevisionConflict):
		writeError(w, http.StatusConflict, "revision_conflict", "The installation configuration changed. Reload it and try again.")
	case errors.Is(err, deployment.ErrInvalid):
		writeError(w, http.StatusUnprocessableEntity, "invalid_setting", strings.TrimPrefix(err.Error(), deployment.ErrInvalid.Error()+": "))
	default:
		s.internalError(w, err)
	}
	// A refused request did not run, so it does not use the cooldown.
	s.limiter.refund(reservation)
}

func (s *LinkServer) internalError(w http.ResponseWriter, err error) {
	s.logger.Error("Server socket request failed", "error", err)
	writeError(w, http.StatusInternalServerError, "internal_error", "The Supervisor could not complete the request.")
}

// limiter enforces a cooldown for each disruptive operation and a shared
// hourly limit. It runs in the Supervisor, so a compromised Server cannot
// bypass it.
type limiter struct {
	mu     sync.Mutex
	now    func() time.Time
	last   map[string]*reservation
	recent []*reservation
}

// Each take returns a distinct reservation, even for simultaneous requests.
type reservation struct {
	operation string
	at        time.Time
}

func newLimiter(now func() time.Time) *limiter {
	return &limiter{now: now, last: map[string]*reservation{}}
}

// take reserves one use of operation, or returns how long to wait.
func (l *limiter) take(operation string) (*reservation, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	if last, ok := l.last[operation]; ok {
		if wait := cooldowns[operation] - now.Sub(last.at); wait > 0 {
			return nil, wait
		}
	}
	cutoff := now.Add(-time.Hour)
	kept := l.recent[:0]
	for _, reserved := range l.recent {
		if reserved.at.After(cutoff) {
			kept = append(kept, reserved)
		}
	}
	l.recent = kept
	if hourly[operation] && len(l.recent) >= linkHourlyLimit {
		return nil, l.recent[0].at.Add(time.Hour).Sub(now)
	}
	reserved := &reservation{operation: operation, at: now}
	l.last[operation] = reserved
	if hourly[operation] {
		l.recent = append(l.recent, reserved)
	}
	return reserved, 0
}

// refund returns only the reservation belonging to the refused request.
// A request that reserved nothing has nothing to return.
func (l *limiter) refund(reserved *reservation) {
	if reserved == nil {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.last[reserved.operation] == reserved {
		delete(l.last, reserved.operation)
	}
	for i, entry := range l.recent {
		if entry == reserved {
			l.recent = slices.Delete(l.recent, i, i+1)
			break
		}
	}
}
