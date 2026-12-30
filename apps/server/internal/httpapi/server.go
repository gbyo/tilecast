package httpapi

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"

	"github.com/tilecast/tilecast/apps/server/internal/connectivity"
	"github.com/tilecast/tilecast/apps/server/internal/coreevents"

	"github.com/go-chi/chi/v5/middleware"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/approvals"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/authz"
	"github.com/tilecast/tilecast/apps/server/internal/backup"
	"github.com/tilecast/tilecast/apps/server/internal/campaigns"
	"github.com/tilecast/tilecast/apps/server/internal/config"
	"github.com/tilecast/tilecast/apps/server/internal/contenthealth"
	"github.com/tilecast/tilecast/apps/server/internal/demo"
	"github.com/tilecast/tilecast/apps/server/internal/devices"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/catalog"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/installer"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/pipeline"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/wasm"
	"github.com/tilecast/tilecast/apps/server/internal/fleetops"
	"github.com/tilecast/tilecast/apps/server/internal/pluginsecrets"

	"github.com/tilecast/tilecast/apps/server/internal/fonts"
	"github.com/tilecast/tilecast/apps/server/internal/integrations"
	"github.com/tilecast/tilecast/apps/server/internal/layouts"
	"github.com/tilecast/tilecast/apps/server/internal/livestream"
	"github.com/tilecast/tilecast/apps/server/internal/managed"
	"github.com/tilecast/tilecast/apps/server/internal/media"
	"github.com/tilecast/tilecast/apps/server/internal/mosaic"
	"github.com/tilecast/tilecast/apps/server/internal/notify"
	"github.com/tilecast/tilecast/apps/server/internal/oauth"
	"github.com/tilecast/tilecast/apps/server/internal/playbackplan"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	"github.com/tilecast/tilecast/apps/server/internal/presentations"
	"github.com/tilecast/tilecast/apps/server/internal/presentnet"
	"github.com/tilecast/tilecast/apps/server/internal/scheduling"
	"github.com/tilecast/tilecast/apps/server/internal/settings"
	"github.com/tilecast/tilecast/apps/server/internal/snapshots"
	"github.com/tilecast/tilecast/apps/server/internal/span"
	"github.com/tilecast/tilecast/apps/server/internal/takeovers"
	"github.com/tilecast/tilecast/apps/server/internal/updates"
)

type Dependencies struct {
	Auth                 *auth.Service
	Devices              *devices.Service
	Media                *media.Service
	Fonts                *fonts.Service
	Playlists            *playlists.Service
	Campaigns            *campaigns.Service
	Presentations        *presentations.Service
	Plugins              *plugins.Service
	Marketplace          *catalog.Service
	Installer            *installer.Service
	Packages             *pipeline.Service
	WASM                 *wasm.Service
	Layouts              *layouts.Service
	Scheduling           *scheduling.Service
	Settings             *settings.Service
	Updates              *updates.Service
	Takeovers            *takeovers.Service
	Notifications        *notify.Service
	ContentHealth        *contenthealth.Service
	Fleet                *fleetops.Service
	Integrations         *integrations.Service
	Approvals            *approvals.Service
	Snapshots            *snapshots.Service
	Mosaic               *mosaic.Service
	Span                 *span.Service
	PresentationNetworks *presentnet.Service
	DB                   *pgxpool.Pool
	Logger               *slog.Logger
	CookieName           string
	SecureCookies        bool
	ReleasePublishToken  string
	PublicURL            string
	// TrustedProxies are the reverse proxies whose X-Forwarded-For header
	// clientAddress believes.
	TrustedProxies      []netip.Prefix
	TrustedProxyService string
	// LocalPlayerURL is the optional local Player origin of the same
	// Server. It only selects the address installers write.
	LocalPlayerURL string
	// WebAuthn is the relying party override, when one is configured.
	WebAuthn     config.WebAuthnConfig
	Operations   OperationsConfig
	Backups      *backup.Service
	BackupWorker *backup.Worker
	// PluginSecrets is the plugin secret store, for the key status, the
	// export confirmation, and the restore check.
	PluginSecrets *pluginsecrets.Store
	BackupLimits  backup.Limits
	// Demo is set only when TILECAST_ENV is demo. It is the single switch for
	// every Demo Mode behavior in the request layer.
	Demo *demo.Runtime
	// Managed is the Supervisor link of a Tilecast Managed installation.
	// Nil is Tilecast Container.
	Managed *managed.Link
	// Deployment records where each described deployment setting came
	// from, for the configuration ownership view.
	Deployment []config.Variable
	// StorageRoots are the directories that the storage view measures.
	StorageRoots StorageRoots
}

