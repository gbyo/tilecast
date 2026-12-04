package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/google/uuid"
)

// Access is the authorization the host applies before a plugin handler runs.
// Every level requires an authenticated Tilecast user, whether the
// credential was a session cookie or a bearer grant; there is no plugin
// route that a Player credential or an integration token can reach.
type Access struct {
	level      accessLevel
	capability string
}

type accessLevel int

const (
	accessViewer accessLevel = iota + 1
	accessManager
	accessSession
	accessCapability
	accessKiosk
)

var (
	// AccessViewer allows any authenticated user whose role may use plugins
	// (the core plugins.use capability). Use it for reads.
	AccessViewer = Access{level: accessViewer}
	// AccessManager allows a user whose role may manage plugins (the core
	// plugins.manage capability: Owner and Administrator among the built-in
	// roles) with the admin grant scope, and requires the session CSRF token
	// on cookie requests. Use it for configuration writes.
	AccessManager = Access{level: accessManager}
	// AccessSession allows any authenticated user whose role may use plugins,
	// requires the CSRF token on unsafe cookie requests but never on bearer
	// requests, and leaves the finer authorization to the handler through
	// PrincipalFrom.
	AccessSession = Access{level: accessSession}
)

// AccessCapability allows a user who holds one capability: a plugin
// capability of the same plugin, named by its short name (see
// Manifest.Access), or a core capability, named by its full key such as
// "screen.read". plugins.use is always required as well. The host applies the
// CSRF token and the write grant scope to unsafe requests, and the read
// scope to safe ones, as for AccessSession.
func AccessCapability(name string) Access {
	return Access{level: accessCapability, capability: name}
}

// AccessKiosk is AccessCapability for one plugin capability of the same
// plugin, named by its short name, that a kiosk can also reach. The host
// serves the route to a signed-in user who holds the capability, and below
// /api/v1/kiosk to an enrolled kiosk of this plugin that holds it. A kiosk
// never reaches any other route. See docs/plugin-api-v3.md, "Kiosks".
func AccessKiosk(name string) Access {
	return Access{level: accessKiosk, capability: name}
}

// Capability is the capability name of an AccessCapability or AccessKiosk
// level, and empty for every other level.
func (a Access) Capability() string { return a.capability }

// IsCapability reports whether the level needs one capability:
// AccessCapability or AccessKiosk.
func (a Access) IsCapability() bool {
	return a.level == accessCapability || a.level == accessKiosk
}

// IsKiosk reports whether the level is AccessKiosk.
func (a Access) IsKiosk() bool { return a.level == accessKiosk }

// Valid reports whether the value is one of the declared levels.
func (a Access) Valid() bool {
	switch a.level {
	case accessViewer, accessManager, accessSession:
		return a.capability == ""
	case accessCapability, accessKiosk:
		return a.capability != ""
	}
	return false
}

// Handler is a plugin HTTP handler. Returning an error lets the host write the
// standard error envelope: sentinel errors map to fixed codes, an *APIError is
// written as given, and anything else is logged and answered with 500.
type Handler func(w http.ResponseWriter, r *http.Request) error

// Router registers plugin routes below /api/v1. Path parameters use
// net/http's {name} syntax and are read with r.PathValue.
type Router interface {
	Handle(method, pattern string, access Access, handler Handler)
	HandleWithRateLimit(method, pattern string, access Access, rateLimit RateLimit, handler Handler)
}

// RateLimit selects a host-owned limiter for a route. The operations class
// protects manual requests that can cause significant server or upstream work.
type RateLimit string

const (
	RateLimitNone       RateLimit = ""
	RateLimitOperations RateLimit = "operations"
)

// Principal is the authenticated dashboard user of a request.
type Principal struct {
	UserID uuid.UUID
	// Role is the user's role key. Built-in roles are owner, administrator,
	// editor, contributor, and viewer; an installation may also define
	// custom roles, whose keys start with "custom.". Decide authorization
	// with Can, not by comparing role names. Only the Owner identity itself
	// ("owner") carries meaning of its own.
	Role string
	// Capabilities are the core capabilities the user's role grants, such as
	// "plugins.manage" or "datasource.manage". The host resolves them from
	// the live role on every request.
	Capabilities []string
	// Kiosk is set when an enrolled kiosk, not a person, makes the request.
	// UserID is then the account that created the kiosk, Role is empty, and
	// Capabilities hold only the kiosk's plugin capabilities.
	Kiosk *KioskPrincipal
}

