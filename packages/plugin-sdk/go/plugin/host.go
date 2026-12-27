package plugin

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// Host is the set of stable core services a plugin may use. The host binds
// every service to the plugin it is given to, so Installation answers for
// this plugin and audit and manifest events carry its identity.
//
// Host is a struct rather than an interface so the core can add services
// without breaking existing plugins, and a plugin test can fill in only the
// services it exercises.
type Host struct {
	DB                   DB
	Logger               *slog.Logger
	Installation         Installation
	Audit                Audit
	Manifests            Manifests
	Targets              Targets
	Takeovers            Takeovers
	ManagedPresentations ManagedPresentations
	BackgroundJobs       BackgroundJobs
	Instance             Instance
	Screens              Screens
	Organization         Organization
	Clock                Clock
	DataSources          DataSources
	Users                Users
	PluginAssets         PluginAssets
	Fonts                Fonts
	// ScreenAccess decides a Studio operator's screen access for plugin
	// routes that store or act on screen targets. It is the host's
	// decision, the same one the dashboard routes use.
	ScreenAccess ScreenAccess
}

// DB is the Tilecast PostgreSQL database. Plugins own their tables and query
// them directly. Core tables are reached through the other services; a
// plugin that needs a core fact the services do not offer should grow the
// SDK rather than reading core tables.
type DB interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Begin(ctx context.Context) (pgx.Tx, error)
}

// Installation is the top-level runtime gate. Configuration routes refuse a
// plugin that is not installed rather than installing it implicitly, and
// background work does nothing while it is not installed.
type Installation interface {
	Installed(ctx context.Context) (bool, error)
	// Require returns ErrNotInstalled when the plugin is not installed.
	Require(ctx context.Context) error
	// LockInTx confirms the installation inside tx and holds a share lock on
	// it until commit, so a concurrent Remove cannot slip between the check
	// and a write that creates plugin-owned resources.
	LockInTx(ctx context.Context, tx pgx.Tx) error
}

// Audit writes the organization's audit log.
type Audit interface {
	RecordInTx(ctx context.Context, tx pgx.Tx, event AuditEvent) error
}

type AuditEvent struct {
	// UserID is the acting user, or uuid.Nil for the system.
	UserID       uuid.UUID
	Action       string
	ResourceType string
	ResourceID   string
	ResourceName string
	Metadata     map[string]any
}

// HostedAuditAlias lets a migrated bundled plugin preserve its historic
// audit vocabulary for host-owned writes. Empty ResourceID keeps the host ID.
// The host retains the actor, changed-key metadata and transaction boundary.
type HostedAuditAlias struct {
	Action       string
	ResourceType string
	ResourceID   string
}

// HostedAuditAliaser is optional and only applies to bundled plugins.
// kind is the instance kind or settings scope.
type HostedAuditAliaser interface {
	HostedAuditAlias(action, kind string) (HostedAuditAlias, bool)
}

// LegacyPlayerWire is optional and only applies to bundled plugins that
// moved off Plugin API v1. When LegacyPlayerWire reports true, every Player
// receives the plugin's player.v1ManifestTypes entries, also a Player that
// hosts Plugin API v2, and no Player state is sent for the plugin. Players
// released before the move have only the v1 renderer of the plugin, so a
// Server upgraded first keeps them drawing. The plugin's current Player
// runtime must accept the v1 entry.
type LegacyPlayerWire interface {
	LegacyPlayerWire() bool
}

// AfterCommit publishes change notifications. Call it only after the
// transaction that produced it has committed.
type AfterCommit func()