type OperationsConfig struct {
	MaxTakeoverDurationHours    int
	MaxTakeoverTargets          int
	MaxPendingCommands          int
	DefaultCommandExpiryMinutes int
	MaxIdentifySeconds          int
	CommandRetentionDays        int
}

type server struct {
	auth                  *auth.Service
	authz                 *authz.Authorizer
	registeredObjectRules map[string]bool
	devices               *devices.Service
	media                 *media.Service
	fonts                 *fonts.Service
	playlists             *playlists.Service
	playbackPlan          *playbackplan.Inspector
	playbackAgenda        *playbackplan.SnapshotCurrent
	campaigns             *campaigns.Service
	presentations         *presentations.Service
	plugins               *plugins.Service
	marketplace           *catalog.Service
	installer             *installer.Service
	packages              *pipeline.Service
	wasm                  *wasm.Service
	layouts               *layouts.Service
	scheduling            *scheduling.Service
	db                    *pgxpool.Pool
	logger                *slog.Logger
	cookieName            string
	secureCookies         bool
	authLimiter           *rateLimiter
	authRequestLimiter    *rateLimiter
	pairingLimiter        *rateLimiter
	codeLimiter           *rateLimiter
	operationsLimiter     *rateLimiter
	webhookLimiter        *rateLimiter
	trustedProxies        []netip.Prefix
	trustedProxyService   string
	operations            OperationsConfig
	settings              *settings.Service
	updates               *updates.Service
	takeovers             *takeovers.Service
	// events receives core events in the transaction of each change; the
	// plugin service implements it. Nil drops them.
	events coreevents.Sink
	// connectivity records screen connectivity transitions; see
	// connectivitySweeper. Concurrent incident reads build it once.
	connectivity                  *connectivity.Sweeper
	connectivityOnce              sync.Once
	activityRetentionOnce         sync.Once
	activityRetentionMu           sync.Mutex
	activityRetentionWake         chan struct{}
	notifications                 *notify.Service
	contentHealthService          *contenthealth.Service
	fleet                         *fleetops.Service
	integrations                  *integrations.Service
	oauth                         *oauth.Service
	approvals                     *approvals.Service
	snapshots                     *snapshots.Service
	mosaic                        *mosaic.Service
	span                          *span.Service
	presentationNetworks          *presentnet.Service
	liveStreams                   *livestream.Service
	releasePublishTokenHash       [32]byte
	releasePublishTokenConfigured bool
	startedAt                     time.Time
	backups                       *backup.Service
	pluginSecrets                 *pluginsecrets.Store
	backupWorker                  *backup.Worker
	backupLimits                  backup.Limits
	publicURL                     string
	localPlayerURL                string
	webAuthnOverride              config.WebAuthnConfig
	installLimiter                *rateLimiter
	demo                          *demo.Runtime
	managedLink                   *managed.Link
	deploymentInventory           []config.Variable
	storageRoots                  StorageRoots
	storage                       *storageCache
}

type contextKey string

const sessionContextKey contextKey = "session"

// API is the HTTP handler together with the background work the request layer
// owns. AirPlay group preparation is durable state that has to be reconciled at
// startup and on a timer, not only while a request is in flight, so the process
// needs a handle on it.
type API struct {
	http.Handler
	server *server
}

// ReconcileAirplaySessions advances or fails every group AirPlay session that
// is still preparing. Safe to call repeatedly and concurrently.
func (a *API) ReconcileAirplaySessions(ctx context.Context) {
	a.server.ReconcileAirplaySessions(ctx)
}

