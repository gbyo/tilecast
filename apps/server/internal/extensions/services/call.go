package services

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/execution"
	"github.com/tilecast/tilecast/apps/server/internal/externalplugins"

	"github.com/tilecast/tilecast/apps/server/internal/devices"
	"github.com/tilecast/tilecast/apps/server/internal/layouts"
	"github.com/tilecast/tilecast/apps/server/internal/managedpresentations"
	"github.com/tilecast/tilecast/apps/server/internal/media"
	"github.com/tilecast/tilecast/apps/server/internal/playercaps"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	"github.com/tilecast/tilecast/apps/server/internal/scheduling"
	"github.com/tilecast/tilecast/apps/server/internal/settings"
	"github.com/tilecast/tilecast/apps/server/internal/takeovers"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

const (
	// MaxOperationBytes bounds an operation token off the wire.
	MaxOperationBytes = 128
	// MaxInputBytes bounds one service call's JSON input.
	MaxInputBytes = 32 * 1024
	// MaxOutputBytes bounds one service call's JSON envelope.
	MaxOutputBytes = 64 * 1024
)

// Domain error codes for the call envelope. Transport denials (unknown
// operation, missing grant, wrong context) never reach the envelope:
// they are stable host errors. Everything here is a typed operation
// outcome the guest can handle.
const (
	ErrCodeInvalidInput = "invalid_input"
	ErrCodeNotFound     = "not_found"
	ErrCodeForbidden    = "forbidden"
	ErrCodeConflict     = "conflict"
	ErrCodeTooLarge     = "too_large"
	ErrCodeUnavailable  = "unavailable"
	// ErrCodeSecretUnavailable answers secrets.read@1 for a secret that is
	// not set or that this installation cannot decrypt.
	ErrCodeSecretUnavailable = "secret_unavailable"
)

// Actor is the authenticated Studio operator behind a studio-context
// call. Background calls carry no actor: they run as the system and
// never impersonate a Studio user.
type Actor struct {
	KioskID uuid.UUID
	UserID  uuid.UUID
	Role    string
	// Capabilities is the actor's live role authority, resolved by the host
	// for the request that started the call.
	Capabilities auth.CapabilitySet
}

// Call is one authorized-or-not service invocation from a guest.
type Call struct {
	ExecutionEpoch uuid.UUID
	PackageDigest  string
	PackageID      string
	// PluginID is set, and PackageID empty, for a bundled Plugin Manifest
	// API 3 plugin. The host binds it; plugin code never supplies it.
	PluginID  string
	Context   string
	Actor     *Actor
	Grants    []packagemanifest.ServiceGrant
	Operation string
	Input     []byte
	// DenyNetwork refuses every operation that reaches the network. The
	// plugin host sets it for an invocation that must stay local, such as
	// a webhook verify hook.
	DenyNetwork bool
	// Moderation names the item a moderation hook is approving, as
	// "<queue>/<item ID>", so moderation.promote@1 can promote its images
	// before the host records the decision.
	Moderation string
}

// Denial is a transport-level refusal: unknown operation, missing
// grant, or wrong context. The Wasm host maps it to a stable negative
// code, never to an envelope.
type Denial struct {
	Kind    string
	Message string
}

func (d *Denial) Error() string { return d.Message }

// Denial kinds for host mapping.
const (
	DenialUnknownOperation = "unknown_operation"
	DenialMissingGrant     = "missing_grant"
	DenialForbiddenContext = "forbidden_context"
	DenialInvalidActor     = "invalid_actor"
)

// CallError is a typed domain failure the guest receives in the
// envelope's error shape.
type CallError struct {
	Code    string
	Message string
}

func (e *CallError) Error() string { return e.Code + ": " + e.Message }

func invalidInput(format string, args ...any) *CallError {
	return &CallError{Code: ErrCodeInvalidInput, Message: fmt.Sprintf(format, args...)}
}

func notFound(message string) *CallError {
	return &CallError{Code: ErrCodeNotFound, Message: message}
}

func forbidden(message string) *CallError {
	return &CallError{Code: ErrCodeForbidden, Message: message}
}

func conflict(message string) *CallError {
	return &CallError{Code: ErrCodeConflict, Message: message}
}

// unavailable answers an internal failure. The guest is third-party code,
// so the cause stays in the server log and never reaches the envelope.
func unavailable(err error) *CallError {
	slog.Warn("package service call failed", "error", err)
	return &CallError{Code: ErrCodeUnavailable, Message: "The service is temporarily unavailable."}
}