// KioskPrincipal identifies the kiosk behind a request.
type KioskPrincipal struct {
	ID   uuid.UUID
	Name string
	// Page is the kiosk page ID the kiosk shows.
	Page string
	// InstanceID is the instance an operator chose for the kiosk, if any.
	InstanceID *uuid.UUID
}

// Can reports whether the principal's role grants a core capability.
func (p Principal) Can(capability string) bool {
	for _, held := range p.Capabilities {
		if held == capability {
			return true
		}
	}
	return false
}

// CanManage reports whether the principal may change plugin configuration:
// the core plugins.manage capability. A principal built without
// capabilities (an older test fixture) falls back to the built-in Owner and
// Administrator roles.
func (p Principal) CanManage() bool {
	if p.Capabilities == nil {
		return p.Role == "owner" || p.Role == "administrator"
	}
	return p.Can("plugins.manage")
}

type principalKey struct{}

// WithPrincipal is called by the host; plugins read the value back with
// PrincipalFrom.
func WithPrincipal(ctx context.Context, principal Principal) context.Context {
	return context.WithValue(ctx, principalKey{}, principal)
}

// PrincipalFrom returns the request's dashboard user.
func PrincipalFrom(ctx context.Context) (Principal, bool) {
	principal, ok := ctx.Value(principalKey{}).(Principal)
	return principal, ok
}

// Sentinel errors a plugin wraps with detail (fmt.Errorf("%w: ...", ...)).
var (
	// ErrNotFound: the plugin resource does not exist (404).
	ErrNotFound = errors.New("plugin instance not found")
	// ErrInvalid: the input breaks a rule; the wrapped message is shown (400).
	ErrInvalid = errors.New("invalid plugin configuration")
	// ErrNotInstalled: the plugin is not installed (409).
	ErrNotInstalled = errors.New("plugin is not installed")
	// ErrOutOfScope: the operator may not target those screens (403
	// out_of_scope). ScreenAccess returns it; a plugin passes it through.
	ErrOutOfScope = errors.New("some of the selected screens are outside your screen access")
)

// APIError is an explicit HTTP error response.
type APIError struct {
	Status  int
	Code    string
	Message string
	Details map[string]any
}

func (e *APIError) Error() string { return e.Message }

// MaxRequestBytes is the default request-body limit for DecodeJSON.
const MaxRequestBytes = 1 << 20

// DecodeJSON applies the Tilecast request contract: one JSON object, no
// unknown fields, and a bounded body. The returned error is an *APIError
// with code invalid_request.
func DecodeJSON(w http.ResponseWriter, r *http.Request, target any) error {
	return DecodeJSONLimit(w, r, target, MaxRequestBytes)
}

func DecodeJSONLimit(w http.ResponseWriter, r *http.Request, target any, maximumBytes int64) error {
	r.Body = http.MaxBytesReader(w, r.Body, maximumBytes)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	invalid := func(message string) error {
		return &APIError{Status: http.StatusBadRequest, Code: "invalid_request", Message: message}
	}
	if err := decoder.Decode(target); err != nil {
		var typeError *json.UnmarshalTypeError
		switch {
		case errors.Is(err, io.EOF):
			return invalid("Request body is missing.")
		case strings.HasPrefix(err.Error(), "json: unknown field "):
			field := strings.Trim(err.Error()[len("json: unknown field "):], `"`)
			return invalid("Unsupported request field: " + field + ".")
		case errors.As(err, &typeError):
			return invalid("Request field has an invalid value type: " + typeError.Field + ".")
		default:
			return invalid("Request body contains malformed JSON.")
		}
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return invalid("Request body must contain one JSON object.")
	}
	return nil
}

// WriteData writes the standard success envelope {"data": value}.
func WriteData(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"data": value})
}

// PathUUID reads a UUID path parameter. A malformed value is reported as not
// found, never as a server error.
func PathUUID(r *http.Request, name string) (uuid.UUID, error) {
	id, err := uuid.Parse(r.PathValue(name))
	if err != nil {
		return uuid.Nil, &APIError{Status: http.StatusNotFound, Code: "not_found", Message: "The requested resource was not found."}
	}
	return id, nil
}

// Invalidf is shorthand for an ErrInvalid with a message.
func Invalidf(format string, args ...any) error {
	return fmt.Errorf("%w: "+format, append([]any{ErrInvalid}, args...)...)
}