func New(deps Dependencies) *API {
	s := &server{
		auth:                  deps.Auth,
		authz:                 authz.New(deps.DB),
		registeredObjectRules: map[string]bool{},
		activityRetentionWake: make(chan struct{}, 1),
		devices:               deps.Devices,
		media:                 deps.Media,
		fonts:                 deps.Fonts,
		playlists:             deps.Playlists,
		campaigns:             deps.Campaigns,
		presentations:         deps.Presentations,
		plugins:               deps.Plugins,
		marketplace:           deps.Marketplace,
		installer:             deps.Installer,
		packages:              deps.Packages,
		wasm:                  deps.WASM,
		layouts:               deps.Layouts,
		scheduling:            deps.Scheduling,
		db:                    deps.DB,
		logger:                deps.Logger,
		cookieName:            deps.CookieName,
		secureCookies:         deps.SecureCookies,
		authLimiter:           newRateLimiter(10, 10*time.Minute),
		authRequestLimiter:    newRateLimiter(300, 10*time.Minute),
		pairingLimiter:        newRateLimiter(10, time.Minute),
		codeLimiter:           newRateLimiter(30, 10*time.Minute),
		operationsLimiter:     newRateLimiter(60, time.Minute),
		webhookLimiter:        newRateLimiter(webhookAddressLimit, webhookAddressWindow),
		// Provisioning is unauthenticated by necessity — the box has no
		// credential until it pairs — so it gets its own budget, generous
		// enough for a cart of machines behind one NAT.
		installLimiter:       newRateLimiter(60, time.Minute),
		publicURL:            deps.PublicURL,
		trustedProxies:       deps.TrustedProxies,
		trustedProxyService:  deps.TrustedProxyService,
		localPlayerURL:       deps.LocalPlayerURL,
		webAuthnOverride:     deps.WebAuthn,
		operations:           deps.Operations,
		settings:             deps.Settings,
		updates:              deps.Updates,
		takeovers:            deps.Takeovers,
		notifications:        deps.Notifications,
		contentHealthService: deps.ContentHealth,
		fleet:                deps.Fleet,
		integrations:         deps.Integrations,
		oauth:                oauth.NewService(deps.DB),
		approvals:            deps.Approvals,
		snapshots:            deps.Snapshots,
		mosaic:               deps.Mosaic,
		span:                 deps.Span,
		presentationNetworks: deps.PresentationNetworks,
		liveStreams:          livestream.NewService(deps.Devices),
		startedAt:            time.Now(),
		backups:              deps.Backups,
		pluginSecrets:        deps.PluginSecrets,
		backupWorker:         deps.BackupWorker,
		backupLimits:         deps.BackupLimits,
		demo:                 deps.Demo,
		managedLink:          deps.Managed,
		deploymentInventory:  deploymentSettings(deps.Deployment),
		storageRoots:         deps.StorageRoots,
		storage:              &storageCache{},
	}
	if deps.Plugins != nil {
		s.events = deps.Plugins
	}
	if s.fleet != nil {
		// The command path lives on the server, so bulk sending and single
		// sending share one implementation.
		s.fleet.SetCommandEnqueuer(s)
		s.fleet.SetCommandApplicability(devices.PlatformSupportsCommand)
		s.fleet.SetScopeAuthorizer(s.authorizer())
	}
	if s.media != nil && s.auth != nil {
		// Upload finalization re-decides the destination folder against the
		// creator's live role and content access, including when the
		// background reconciler finishes an interrupted upload.
		s.media.SetUploadAuthorizer(s.authorizeUploadDestination)
	}
	if s.devices != nil {
		// A heartbeat that reports the last preparing participant as ready should
		// release the gateway immediately rather than wait for the periodic sweep.
		s.devices.SetAirplayReconciler(s.reconcileAirplaySession)
	}
	if deps.ReleasePublishToken != "" {
		s.releasePublishTokenHash = sha256.Sum256([]byte(deps.ReleasePublishToken))
		s.releasePublishTokenConfigured = true
	}
	if s.operations.MaxTakeoverDurationHours == 0 {
		s.operations = OperationsConfig{24, 250, 50, 10, 120, 30}
	}
	if s.takeovers == nil && s.db != nil && s.playlists != nil {
		var notifier takeovers.Notifier
		if s.devices != nil {
			notifier = s.devices
		}
		s.takeovers = takeovers.NewService(s.db, s.playlists, notifier, time.Duration(s.operations.MaxTakeoverDurationHours)*time.Hour)
	}
	if s.db != nil && s.playlists != nil && s.scheduling != nil && s.presentations != nil {
		s.playbackAgenda = playbackplan.NewSnapshotCurrent(s.db, s.playlists, s.scheduling, s.presentations)
		s.playbackPlan = playbackplan.NewInspector(s.playbackAgenda, playbackplan.NewHistory(s.db))
	}
	return &API{Handler: s.routes(), server: s}
}