// Envelope is the wire shape every executed call answers: ok with data,
// or ok=false with a typed error.
type Envelope struct {
	OK    bool           `json:"ok"`
	Data  any            `json:"data,omitempty"`
	Error *EnvelopeError `json:"error,omitempty"`
}

// EnvelopeError is the typed domain failure inside an envelope.
type EnvelopeError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// MarshalSuccess renders the success envelope.
func MarshalSuccess(data any) ([]byte, error) {
	return json.Marshal(Envelope{OK: true, Data: data})
}

// MarshalFailure renders the domain-failure envelope.
func MarshalFailure(failure *CallError) ([]byte, error) {
	return json.Marshal(Envelope{OK: false, Error: &EnvelopeError{Code: failure.Code, Message: failure.Message}})
}

// Limits carries the installation's operation bounds the dispatcher
// shares with the dashboard handlers.
type Limits struct {
	// MaxTakeoverTargets caps screens plus groups on one takeover.
	MaxTakeoverTargets int
	// MaxPendingCommands caps the pending queue per screen for
	// package-queued player commands, matching the dashboard default.
	MaxPendingCommands int
	// DefaultCommandExpiryMinutes expires package-queued player
	// commands, matching the dashboard default.
	DefaultCommandExpiryMinutes int
}

// Dependencies are the domain services the dispatcher reuses. No
// operation runs its own SQL against domain tables except the
// package-ownership rows the dispatcher itself owns.
type Dependencies struct {
	ExternalPlugins *externalplugins.Service
	DB              *pgxpool.Pool
	Devices         *devices.Service
	Playlists       *playlists.Service
	Layouts         *layouts.Service
	Media           *media.Service
	Scheduling      *scheduling.Service
	Takeovers       *takeovers.Service
	Managed         *managedpresentations.Service
	Settings        *settings.Service
	Shared          plugins.SharedHost
	// Plugins serves bundled plugins' own settings and secrets.
	Plugins *plugins.Service
	Limits  Limits
	Now     func() time.Time
}

// Dispatcher routes authorized service calls to domain services.
type Dispatcher struct {
	deps Dependencies
}

// NewDispatcher builds the call router. A nil Now uses the system clock.
func NewDispatcher(deps Dependencies) *Dispatcher {
	if deps.Now == nil {
		deps.Now = time.Now
	}
	if deps.Limits.MaxTakeoverTargets <= 0 {
		deps.Limits.MaxTakeoverTargets = 250
	}
	if deps.Limits.MaxPendingCommands <= 0 {
		deps.Limits.MaxPendingCommands = 50
	}
	if deps.Limits.DefaultCommandExpiryMinutes <= 0 {
		deps.Limits.DefaultCommandExpiryMinutes = 10
	}
	return &Dispatcher{deps: deps}
}

func (d *Dispatcher) now() time.Time {
	return d.deps.Now().UTC()
}

