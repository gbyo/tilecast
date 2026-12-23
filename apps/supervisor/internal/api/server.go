// Package api is the Supervisor management protocol: JSON over HTTP on a
// local Unix socket. tilecast-admin uses it today. The Server integration
// uses the same protocol on a separate, narrower socket.
//
// The protocol exposes a closed set of operations. It has no endpoint that
// runs a command, reads a host file, accepts a Compose document, names an
// image, or changes a systemd unit.
package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/runtime"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

// ProtocolHeader carries the protocol version on every response.
const ProtocolHeader = "Tilecast-Supervisor-Protocol"

const (
	maxBodyBytes      = 16 << 10
	maxConcurrent     = 16
	maxLogTail        = 10000
	defaultLogTail    = 200
	maxJobListLimit   = 200
	defaultJobListMax = 20
)

type contextKey struct{}

// Server serves the management API.
type Server struct {
	supervisor *supervisor.Supervisor
	authorizer Authorizer
	logger     *slog.Logger
	slots      chan struct{}
}

// NewServer returns an API server.
func NewServer(s *supervisor.Supervisor, authorizer Authorizer, logger *slog.Logger) *Server {
	return &Server{supervisor: s, authorizer: authorizer, logger: logger, slots: make(chan struct{}, maxConcurrent)}
}

// Serve accepts connections on listener until ctx ends.
func (s *Server) Serve(ctx context.Context, listener net.Listener) error {
	return serveHTTP(ctx, listener, s.Handler(), s.logger)
}

// serveHTTP serves handler on a Unix socket listener and records the
// kernel peer credentials of each connection.
func serveHTTP(ctx context.Context, listener net.Listener, handler http.Handler, logger *slog.Logger) error {
	ctx, cancelServe := context.WithCancel(ctx)
	defer cancelServe()
	server := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       30 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    16 << 10,
		BaseContext:       func(net.Listener) context.Context { return ctx },
		ConnContext: func(ctx context.Context, conn net.Conn) context.Context {
			peer, err := peerOf(conn)
			if err != nil {
				return context.WithValue(ctx, contextKey{}, peerResult{err: err})
			}
			return context.WithValue(ctx, contextKey{}, peerResult{peer: peer})
		},
		ErrorLog: slog.NewLogLogger(logger.Handler(), slog.LevelWarn),
	}
	shutdownDone := make(chan struct{})
	go func() {
		defer close(shutdownDone)
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdown); err != nil {
			logger.Warn("management API shutdown", "error", err)
			_ = server.Close()
		}
	}()
	err := server.Serve(listener)
	cancelServe()
	<-shutdownDone
	if err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

type peerResult struct {
	peer Peer
	err  error
}

// Handler returns the routed and authorized handler.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/status", s.status)
	mux.HandleFunc("GET /v1/doctor", s.doctor)
	mux.HandleFunc("GET /v1/issues", s.issues)
	mux.HandleFunc("GET /v1/jobs", s.listJobs)
	mux.HandleFunc("GET /v1/jobs/{id}", s.getJob)
	mux.HandleFunc("POST /v1/reconcile", s.reconcile)
	mux.HandleFunc("POST /v1/setup-code", s.setupCode)
	mux.HandleFunc("POST /v1/server-credential", s.rotateServerCredential)
	mux.HandleFunc("POST /v1/services/{action}", s.serviceAction)
	mux.HandleFunc("GET /v1/logs", s.logs)
	mux.HandleFunc("GET /v1/network", s.network)
	mux.HandleFunc("GET /v1/network/interfaces", s.networkInterfaces)
	mux.HandleFunc("POST /v1/network/cancel", s.cancelNetwork)
	mux.HandleFunc("POST /v1/network/reset", s.resetNetwork)
	mux.HandleFunc("POST /v1/network/cloudflare/authorization", s.authorizeCloudflare)
	mux.HandleFunc("GET /v1/network/cloudflare/authorization", s.cloudflareAuthorization)
	mux.HandleFunc("DELETE /v1/network/cloudflare/authorization", s.forgetCloudflare)
	registerUpdateRoutes(mux, s)
	registerHostRoutes(mux, s)
	mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, http.StatusNotFound, "not_found", "The management operation does not exist.")
	})
	return s.authorize(mux)
}