// connectivitySweeper is the connectivity sweep of incident reads. The
// notify worker runs the same sweep in the background.
func (s *server) connectivitySweeper() *connectivity.Sweeper {
	s.connectivityOnce.Do(func() {
		s.connectivity = connectivity.NewSweeper(s.db, s.events)
	})
	return s.connectivity
}

// requireCapability refuses a request whose principal's role does not grant
// capability. It is the management authorization boundary: every route names
// the kind of work it performs, and a session and a bearer grant reach the
// same decision because both resolve the live role. A grant's scope ceiling
// is checked separately by requireScope.
func (s *server) requireCapability(capability auth.Capability) func(http.Handler) http.Handler {
	return s.requireAnyCapability(capability)
}

// requireAnyCapability passes when the principal holds at least one of
// capabilities. It is for reads that several areas legitimately share.
func (s *server) requireAnyCapability(capabilities ...auth.Capability) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			principal, ok := principalOf(r)
			if !ok {
				writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
				return
			}
			if !principal.CanAny(capabilities...) {
				writeError(w, http.StatusForbidden, "insufficient_role", "Your role does not allow this action.")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// can reports whether the request's principal holds capability.
func (s *server) can(r *http.Request, capability auth.Capability) bool {
	principal, ok := principalOf(r)
	return ok && principal.Can(capability)
}

// resolvePrincipal attaches the live role's effective capabilities. Both the
// session and the bearer path call it, so they cannot diverge.
func (s *server) resolvePrincipal(ctx context.Context, principal auth.Principal) (auth.Principal, error) {
	capabilities, err := s.auth.ResolveCapabilities(ctx, principal.User.Role)
	if err != nil {
		return auth.Principal{}, err
	}
	principal.Capabilities = capabilities
	return principal, nil
}

func (s *server) health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"status": "ok", "service": "tilecast-server"}})
}

func (s *server) ready(w http.ResponseWriter, r *http.Request) {
	if s.backups != nil && s.backups.Guard().RestoreActive() {
		writeError(w, http.StatusServiceUnavailable, "restore_in_progress", "A restore is in progress. Tilecast will be back shortly.")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	if err := s.db.Ping(ctx); err != nil {
		writeError(w, http.StatusServiceUnavailable, "database_unavailable", "The database is not ready.")
		return
	}
	if s.media != nil {
		diagnostics, err := s.media.Diagnostics()
		if err != nil || diagnostics["ffmpegAvailable"] != true || diagnostics["ffprobeAvailable"] != true {
			writeError(w, http.StatusServiceUnavailable, "media_infrastructure_unavailable", "Media storage or processing tools are not ready.")
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"status": "ready"}})
}