// Manifests invalidates Player manifests through the one core revision and
// notification path. There is no parallel plugin revision system.
type Manifests interface {
	// InvalidateResourceInTx bumps every screen whose manifest can contain
	// the plugin resource. For a host-owned instance these are the screens
	// of its target; for a resource in a plugin's own tables, every screen.
	InvalidateResourceInTx(ctx context.Context, tx pgx.Tx, resourceID uuid.UUID, reason string) (AfterCommit, error)
	// InvalidateAllInTx bumps every active screen.
	InvalidateAllInTx(ctx context.Context, tx pgx.Tx, reason string) (AfterCommit, error)
	InvalidateScreensInTx(ctx context.Context, tx pgx.Tx, screenIDs []uuid.UUID, reason string) (AfterCommit, error)
}

// ScreenTargets is the union of explicitly selected screens and all members
// of the selected display groups. IDs are unique within each slice.
type ScreenTargets struct {
	ScreenIDs []uuid.UUID
	GroupIDs  []uuid.UUID
}

// Targets checks screen targeting against the organization's screens, sync
// groups, and locations. See Target for the shape and the pure validation.
// ScreenAccess decides what a Studio operator may target. A plugin route
// that stores screen targets, or changes a stored target, calls it inside
// the same transaction as the write, for the old and the new targets.
// Background work that acts for the installation does not call it.
//
// Groups and locations in a stored target can gain members later, so a
// restricted operator may name them only when they are granted to it
// directly. "All screens" needs access to every screen. An empty target is
// refused for a restricted operator, because it has nothing to anchor the
// decision. A refusal wraps ErrOutOfScope.
type ScreenAccess interface {
	AuthorizeTargetInTx(ctx context.Context, tx pgx.Tx, principal Principal, target Target) error
	AuthorizeScreenTargetsInTx(ctx context.Context, tx pgx.Tx, principal Principal, targets ScreenTargets) error
	// AuthorizeReachInTx judges screen access alone, by the same rule. It is
	// for an action on what already plays on a stored target, such as
	// changing one day of a schedule, which the route's own capability
	// decides. It never replaces AuthorizeTargetInTx for a write that stores
	// or changes a target, which also needs permission to assign screens.
	AuthorizeReachInTx(ctx context.Context, tx pgx.Tx, principal Principal, target Target) error
}

// Fonts is the organization font library as a plugin uses it. A plugin
// that lets a person pick a family stores the family ID in its own tables
// and tells the library which of its instances use it, so the library
// refuses to remove a family that is still in use. The Server resolves the
// ID to verified font files when it projects Player state (PlayerState.Fonts).
//
// Studio reads the library through its own font picker; a plugin never
// reads the font tables.
type Fonts interface {
	// UseInTx replaces the families one owner of this plugin, normally an
	// instance, uses. It locks each family so a concurrent removal waits for
	// the transaction, and reports ErrInvalid when a family does not exist or
	// was removed. The label names the owner when a person tries to remove a
	// family it uses. No families releases the owner.
	UseInTx(ctx context.Context, tx pgx.Tx, ownerID uuid.UUID, label string, fontIDs ...uuid.UUID) error
	// ReleaseInTx releases everything the owner uses. Call it when the
	// instance is deleted.
	ReleaseInTx(ctx context.Context, tx pgx.Tx, ownerID uuid.UUID) error
}

type Targets interface {
	// ValidateInTx reports ErrInvalid when a target does not exist, is an
	// archived screen, or is a deleted group.
	ValidateInTx(ctx context.Context, tx pgx.Tx, target Target) error
	ValidateScreenTargetsInTx(ctx context.Context, tx pgx.Tx, targets ScreenTargets) error
	ResolveScreensInTx(ctx context.Context, tx pgx.Tx, targets ScreenTargets) ([]uuid.UUID, error)
	AppliesToScreen(ctx context.Context, screenID uuid.UUID, targets ScreenTargets) (bool, error)
	// ScreenTargetsInTx converts an instance target to the screen and group
	// union that a Takeover takes. Screens and sync groups stay as they are,
	// so a group keeps its live membership. Locations and all screens become
	// the screens they hold now. An empty result means nothing to target.
	ScreenTargetsInTx(ctx context.Context, tx pgx.Tx, target Target) (ScreenTargets, error)
}