func (s *Server) authorize(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set(ProtocolHeader, strconv.Itoa(state.ProtocolVersion))
		w.Header().Set("Cache-Control", "no-store")
		result, ok := r.Context().Value(contextKey{}).(peerResult)
		if !ok || result.err != nil {
			writeError(w, http.StatusUnauthorized, "unauthenticated", "The caller could not be identified.")
			return
		}
		allowed, err := s.authorizer.Allows(result.peer)
		if err != nil {
			s.logger.Warn("authorize management caller", "uid", result.peer.UID, "error", err)
		}
		if !allowed {
			s.logger.Warn("refused management caller", "uid", result.peer.UID, "pid", result.peer.PID, "method", r.Method, "path", r.URL.Path)
			writeError(w, http.StatusForbidden, "forbidden", "This account may not manage Tilecast. Use root or a member of the administration group.")
			return
		}
		select {
		case s.slots <- struct{}{}:
			defer func() { <-s.slots }()
		default:
			writeError(w, http.StatusServiceUnavailable, "busy", "Too many management requests are in progress.")
			return
		}
		if r.Method != http.MethodGet {
			s.logger.Info("management request", "uid", result.peer.UID, "pid", result.peer.PID, "method", r.Method, "path", r.URL.Path)
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), requesterKey{}, requester(result.peer))))
	})
}

type requesterKey struct{}

func requester(peer Peer) string { return fmt.Sprintf("local uid %d pid %d", peer.UID, peer.PID) }

func requesterOf(r *http.Request) string {
	value, _ := r.Context().Value(requesterKey{}).(string)
	return value
}

func (s *Server) status(w http.ResponseWriter, r *http.Request) {
	writeData(w, http.StatusOK, s.supervisor.Status(r.Context()))
}

func (s *Server) doctor(w http.ResponseWriter, r *http.Request) {
	checks, status := s.supervisor.Doctor(r.Context())
	writeData(w, http.StatusOK, map[string]any{"checks": checks, "issues": status.Issues})
}

func (s *Server) issues(w http.ResponseWriter, r *http.Request) {
	writeData(w, http.StatusOK, s.supervisor.Status(r.Context()).Issues)
}

func (s *Server) listJobs(w http.ResponseWriter, r *http.Request) {
	limit := defaultJobListMax
	if raw := r.URL.Query().Get("limit"); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 || value > maxJobListLimit {
			writeError(w, http.StatusBadRequest, "invalid_request", fmt.Sprintf("limit must be between 1 and %d.", maxJobListLimit))
			return
		}
		limit = value
	}
	list, err := s.supervisor.Jobs(limit)
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, list)
}

func (s *Server) getJob(w http.ResponseWriter, r *http.Request) {
	job, err := s.supervisor.Job(r.PathValue("id"))
	if errors.Is(err, state.ErrNotFound) {
		writeError(w, http.StatusNotFound, "job_not_found", "The job does not exist.")
		return
	}
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, job)
}

type emptyRequest struct{}

func (s *Server) reconcile(w http.ResponseWriter, r *http.Request) {
	var body emptyRequest
	if !decode(w, r, &body) {
		return
	}
	job, err := s.supervisor.Reconcile(supervisor.Local(requesterOf(r)))
	s.writeJob(w, job, err)
}

// setupCode issues a new one-time setup code. The response is the only
// place the plaintext exists; it is not logged and not stored.
func (s *Server) setupCode(w http.ResponseWriter, r *http.Request) {
	var body emptyRequest
	if !decode(w, r, &body) {
		return
	}
	issued, err := s.supervisor.IssueSetupCode(r.Context(), requesterOf(r))
	switch {
	case err == nil:
		writeData(w, http.StatusAccepted, issued)
	case errors.Is(err, supervisor.ErrSetupComplete):
		writeError(w, http.StatusConflict, "setup_complete", "First-run setup is already complete. Sign in to Tilecast Studio instead.")
	default:
		s.writeJob(w, state.Job{}, err)
	}
}

// rotateServerCredential replaces the credential of the Server socket.
func (s *Server) rotateServerCredential(w http.ResponseWriter, r *http.Request) {
	var body emptyRequest
	if !decode(w, r, &body) {
		return
	}
	job, err := s.supervisor.RotateServerCredential(supervisor.Local(requesterOf(r)))
	s.writeJob(w, job, err)
}