func (s *server) authStatus(w http.ResponseWriter, r *http.Request) {
	required, err := s.auth.SetupRequired(r.Context())
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	passkeysAvailable, passkeyReason := s.auth.PasskeysAvailable()
	result := map[string]any{
		"setupRequired":             required,
		"authenticated":             false,
		"passkeysAvailable":         passkeysAvailable,
		"passkeysUnavailableReason": passkeyReason,
	}
	if required && s.auth.SetupCodeRequired() {
		result["setupCodeRequired"] = true
		if s.restoreAvailable() {
			result["restoreAvailable"] = true
		}
	}
	if s.demo != nil {
		result["demoMode"] = true
	}
	if !required {
		var session auth.Session
		authenticated := false
		if header := r.Header.Get("Authorization"); header != "" {
			// An explicit Authorization header is the authentication
			// attempt: a Bearer [REDACTED] grant answers whoami for API clients, or
			// the caller is anonymous. There is no cookie or demo
			// fallback behind an explicit credential. Only the user
			// identity is reported; there is no session and therefore
			// no CSRF token.
			if credential, ok := parseAuthorization(header, "Bearer"); ok {
				if grant, err := s.oauth.LookupBearer(r.Context(), credential); err == nil {
					if user, err := s.activeUser(r.Context(), grant.UserID); err == nil && user.ID != uuid.Nil {
						pending, _ := s.enrollmentPending(r.Context(), user, s.mfaPolicy(r))
						capabilities, err := s.auth.ResolveCapabilities(r.Context(), user.Role)
						if err != nil {
							s.internalError(w, r, err)
							return
						}
						result["authenticated"] = true
						result["user"] = user
						result["capabilities"] = capabilities.Strings()
						result["authMethod"] = grant.BearerAuthMethod()
						result["mfaEnrollmentRequired"] = pending
						authenticated = true
					}
				}
			}
		} else {
			if cookie, err := r.Cookie(s.cookieName); err == nil {
				if session, err = s.auth.Authenticate(r.Context(), cookie.Value); err == nil {
					authenticated = true
				}
			}
			if !authenticated {
				session, authenticated = s.demoSession(r.Context(), w)
			}
			if authenticated && result["authenticated"] != true {
				capabilities, err := s.auth.ResolveCapabilities(r.Context(), session.User.Role)
				if err != nil {
					s.internalError(w, r, err)
					return
				}
				result["authenticated"] = true
				result["user"] = session.User
				result["capabilities"] = capabilities.Strings()
				result["csrfToken"] = session.CSRFToken
				result["authMethod"] = session.AuthMethod
				result["mfaEnrollmentRequired"] = session.EnrollmentPending
			}
		}
		if result["authenticated"] != true {
			// The sign-in page draws the built-in background in layers and
			// needs to know before it requests an image. An unreadable value
			// leaves the field out; the page then shows the image route,
			// which falls back to the built-in artwork itself.
			if kind, err := s.loginBackgroundKind(r.Context()); err == nil {
				result["loginBackground"] = kind
			} else {
				s.logger.Warn("login background lookup failed", "error", err)
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": result})
}

type setupRequest struct {
	OrganizationName string `json:"organizationName"`
	OwnerName        string `json:"ownerName"`
	Username         string `json:"username"`
	Password         string `json:"password"`
	SetupCode        string `json:"setupCode,omitempty"`
	// Timezone is the organization's default timezone. Studio sends the
	// browser's zone; omitted, the installation starts with UTC.
	Timezone string `json:"timezone,omitempty"`
}

func (s *server) setup(w http.ResponseWriter, r *http.Request) {
	var body setupRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	session, err := s.auth.Setup(r.Context(), auth.SetupInput{
		OrganizationName: body.OrganizationName,
		OwnerName:        body.OwnerName,
		Username:         body.Username,
		Password:         body.Password,
		SetupCode:        body.SetupCode,
		Timezone:         body.Timezone,
	})
	switch {
	case errors.Is(err, auth.ErrSetupCodeRequired):
		writeError(w, http.StatusForbidden, "setup_code_required", err.Error())
		return
	case errors.Is(err, auth.ErrSetupCodeInvalid):
		writeError(w, http.StatusForbidden, "setup_code_invalid", err.Error())
		return
	case errors.Is(err, auth.ErrSetupCodeExpired):
		writeError(w, http.StatusForbidden, "setup_code_expired", err.Error())
		return
	case errors.Is(err, auth.ErrSetupCodeLocked):
		writeError(w, http.StatusTooManyRequests, "setup_code_locked", err.Error())
		return
	}
	if errors.Is(err, auth.ErrSetupComplete) {
		writeError(w, http.StatusConflict, "setup_complete", err.Error())
		return
	}
	if err != nil {
		if isInputError(err) {
			writeError(w, http.StatusUnprocessableEntity, "validation_failed", err.Error())
			return
		}
		s.internalError(w, r, err)
		return
	}
	capabilities, _ := auth.BuiltinCapabilities(auth.RoleOwner)
	s.setSessionCookie(w, session)
	writeJSON(w, http.StatusCreated, map[string]any{"data": map[string]any{"user": session.User, "csrfToken": session.CSRFToken, "capabilities": capabilities.Strings()}})
}

type setupCodeRequest struct {
	SetupCode string `json:"setupCode"`
}

// verifySetupCode lets Studio confirm the setup code before it asks for
// the Owner account. The code stays valid; setup consumes it.
func (s *server) verifySetupCode(w http.ResponseWriter, r *http.Request) {
	var body setupCodeRequest
	if err := decodeJSONLimit(w, r, &body, 1<<10); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if err := s.auth.VerifySetupCode(r.Context(), body.SetupCode); err != nil {
		s.writeSetupCodeError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type loginRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

func (s *server) login(w http.ResponseWriter, r *http.Request) {
	var body loginRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	result, err := s.auth.Login(r.Context(), auth.LoginInput{Username: body.Username, Password: body.Password}, s.mfaPolicy(r))
	if errors.Is(err, auth.ErrInvalidCredentials) || errors.Is(err, auth.ErrInactive) {
		writeError(w, http.StatusUnauthorized, "invalid_credentials", "The username or password is incorrect.")
		return
	}
	if errors.Is(err, auth.ErrNoUsableFactor) {
		s.writeMFAError(w, r, err)
		return
	}
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	// A correct password on an enrolled account produces a challenge, not a
	// session. No cookie is set until the second factor is presented.
	if result.Challenge != nil {
		writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{
			"mfaRequired":    true,
			"challengeToken": result.Challenge.Token,
			"methods":        result.Challenge.Methods,
		}})
		return
	}
	s.sessionResponse(w, r, http.StatusOK, *result.Session)
}

func (s *server) logout(w http.ResponseWriter, r *http.Request) {
	session := r.Context().Value(sessionContextKey).(auth.Session)
	if err := s.auth.Logout(r.Context(), session.Token, session.User.ID); err != nil {
		s.internalError(w, r, err)
		return
	}
	http.SetCookie(w, &http.Cookie{Name: s.cookieName, Value: "", Path: "/", HttpOnly: true, Secure: s.secureCookies, SameSite: http.SameSiteStrictMode, MaxAge: -1})
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) requireSession(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cookie, err := r.Cookie(s.cookieName)
		if err != nil {
			writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
			return
		}
		session, err := s.auth.Authenticate(r.Context(), cookie.Value)
		if err != nil {
			writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
			return
		}
		// The session stays the credential. The principal is the user:
		// management authorization below reads it, and future bearer
		// credentials will produce the same shape.
		principal, err := s.resolvePrincipal(r.Context(), auth.PrincipalFromSession(session))
		if err != nil {
			s.internalError(w, r, err)
			return
		}
		ctx := context.WithValue(r.Context(), sessionContextKey, session)
		next.ServeHTTP(w, r.WithContext(auth.WithPrincipal(ctx, principal)))
	})
}

// requireEnrollment closes the dashboard to a session that still owes the
// organization a second factor. The security endpoints are registered outside
// this group so the user can actually enroll, and the gate is a hard server
// check rather than a dashboard redirect.
func (s *server) requireEnrollment(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if principal, ok := principalOf(r); ok && principal.EnrollmentPending {
			writeError(w, http.StatusForbidden, "mfa_enrollment_required", "This organization requires multi-factor authentication. Finish enrollment to continue.")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *server) requireCSRF(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// CSRF depends on the credential type. A bearer grant carries no
		// ambient browser authority, so API clients never manufacture an
		// X-CSRF-Token; only cookie-backed browser requests need one.
		if principal, ok := principalOf(r); ok && principal.CredentialKind == auth.CredentialKindGrant {
			next.ServeHTTP(w, r)
			return
		}
		session, ok := r.Context().Value(sessionContextKey).(auth.Session)
		if !ok {
			writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
			return
		}
		provided := r.Header.Get("X-CSRF-Token")
		if len(provided) != len(session.CSRFToken) || subtle.ConstantTimeCompare([]byte(provided), []byte(session.CSRFToken)) != 1 {
			writeError(w, http.StatusForbidden, "csrf_failed", "The request could not be verified.")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *server) requireReleasePublisher(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if credential, ok := parseAuthorization(r.Header.Get("Authorization"), "Bearer"); ok {
			provided := sha256.Sum256([]byte(credential))
			if !s.releasePublishTokenConfigured || subtle.ConstantTimeCompare(provided[:], s.releasePublishTokenHash[:]) != 1 {
				writeError(w, http.StatusUnauthorized, "release_publish_token_invalid", "The release publishing token is invalid.")
				return
			}
			next.ServeHTTP(w, r)
			return
		}
		s.requireSession(s.requireCapability(auth.CapPlayerReleases)(s.requireCSRF(next))).ServeHTTP(w, r)
	})
}

func (s *server) setSessionCookie(w http.ResponseWriter, session auth.Session) {
	http.SetCookie(w, &http.Cookie{
		Name: s.cookieName, Value: session.Token, Path: "/", HttpOnly: true, Secure: s.secureCookies,
		SameSite: http.SameSiteStrictMode, Expires: session.ExpiresAt, MaxAge: int(time.Until(session.ExpiresAt).Seconds()),
	})
}

func decodeJSON(w http.ResponseWriter, r *http.Request, target any) error {
	return decodeJSONLimit(w, r, target, 1<<20)
}

func decodeJSONLimit(w http.ResponseWriter, r *http.Request, target any, maximumBytes int64) error {
	r.Body = http.MaxBytesReader(w, r.Body, maximumBytes)
	return decodeJSONReader(r, r.Body, target)
}

// decodeJSONReader applies the strict request contract (one JSON object, no
// unknown fields) to an already-bounded body. Handlers that need the raw bytes
// as well read them first and pass a reader over them.
func decodeJSONReader(r *http.Request, body io.Reader, target any) error {
	decoder := json.NewDecoder(body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		category := "malformed"
		message := "Request body contains malformed JSON."
		if errors.Is(err, io.EOF) {
			category, message = "missing", "Request body is missing."
		} else if strings.HasPrefix(err.Error(), "json: unknown field ") {
			category = "unsupported_field"
			field := strings.Trim(err.Error()[len("json: unknown field "):], `"`)
			message = "Unsupported request field: " + field + "."
		} else if typeError := new(json.UnmarshalTypeError); errors.As(err, &typeError) {
			category = "invalid_field_type"
			message = "Request field has an invalid value type: " + typeError.Field + "."
		}
		slog.Default().Warn("request JSON rejected", "error", err, "category", category, "request_id", middleware.GetReqID(r.Context()), "path", r.URL.Path)
		return errors.New(message)
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return errors.New("Request body must contain one JSON object.")
	}
	return nil
}

func (s *server) internalError(w http.ResponseWriter, r *http.Request, err error) {
	s.logger.Error("request failed", "error", err, "request_id", middleware.GetReqID(r.Context()), "path", r.URL.Path)
	writeError(w, http.StatusInternalServerError, "internal_error", "Tilecast could not complete the request.")
}

func isInputError(err error) bool {
	message := err.Error()
	return strings.Contains(message, "must be") || strings.Contains(message, "characters")
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{"error": map[string]string{"code": code, "message": message}})
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