// TakeoverClass orders Takeovers that share a screen. On each screen the
// strongest class is shown; a weaker Takeover waits there until the stronger
// one ends. An activation never cancels another Takeover.
type TakeoverClass string

// The classes, strongest first.
const (
	// TakeoverLifeSafety is for lockdown, shelter, evacuation, and fire
	// instructions. No plugin may request it yet: it needs an
	// Owner-enabled life-safety integration, which does not exist.
	TakeoverLifeSafety TakeoverClass = "life_safety"
	// TakeoverEmergency is for severe weather and other public warnings.
	TakeoverEmergency TakeoverClass = "emergency"
	// TakeoverOperator is a Takeover an operator starts in Studio.
	TakeoverOperator TakeoverClass = "operator"
	// TakeoverAutomation is a routine Takeover a plugin, package, or rule
	// starts. It is the class a plugin request gets when it names none.
	TakeoverAutomation TakeoverClass = "automation"
)

// TakeoverClasses lists every class, strongest first.
var TakeoverClasses = []TakeoverClass{TakeoverLifeSafety, TakeoverEmergency, TakeoverOperator, TakeoverAutomation}

// Rank is the class position, 0 for the strongest. An unknown class answers
// false.
func (c TakeoverClass) Rank() (int, bool) {
	for index, class := range TakeoverClasses {
		if class == c {
			return index, true
		}
	}
	return 0, false
}

// Valid reports whether c is a known class.
func (c TakeoverClass) Valid() bool {
	_, ok := c.Rank()
	return ok
}

// StrongerThan reports whether c outranks other. Unknown classes outrank
// nothing.
func (c TakeoverClass) StrongerThan(other TakeoverClass) bool {
	left, okLeft := c.Rank()
	right, okRight := other.Rank()
	return okLeft && okRight && left < right
}

type TakeoverRequest struct {
	// Class orders this Takeover against others on the same screen. A plugin
	// that leaves it empty gets TakeoverAutomation; a request above the
	// plugin's TakeoverClassCeiling is refused with ErrInvalid.
	Class         TakeoverClass
	Name          string
	Description   string
	PlaylistID    uuid.UUID
	Targets       ScreenTargets
	ActivatedBy   uuid.UUID
	ActivatedAt   time.Time
	ExpiresAt     time.Time
	AuditAction   string
	AuditMetadata map[string]any
}

type TakeoverResult struct {
	ID            uuid.UUID
	AffectedCount int
	ScreenIDs     []uuid.UUID
	// SuspendedScreenIDs are the target screens where a stronger, or a
	// newer equal, Takeover is shown. The new Takeover waits there.
	SuspendedScreenIDs []uuid.UUID
}

// ErrTakeoverInactive is returned by Takeovers.CancelInTx when the takeover
// is already inactive. Reconcilers tolerate it: a poll clearing an alert
// whose takeover an operator already cancelled still has to mark the alert
// cleared, and the desired end state already holds.
var ErrTakeoverInactive = errors.New("takeover is no longer active")

type Takeovers interface {
	ValidatePlaylist(ctx context.Context, playlistID uuid.UUID, targets ScreenTargets, userSelectable bool) error
	MaximumDuration() time.Duration
	ActivateInTx(ctx context.Context, tx pgx.Tx, request TakeoverRequest) (TakeoverResult, AfterCommit, error)
	CancelInTx(ctx context.Context, tx pgx.Tx, takeoverID uuid.UUID, actorID uuid.UUID, reason string) (AfterCommit, error)
	RefreshInTx(ctx context.Context, tx pgx.Tx, takeoverID uuid.UUID, reason string) (AfterCommit, error)
}