// ServiceRequest names managed services. An empty list selects all.
type ServiceRequest struct {
	Services []string `json:"services"`
}

func (s *Server) serviceAction(w http.ResponseWriter, r *http.Request) {
	action := r.PathValue("action")
	switch action {
	case supervisor.JobStart, supervisor.JobStop, supervisor.JobRestart:
	default:
		writeError(w, http.StatusNotFound, "not_found", "The service operation does not exist.")
		return
	}
	var body ServiceRequest
	if !decode(w, r, &body) {
		return
	}
	if len(body.Services) > 8 {
		writeError(w, http.StatusBadRequest, "invalid_request", "Too many services.")
		return
	}
	job, err := s.supervisor.ServiceAction(action, supervisor.Local(requesterOf(r)), body.Services)
	s.writeJob(w, job, err)
}

func (s *Server) network(w http.ResponseWriter, r *http.Request) {
	view, err := s.supervisor.Network(r.Context())
	if err != nil {
		s.writeJob(w, state.Job{}, err)
		return
	}
	writeData(w, http.StatusOK, view)
}

func (s *Server) networkInterfaces(w http.ResponseWriter, _ *http.Request) {
	report, err := s.supervisor.Interfaces()
	if err != nil {
		s.internalError(w, err)
		return
	}
	writeData(w, http.StatusOK, report)
}

// cancelNetwork restores the previous settings of a change that waits for
// confirmation.
func (s *Server) cancelNetwork(w http.ResponseWriter, r *http.Request) {
	var body emptyRequest
	if !decode(w, r, &body) {
		return
	}
	switch err := s.supervisor.CancelNetwork(""); {
	case err == nil:
		writeData(w, http.StatusOK, map[string]bool{"cancelled": true})
	case errors.Is(err, supervisor.ErrNoNetworkChange):
		writeError(w, http.StatusNotFound, "network_change_not_found", "No network change is waiting.")
	case errors.Is(err, supervisor.ErrNotReady):
		writeError(w, http.StatusConflict, "network_change_not_ready", "The network change is still being applied or needs recovery. Run tilecast-admin network reset.")
	default:
		s.internalError(w, err)
	}
}

// ResetRequest selects the local address that a network reset keeps.
// Empty keeps the current local address unless LoopbackOnly is set.
type ResetRequest struct {
	Address      string `json:"address,omitempty"`
	Port         int    `json:"port,omitempty"`
	LoopbackOnly bool   `json:"loopbackOnly,omitempty"`
}

// resetNetwork turns off remote access. It is the recovery path that works
// without Studio.
func (s *Server) resetNetwork(w http.ResponseWriter, r *http.Request) {
	var body ResetRequest
	if !decode(w, r, &body) {
		return
	}
	job, err := s.supervisor.ResetNetworkContext(r.Context(), supervisor.Local(requesterOf(r)), body.Address, body.Port, body.LoopbackOnly)
	if errors.Is(err, deployment.ErrInvalid) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_setting", strings.TrimPrefix(err.Error(), deployment.ErrInvalid.Error()+": "))
		return
	}
	s.writeJob(w, job, err)
}

// CloudflareTokenRequest carries an API token entered on the host.
type CloudflareTokenRequest struct {
	Token string `json:"token"`
}

// authorizeCloudflare verifies an API token entered on the host. The
// token never crosses the local network; Studio continues with the
// authorization it creates.
func (s *Server) authorizeCloudflare(w http.ResponseWriter, r *http.Request) {
	var body CloudflareTokenRequest
	if !decode(w, r, &body) {
		return
	}
	authorization, err := s.supervisor.AuthorizeCloudflare(r.Context(), body.Token, supervisor.AuthorizedOnHost)
	var refusal *supervisor.CloudflareError
	switch {
	case err == nil:
		s.logger.Info("Cloudflare authorized on the host", "requester", requesterOf(r), "zones", len(authorization.Zones))
		writeData(w, http.StatusOK, authorization)
	case errors.As(err, &refusal):
		writeError(w, http.StatusUnprocessableEntity, "cloudflare_"+refusal.Code, refusal.Message)
	default:
		s.internalError(w, err)
	}
}