// Call authorizes one invocation and runs it. A Denial means the
// transport must answer a stable host error; a CallError means the
// transport must answer a failure envelope; data means success.
func (d *Dispatcher) Call(ctx context.Context, call Call) (any, *Denial, *CallError) {
	operation, capability, ok := LookupOperation(call.Operation)
	if !ok {
		return nil, &Denial{Kind: DenialUnknownOperation, Message: "unknown service operation"}, nil
	}
	caller := CallerPackage
	if call.PluginID != "" {
		caller = CallerBundled
		if call.PackageID != "" || call.ExecutionEpoch != uuid.Nil {
			return nil, &Denial{Kind: DenialInvalidActor, Message: "a call names one caller"}, nil
		}
	}
	if !capability.AllowsCaller(caller) {
		return nil, &Denial{Kind: DenialMissingGrant, Message: operation.CapabilityID + " is not available to this caller"}, nil
	}
	if !Granted(call.Grants, operation) {
		return nil, &Denial{Kind: DenialMissingGrant, Message: "the active manifest does not grant " + operation.CapabilityID}, nil
	}
	if !AllowsContext(operation, call.Context) {
		return nil, &Denial{Kind: DenialForbiddenContext, Message: "operation not allowed in this context"}, nil
	}
	switch call.Context {
	case ContextStudio:
		if call.Actor != nil && call.Actor.KioskID != uuid.Nil {
			if caller != CallerBundled || call.Actor.Role != "kiosk" || call.Actor.UserID != uuid.Nil {
				return nil, &Denial{Kind: DenialInvalidActor, Message: "invalid kiosk actor"}, nil
			}
		} else if call.Actor == nil || call.Actor.UserID == uuid.Nil || call.Actor.Role == "" || call.Actor.Role == "kiosk" {
			return nil, &Denial{Kind: DenialInvalidActor, Message: "studio calls require an authenticated actor"}, nil
		}
	case ContextBackground, ContextSystem:
		if call.Actor != nil {
			return nil, &Denial{Kind: DenialInvalidActor, Message: "background and system calls never carry an actor"}, nil
		}
	default:
		return nil, &Denial{Kind: DenialForbiddenContext, Message: "unknown invocation context"}, nil
	}
	if call.DenyNetwork && operation.Network {
		return nil, &Denial{Kind: DenialForbiddenContext, Message: "this invocation may not reach the network"}, nil
	}
	// The operation, the caller, the grant, the context, and the actor are
	// decided; now the operation's own bound applies to the input.
	limits := LimitsOf(operation)
	if len(call.Input) > limits.MaxInputBytes {
		return nil, nil, &CallError{Code: ErrCodeTooLarge, Message: fmt.Sprintf("input exceeds %d bytes", limits.MaxInputBytes)}
	}
	if call.ExecutionEpoch != uuid.Nil {
		// Production Wasm supplies this host-only identity. Direct domain
		// tests do not carry an invocation epoch; guests cannot omit it.
		tx, err := d.deps.DB.Begin(ctx)
		if err != nil {
			return nil, nil, unavailable(err)
		}
		defer tx.Rollback(ctx) //nolint:errcheck
		ctx, err = execution.Lock(ctx, tx, call.PackageID)
		if err != nil {
			return nil, nil, unavailable(err)
		}
		if _, err := execution.Check(ctx, tx, call.PackageID, call.PackageDigest, call.ExecutionEpoch); err != nil {
			if errors.Is(err, execution.ErrChanged) {
				return nil, &Denial{Kind: DenialMissingGrant, Message: "package activation changed"}, nil
			}
			return nil, nil, unavailable(err)
		}
	}
	switch operation.Name {
	case "organization.read@1/get":
		return d.organizationGet(ctx, call)
	case "instance.read@1/get":
		return d.instanceGet(ctx, call)
	case "screens.read@1/list":
		return d.screensList(ctx, call)
	case "screens.read@1/get":
		return d.screensGet(ctx, call)
	case "targets.resolve@1/resolve":
		return d.targetsResolve(ctx, call)
	case "targets.resolve@2/resolve":
		return d.targetsResolveV2(ctx, call)
	case "targets.resolve@2/options":
		return d.targetOptions(ctx, call)
	case "plugin-runtime.state@1/get", "plugin-runtime.state@1/configure", "plugin-runtime.state@1/publish", "plugin-runtime.state@1/clear":
		return d.externalPluginState(ctx, call)
	case "content.read@1/playlists.list":
		return d.playlistsList(ctx, call)
	case "content.read@1/playlists.get":
		return d.playlistsGet(ctx, call)
	case "content.read@1/layouts.list":
		return d.layoutsList(ctx, call)
	case "content.read@1/layouts.get":
		return d.layoutsGet(ctx, call)
	case "content.read@1/datasources.list":
		return d.datasourcesList(ctx, call)
	case "content.read@1/datasources.get":
		return d.datasourcesGet(ctx, call)
	case "content.read@1/schedules.list":
		return d.schedulesList(ctx, call)
	case "content.read@1/schedules.get":
		return d.schedulesGet(ctx, call)
	case "content.read@1/groups.list":
		return d.groupsList(ctx, call)
	case "content.read@1/groups.get":
		return d.groupsGet(ctx, call)
	case "content.read@2/playlists.list":
		return d.contentPlaylistsList(ctx, call)
	case "content.read@2/playlists.get":
		return d.contentPlaylistsGet(ctx, call)
	case "content.read@2/layouts.list":
		return d.contentLayoutsList(ctx, call)
	case "content.read@2/layouts.get":
		return d.contentLayoutsGet(ctx, call)
	case "content.read@2/widgets.list":
		return d.contentWidgetsList(ctx, call)
	case "content.read@2/widgets.get":
		return d.contentWidgetsGet(ctx, call)
	case "content.read@2/media.list":
		return d.contentMediaList(ctx, call)
	case "content.read@2/media.get":
		return d.contentMediaGet(ctx, call)
	case "content.read@2/dataSources.list":
		return d.contentDataSourcesList(ctx, call)
	case "content.read@2/dataSources.get":
		return d.contentDataSourcesGet(ctx, call)
	case "content.read@2/schedules.list":
		return d.contentSchedulesList(ctx, call)
	case "content.read@2/schedules.get":
		return d.contentSchedulesGet(ctx, call)
	case "content.read@2/groups.list":
		return d.contentGroupsList(ctx, call)
	case "content.read@2/groups.get":
		return d.contentGroupsGet(ctx, call)
	case "activity.read@1/proof.list":
		return d.activityProofList(ctx, call)
	case "activity.read@1/proof.summary":
		return d.activityProofSummary(ctx, call)
	case "activity.read@1/compliance.summary":
		return d.activityComplianceSummary(ctx, call)
	case "activity.read@1/screens.current":
		return d.activityScreensCurrent(ctx, call)
	case "managed-presentations.manage@1/ensure":
		return d.managedEnsure(ctx, call)
	case "managed-presentations.manage@1/update-data":
		return d.managedUpdateData(ctx, call)
	case "managed-presentations.manage@1/get":
		return d.managedGet(ctx, call)
	case "takeovers.manage@1/activate":
		return d.takeoverActivate(ctx, call)
	case "takeovers.manage@1/cancel":
		return d.takeoverCancel(ctx, call)
	case "users.read-basic@1/get":
		return d.usersGet(ctx, call)
	case "users.read-basic@1/search":
		return d.usersSearch(ctx, call)
	case "users.read-basic@1/list-by-role":
		return d.usersListByRole(ctx, call)
	case "audit.write@1/write":
		return d.auditWrite(ctx, call)
	case "players.display-control@1/display.power":
		return d.playerCommand(ctx, call, playercaps.DisplayPower)
	case "players.display-control@1/display.input":
		return d.playerCommand(ctx, call, playercaps.DisplayInput)
	case "players.display-control@1/display.volume":
		return d.playerCommand(ctx, call, playercaps.DisplayVolume)
	case "players.display-control@1/display.mute":
		return d.playerCommand(ctx, call, playercaps.DisplayMute)
	case "players.display-control@1/display.brightness":
		return d.playerCommand(ctx, call, playercaps.DisplayBrightness)
	case "settings.read@1/get":
		return d.pluginSettingsGet(ctx, call)
	case "secrets.read@1/get":
		return d.pluginSecretGet(ctx, call)
	case "http.fetch@1/request":
		return d.httpFetch(ctx, call)
	case "storage.kv@1/get":
		return d.kvGet(ctx, call)
	case "storage.kv@1/set":
		return d.kvSet(ctx, call)
	case "storage.kv@1/compareAndSet":
		return d.kvCompareAndSet(ctx, call)
	case "storage.kv@1/delete":
		return d.kvDelete(ctx, call)
	case "timers.schedule@1/schedule":
		return d.timerSchedule(ctx, call)
	case "timers.cancel@1/cancel":
		return d.timerCancel(ctx, call)
	case "events.publish@1/publish":
		return d.eventPublish(ctx, call)
	case "feeds.publish@1/publish":
		return d.feedPublish(ctx, call)
	case "feeds.publish@1/revision":
		return d.feedRevision(ctx, call)
	case "moderation.submit@1/submit":
		return d.moderationSubmit(ctx, call)
	case "moderation.submit@1/withdraw":
		return d.moderationWithdraw(ctx, call)
	case "moderation.promote@1/promote":
		return d.moderationPromote(ctx, call)
	case "links.create@1/create":
		return d.linkCreate(ctx, call)
	case "links.create@1/delete":
		return d.linkDelete(ctx, call)
	case "links.stats@1/get":
		return d.linkStats(ctx, call)
	case "instances.read@1/get":
		return d.instanceRead(ctx, call)
	case "instances.read@1/list":
		return d.instanceList(ctx, call)
	default:
		return nil, &Denial{Kind: DenialUnknownOperation, Message: "operation has no handler"}, nil
	}
}

// decode strictly parses operation input: known fields only, bounded by
// the transport's input cap before this runs. Empty input decodes as an
// empty object, so reads take no arguments.
func decode(input []byte, out any) *CallError {
	if len(bytes.TrimSpace(input)) == 0 {
		input = []byte("{}")
	}
	decoder := json.NewDecoder(bytes.NewReader(input))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(out); err != nil {
		return invalidInput("input is not valid for this operation: %v", err)
	}
	if decoder.More() {
		return invalidInput("input carries trailing data")
	}
	return nil
}