type ManagedPresentationRequest struct {
	Name                    string
	Description             string
	DataSourceProvider      string
	DataSourceConfiguration string
	CachedPayload           string
	CacheCategory           string
	CacheExpiresAt          time.Time
	WidgetProvider          string
	WidgetConfiguration     func(dataSourceID uuid.UUID) string
	CreatedBy               uuid.UUID
}

type ManagedPresentation struct {
	DataSourceID uuid.UUID
	WidgetID     uuid.UUID
	PlaylistID   uuid.UUID
}

type ManagedPresentations interface {
	EnsureInTx(ctx context.Context, tx pgx.Tx, existing ManagedPresentation, request ManagedPresentationRequest) (ManagedPresentation, error)
	UpdateDataInTx(ctx context.Context, tx pgx.Tx, dataSourceID uuid.UUID, configuration, cachedPayload, cacheCategory string, cacheExpiresAt time.Time) (bool, error)
	PlaylistName(ctx context.Context, playlistID uuid.UUID) (string, error)
}

type BackgroundJobs interface{ Allowed() bool }

// Instance answers installation questions: the public address Studio and
// players use, and the running release version.
type Instance interface {
	PublicURL() string
	Version() string
}

// ScreenCapabilities are the versions a player reported about itself:
// the presentation schemas and native capabilities it understands, and
// the web runtime it hosts. Facts, never credentials.
type ScreenCapabilities struct {
	PresentationSchemaVersions []int          `json:"presentationSchemaVersions,omitempty"`
	Native                     map[string]int `json:"native,omitempty"`
	WebRuntimeVersion          int            `json:"webRuntimeVersion,omitempty"`
	WebBundleLimitBytes        int64          `json:"webBundleLimitBytes,omitempty"`
}

// ScreenFacts are the non-secret facts about one live screen: identity,
// name, state, platform and family, and reported player capabilities.
// The projection never carries credentials, tokens, or network addresses.
type ScreenFacts struct {
	ID            uuid.UUID          `json:"id"`
	Name          string             `json:"name"`
	Enabled       bool               `json:"enabled"`
	Status        string             `json:"status"`
	LastContactAt *time.Time         `json:"lastContactAt,omitempty"`
	Platform      string             `json:"platform"`
	PlayerFamily  string             `json:"playerFamily,omitempty"`
	PlayerVersion string             `json:"playerVersion,omitempty"`
	Capabilities  ScreenCapabilities `json:"capabilities"`
}

// ScreenListQuery bounds a screen listing. Page starts at 1; the host
// clamps page size.
type ScreenListQuery struct {
	Search   string
	Page     int
	PageSize int
}

// ScreenListResult is one page of screen facts.
type ScreenListResult struct {
	Items    []ScreenFacts `json:"items"`
	Page     int           `json:"page"`
	PageSize int           `json:"pageSize"`
	Total    int           `json:"total"`
}

// Screens answers fleet questions plugins ask for status and advice.
type Screens interface {
	// PairedPlatforms counts screens that are not archived, by platform.
	PairedPlatforms(ctx context.Context) (map[string]int, error)
	// List returns one page of non-secret screen facts.
	List(ctx context.Context, query ScreenListQuery) (ScreenListResult, error)
	// Get returns one screen's non-secret facts, or an error when the
	// screen is unknown or archived.
	Get(ctx context.Context, id uuid.UUID) (ScreenFacts, error)
}

// OrganizationFacts are the installation's single organization.
type OrganizationFacts struct {
	ID   uuid.UUID `json:"id"`
	Name string    `json:"name"`
}

type Organization interface {
	// ID is the installation's single organization.
	ID(ctx context.Context) (uuid.UUID, error)
	// Get reads the organization's identifier and name.
	Get(ctx context.Context) (OrganizationFacts, error)
	// Timezone is the organization's time zone, in which a date without a
	// time begins and ends.
	Timezone(ctx context.Context) (*time.Location, error)
}

// Clock is the server clock. Tests replace it.
type Clock interface {
	Now() time.Time
}