func (s *Server) cloudflareAuthorization(w http.ResponseWriter, _ *http.Request) {
	authorization, err := s.supervisor.CurrentCloudflareAuthorization()
	if err != nil {
		writeError(w, http.StatusNotFound, "cloudflare_authorization_required", "No Cloudflare authorization is waiting.")
		return
	}
	writeData(w, http.StatusOK, authorization)
}

func (s *Server) forgetCloudflare(w http.ResponseWriter, _ *http.Request) {
	s.supervisor.ForgetCloudflareAuthorization()
	writeData(w, http.StatusOK, map[string]bool{"forgotten": true})
}

func (s *Server) writeJob(w http.ResponseWriter, job state.Job, err error) {
	switch {
	case err == nil:
		writeData(w, http.StatusAccepted, job)
	case errors.Is(err, jobs.ErrBusy):
		writeError(w, http.StatusConflict, "operation_in_progress", "Another maintenance operation is running. Wait for it to finish.")
	case errors.Is(err, supervisor.ErrNoDeployment):
		writeError(w, http.StatusConflict, "no_deployment", "No managed deployment is configured.")
	case errors.Is(err, runtime.ErrNotManaged):
		writeError(w, http.StatusBadRequest, "not_managed", err.Error())
	default:
		s.internalError(w, err)
	}
}

func (s *Server) logs(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	service := query.Get("service")
	tail := defaultLogTail
	if raw := query.Get("tail"); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 || value > maxLogTail {
			writeError(w, http.StatusBadRequest, "invalid_request", fmt.Sprintf("tail must be between 1 and %d.", maxLogTail))
			return
		}
		tail = value
	}
	follow := query.Get("follow") == "true"
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	writer := &flushWriter{w: w}
	err := s.supervisor.Logs(r.Context(), service, runtime.LogOptions{Tail: tail, Follow: follow, Timestamps: query.Get("timestamps") == "true"}, writer)
	if err == nil || writer.wrote {
		return
	}
	switch {
	case errors.Is(err, runtime.ErrNotManaged):
		writeError(w, http.StatusNotFound, "not_managed", err.Error())
	case errors.Is(err, supervisor.ErrNoDeployment):
		writeError(w, http.StatusConflict, "no_deployment", "No managed deployment is configured.")
	default:
		s.internalError(w, err)
	}
}

type flushWriter struct {
	w     http.ResponseWriter
	wrote bool
}

func (f *flushWriter) Write(p []byte) (int, error) {
	if !f.wrote {
		f.w.WriteHeader(http.StatusOK)
		f.wrote = true
	}
	n, err := f.w.Write(p)
	if flusher, ok := f.w.(http.Flusher); ok {
		flusher.Flush()
	}
	return n, err
}

func (s *Server) internalError(w http.ResponseWriter, err error) {
	s.logger.Error("management request failed", "error", err)
	writeError(w, http.StatusInternalServerError, "internal_error", "The Supervisor could not complete the request. See the Supervisor journal.")
}

func decode[T any](w http.ResponseWriter, r *http.Request, target *T) bool {
	if r.ContentLength == 0 && r.Header.Get("Content-Type") == "" {
		return true
	}
	if r.Header.Get("Content-Type") != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, "unsupported_media_type", "Send application/json.")
		return false
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBodyBytes))
	decoder.DisallowUnknownFields()
	// Decode through a pointer so explicit null cannot masquerade as an
	// empty request (which can select every managed service).
	decoded := target
	if err := decoder.Decode(&decoded); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", "The request body is not valid: "+err.Error())
		return false
	}
	if decoded == nil {
		writeError(w, http.StatusBadRequest, "invalid_request", "The request body must contain one JSON object.")
		return false
	}
	if _, err := decoder.Token(); !errors.Is(err, io.EOF) {
		writeError(w, http.StatusBadRequest, "invalid_request", "The request body must contain one JSON object.")
		return false
	}
	return true
}

// Envelope is the response body.
type Envelope struct {
	Data  json.RawMessage `json:"data,omitempty"`
	Error *Error          `json:"error,omitempty"`
}

// Error is the machine-readable failure.
type Error struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func writeData(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"data": data})
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"error": Error{Code: code, Message: message}})
}
