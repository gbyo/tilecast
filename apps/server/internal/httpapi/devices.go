package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/authz"
	"github.com/tilecast/tilecast/apps/server/internal/devices"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
)

const deviceContextKey contextKey = "device"

func (s *server) systemIdentity(w http.ResponseWriter, r *http.Request) {
	identity, err := s.devices.Identity(r.Context())
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": identity})
}

type createPairingRequest struct {
	InstallationID string                 `json:"installationId"`
	Metadata       devices.DeviceMetadata `json:"metadata"`
}

func (s *server) createPairingSession(w http.ResponseWriter, r *http.Request) {
	var body createPairingRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	body.Metadata.ApproximateAddress = s.clientAddress(r)
	result, err := s.devices.CreatePairing(r.Context(), body.InstallationID, body.Metadata)
	if err != nil {
		s.writeDeviceError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"data": result})
}

func (s *server) pollPairingSession(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusNotFound, "pairing_not_found", "Pairing session was not found.")
		return
	}
	secret, ok := parseAuthorization(r.Header.Get("Authorization"), "Pairing")
	if !ok {
		writeError(w, http.StatusUnauthorized, "pairing_secret_required", "The private pairing secret is required.")
		return
	}
	result, err := s.devices.PollPairing(r.Context(), id, secret)
	if err != nil {
		s.writeDeviceError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": result})
}

type enrollmentRequest struct {
	PairingSessionID uuid.UUID `json:"pairingSessionId"`
	EnrollmentToken  string    `json:"enrollmentToken"`
}

func (s *server) enrollPlayer(w http.ResponseWriter, r *http.Request) {
	var body enrollmentRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	result, err := s.devices.Enroll(r.Context(), body.PairingSessionID, body.EnrollmentToken)
	if err != nil {
		s.writeDeviceError(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"data": result})
}

func (s *server) requireDevice(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, browserCookieErr := browserCookieOf(r)
		if r.Header.Get("Authorization") == "" && browserCookieErr == nil {
			principal, ok := s.authenticateBrowserRequest(w, r)
			if !ok {
				return
			}
			next.ServeHTTP(w, r.WithContext(withContext(r.Context(), deviceContextKey, principal)))
			return
		}
		credential, ok := parseAuthorization(r.Header.Get("Authorization"), "Bearer")
		if !ok {
			writeError(w, http.StatusUnauthorized, "device_credential_required", "A device credential is required.")
			return
		}
		principal, err := s.devices.AuthenticateDevice(r.Context(), credential)
		if err != nil {
			s.writeDeviceError(w, r, err)
			return
		}
		next.ServeHTTP(w, r.WithContext(withContext(r.Context(), deviceContextKey, principal)))
	})
}

func (s *server) playerHeartbeat(w http.ResponseWriter, r *http.Request) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", "Request body contains malformed JSON.")
		return
	}
	principal := r.Context().Value(deviceContextKey).(devices.DevicePrincipal)
	s.expireAirplaySessions(r.Context())
	var body devices.Heartbeat
	var dropped []string
	if decodeErr := decodeJSONReader(r, bytes.NewReader(raw), &body); decodeErr != nil {
		// One malformed optional playback identifier must not cost the lifecycle
		// fields in the same heartbeat. The field is dropped, never coerced, and
		// named back to the caller and in the log.
		reduced, salvagedFields, ok := salvageHeartbeatPayload(raw)
		if !ok {
			writeError(w, http.StatusBadRequest, "invalid_request", decodeErr.Error())
			return
		}
		body = devices.Heartbeat{}
		if salvageErr := decodeJSONReader(r, bytes.NewReader(reduced), &body); salvageErr != nil {
			writeError(w, http.StatusBadRequest, "invalid_request", decodeErr.Error())
			return
		}
		dropped = salvagedFields
		s.logger.Warn("player heartbeat optional identifiers dropped",
			"invalid_fields", dropped, "screen_id", principal.ScreenID)
	}
	if err := s.devices.Heartbeat(r.Context(), principal, body, r.RemoteAddr); err != nil {
		s.writeDeviceError(w, r, err)
		return
	}
	// A multicast receiver that reports a degraded RTP path is eligible for the
	// session-level unicast fallback. The fallback is handled after the device
	// service records the heartbeat so the screen state query sees the new
	// failure before rebuilding commands.
	s.fallbackAirplayForScreen(r.Context(), principal.ScreenID)
	s.advanceCanaryDeploymentsForScreen(r.Context(), principal.ScreenID)
	if s.playlists != nil {
		_ = s.playlists.ReportStatus(r.Context(), principal.ScreenID, playlists.PlayerStatus{
			ActiveManifestVersion: body.ActiveManifestVersion, PendingManifestVersion: body.PendingManifestVersion,
			AssignedPlaylistID: body.AssignedPlaylistID, CurrentItemID: body.CurrentItemID, CurrentAssetID: body.CurrentAssetID,
			PlaybackState: body.PlaybackState, DownloadQueueCount: body.DownloadQueueCount, DownloadedBytes: body.DownloadedBytes,
			RequiredBytes: body.RequiredBytes, CacheUsedBytes: body.CacheUsedBytes, CacheLimitBytes: body.CacheLimitBytes,
			LastSyncError: body.LastSynchronizationError, LastPlaybackError: body.LastPlaybackError,
			CurrentScheduleID: body.CurrentScheduleID, CurrentPlaylistID: body.CurrentPlaylistID, SelectionSource: body.SelectionSource, NextTransitionAt: body.NextTransitionAt, DeviceClockOffsetSeconds: body.DeviceClockOffsetSeconds, ScheduleEvaluationError: body.ScheduleEvaluationError, ScheduleManifestVersion: body.ScheduleManifestVersion,
			CurrentWebsiteAssetID: body.CurrentWebsiteAssetID, WebsiteState: body.WebsiteState, WebsiteLoadStartedAt: body.WebsiteLoadStartedAt, WebsiteLoadCompletedAt: body.WebsiteLoadCompletedAt, WebsiteFailureCategory: body.WebsiteFailureCategory, WebsiteBlockedNavigationCount: body.WebsiteBlockedNavigationCount, WebsiteCurrentHost: body.WebsiteCurrentHost, WebsiteFallbackShown: body.WebsiteFallbackShown, WebsiteRendererRecoveryCount: body.WebsiteRendererRecoveryCount,
			CurrentWidgetID: body.CurrentWidgetID, WidgetProvider: body.WidgetProvider, WidgetState: body.WidgetState, WidgetError: body.WidgetError,
			ActiveTakeoverID: body.ActiveTakeoverID, TakeoverState: body.TakeoverState, TakeoverPreparationProgress: body.TakeoverPreparationProgress,
			PlaybackDisabled: body.PlaybackDisabled, LastCommandID: body.LastCommandID, LastCommandState: body.LastCommandState, LastCommandResult: body.LastCommandResult, LastCommandCompletedAt: body.LastCommandCompletedAt,
			ActiveConfigRevision: body.ActiveConfigRevision, ConfigurationError: body.ConfigurationError,
		})
	}
	data := map[string]any{"accepted": true}
	if len(dropped) > 0 {
		data["ignoredFields"] = dropped
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": data})
}

// playerLiveness deliberately updates only the authenticated contact time.
// Background workers use it instead of fabricating a partial playback status
// document; a stale snapshot can therefore never erase foreground state.
func (s *server) playerLiveness(w http.ResponseWriter, r *http.Request) {
	principal := r.Context().Value(deviceContextKey).(devices.DevicePrincipal)
	if err := s.devices.MarkHeartbeatContact(r.Context(), principal.ScreenID, r.RemoteAddr); err != nil {
		s.writeDeviceError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"accepted": true}})
}

type pairingCodeRequest struct {
	Code string `json:"code"`
}

func (s *server) resolvePairing(w http.ResponseWriter, r *http.Request) {
	var body pairingCodeRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	request, err := s.devices.ResolvePairing(r.Context(), body.Code)
	if err != nil {
		s.writeDeviceError(w, r, err)
		return
	}
	// Holding the code anchors new hardware. A session from hardware that is
	// already paired names an existing screen, which must be reachable.
	if !s.decide(w, r, notFoundAnswer{"not_found", "The requested pairing or screen was not found."}, func(z *authz.Authorizer, actor authz.Actor) error {
		return z.PairingSession(r.Context(), actor, auth.CapScreenRead, request.ID, false)
	}) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": request})
}

func (s *server) listPendingPairings(w http.ResponseWriter, r *http.Request) {
	// A restricted pairer sees only sessions from hardware already paired to
	// one of its screens. New hardware is reached through its pairing code.
	access, ok := s.callerAccess(w, r)
	if !ok {
		return
	}
	requests, err := s.devices.ListPendingPairings(r.Context(), access)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"items": requests, "total": len(requests)}})
}

type optionalMapCoordinates struct {
	Value *devices.MapCoordinates
	Set   bool
}

func (value *optionalMapCoordinates) UnmarshalJSON(data []byte) error {
	value.Set = true
	if bytes.Equal(bytes.TrimSpace(data), []byte("null")) {
		value.Value = nil
		return nil
	}
	return json.Unmarshal(data, &value.Value)
}

type approvePairingRequest struct {
	Name                      string     `json:"name"`
	LocationID                *uuid.UUID `json:"locationId"`
	RoomName                  string     `json:"roomName"`
	RoomNumber                string     `json:"roomNumber"`
	Description               string     `json:"description"`
	ReplaceExistingCredential bool       `json:"replaceExistingCredential"`
	ReplaceHardware           bool       `json:"replaceHardware"`
	ReplacementScreenID       *uuid.UUID `json:"replacementScreenId"`
}

// updateScreenRequest carries the screen fields an update may change. The map
// position is update-only: a pairing approval does not accept it.
type updateScreenRequest struct {
	Name                string                 `json:"name"`
	LocationID          *uuid.UUID             `json:"locationId"`
	RoomName            string                 `json:"roomName"`
	RoomNumber          string                 `json:"roomNumber"`
	MapPositionOverride optionalMapCoordinates `json:"mapPositionOverride"`
	Description         string                 `json:"description"`
}

func (s *server) approvePairing(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	var body approvePairingRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	user := principal.User
	actor := authz.ActorFor(principal)
	screen, err := s.devices.ApprovePairingWithOptions(r.Context(), id, user.ID, devices.PairingApproval{
		Name: body.Name, LocationID: body.LocationID, RoomName: body.RoomName, RoomNumber: body.RoomNumber,
		Description: body.Description, ReplaceExistingCredential: body.ReplaceExistingCredential,
		ReplaceHardware: body.ReplaceHardware, ReplacementScreenID: body.ReplacementScreenID,
		Authorize: s.pairingDecision(actor),
	})
	if isAuthzError(err) {
		s.writeAuthzError(w, r, err, notFoundAnswer{"not_found", "The requested pairing or screen was not found."})
		return
	}
	if err != nil {
		s.writeDeviceError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": screen})
}

func (s *server) rejectPairing(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	var body struct {
		Reason string `json:"reason"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	user := principal.User
	if err := s.devices.RejectPairing(r.Context(), id, user.ID, body.Reason); err != nil {
		s.writeDeviceError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) listScreens(w http.ResponseWriter, r *http.Request) {
	// A scoped account sees only its own screens here. The same predicate backs
	// the per-screen authorization, so the list and what it can act on agree.
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	access, err := s.authorizer().Access(r.Context(), authz.ActorFor(principal))
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	screens, err := s.devices.ListScreensForAccess(r.Context(), access)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	if err := s.resolveScreenPlayback(r.Context(), screens); err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"items": screens, "total": len(screens)}})
}

// resolveScreenPlayback replaces the inventory's assignment-only summary with
// the same expected selection used by the screen playback plan. The list is
// already scoped to the caller. It is not proof of actual Player playback.
func (s *server) resolveScreenPlayback(ctx context.Context, screens []devices.Screen) error {
	if s.playbackAgenda == nil || len(screens) == 0 {
		return nil
	}
	ids := make([]uuid.UUID, 0, len(screens))
	for _, screen := range screens {
		ids = append(ids, screen.ID)
	}
	selections, err := s.playbackAgenda.FleetSelections(ctx, ids, time.Now().UTC())
	if err != nil {
		return err
	}
	for i := range screens {
		screen := &screens[i]
		screen.NowPlayingName, screen.NowPlayingType = nil, nil
		selected := selections[screen.ID]
		if selected == nil || selected.Name == "" {
			continue
		}
		kind := selected.ContentType
		if kind == "layout" {
			kind = "presentation"
		}
		screen.NowPlayingName, screen.NowPlayingType = &selected.Name, &kind
	}
	return nil
}

func (s *server) getScreen(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	screen, err := s.devices.GetScreen(r.Context(), id)
	if err != nil {
		s.writeDeviceError(w, r, err)
		return
	}
	screens := []devices.Screen{screen}
	if err := s.resolveScreenPlayback(r.Context(), screens); err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": screens[0]})
}

func (s *server) listScreenPlayerHistory(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	history, err := s.devices.ListPlayerHistory(r.Context(), id)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"items": history, "total": len(history)}})
}

func (s *server) updateScreen(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	var body updateScreenRequest
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	user := principal.User
	// A location is other accounts' scope anchor. Moving a screen to another
	// location needs that location in the caller's own grants, so a
	// restricted operator can neither hand a screen to another building nor
	// strand it without a location.
	current, err := s.devices.GetScreen(r.Context(), id)
	if err != nil {
		s.writeDeviceError(w, r, err)
		return
	}
	if !sameLocation(current.LocationID, body.LocationID) && !s.decide(w, r, notFoundAnswer{"not_found", "The requested location was not found."}, func(z *authz.Authorizer, actor authz.Actor) error {
		return z.AssignLocation(r.Context(), actor, auth.CapScreenManage, body.LocationID)
	}) {
		return
	}
	screen, err := s.devices.UpdateScreen(r.Context(), id, user.ID, body.Name, body.LocationID, body.RoomName, body.RoomNumber, body.MapPositionOverride.Value, body.MapPositionOverride.Set, body.Description)
	if err != nil {
		s.writeDeviceError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": screen})
}

func (s *server) disableScreen(w http.ResponseWriter, r *http.Request) {
	s.setScreenEnabled(w, r, false)
}
func (s *server) enableScreen(w http.ResponseWriter, r *http.Request) { s.setScreenEnabled(w, r, true) }

func (s *server) setScreenEnabled(w http.ResponseWriter, r *http.Request, enabled bool) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	user := principal.User
	if err := s.devices.SetEnabled(r.Context(), id, user.ID, enabled); err != nil {
		s.writeDeviceError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) revokeScreen(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	var body struct {
		Reason string `json:"reason"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	user := principal.User
	// Revocation detaches the screen from its group. A Span group's panels
	// must then be recalculated for the members that remain.
	var group *uuid.UUID
	if screen, err := s.devices.GetScreen(r.Context(), id); err == nil {
		group = screen.SyncGroupID
	}
	if err := s.devices.Revoke(r.Context(), id, user.ID, body.Reason); err != nil {
		s.writeDeviceError(w, r, err)
		return
	}
	if s.span != nil && group != nil {
		if err := s.span.SyncMembershipGeometry(r.Context(), *group, user.ID); err != nil {
			s.writeSpanError(w, r, err)
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

func parseAuthorization(value, scheme string) (string, bool) {
	prefix := scheme + " "
	if !strings.HasPrefix(value, prefix) || strings.TrimSpace(strings.TrimPrefix(value, prefix)) == "" {
		return "", false
	}
	return strings.TrimSpace(strings.TrimPrefix(value, prefix)), true
}

func urlUUID(w http.ResponseWriter, r *http.Request, name string) (uuid.UUID, bool) {
	id, err := uuid.Parse(chi.URLParam(r, name))
	if err != nil {
		writeError(w, http.StatusNotFound, "not_found", "The requested resource was not found.")
		return uuid.Nil, false
	}
	return id, true
}

func (s *server) writeDeviceError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, devices.ErrWrongInstallation):
		writeError(w, http.StatusConflict, "installation_identity_mismatch", "The Tilecast server identity does not match.")
	case errors.Is(err, devices.ErrNotFound), errors.Is(err, devices.ErrInvalidCode):
		writeError(w, http.StatusNotFound, "not_found", "The requested pairing or screen was not found.")
	case errors.Is(err, devices.ErrExpired):
		writeError(w, http.StatusGone, "pairing_expired", "The pairing session has expired.")
	case errors.Is(err, devices.ErrWrongSecret), errors.Is(err, devices.ErrInvalidCredential):
		writeError(w, http.StatusUnauthorized, "device_credential_invalid", "The player credential is invalid.")
	case errors.Is(err, devices.ErrRevokedCredential):
		writeError(w, http.StatusUnauthorized, "device_credential_revoked", "This player credential was revoked.")
	case errors.Is(err, devices.ErrDisabledScreen):
		writeError(w, http.StatusForbidden, "screen_disabled", "This screen is disabled.")
	case errors.Is(err, devices.ErrAlreadyClaimed):
		writeError(w, http.StatusConflict, "enrollment_already_used", "This enrollment result was already used.")
	case errors.Is(err, devices.ErrPairingRecovery):
		writeError(w, http.StatusConflict, "pairing_recovery_required", "This device was previously paired. Confirm credential replacement to repair the pairing.")
	case errors.Is(err, devices.ErrConflict):
		writeError(w, http.StatusConflict, "state_conflict", "The request conflicts with the current device state.")
	case errors.Is(err, devices.ErrForbidden):
		writeError(w, http.StatusForbidden, "pairing_disabled", "Device pairing is not available.")
	case strings.Contains(err.Error(), "must be") || strings.Contains(err.Error(), "invalid") || strings.Contains(err.Error(), "too long"):
		writeError(w, http.StatusUnprocessableEntity, "validation_failed", err.Error())
	default:
		s.internalError(w, r, err)
	}
}

func remoteIP(remoteAddr string) string {
	if index := strings.LastIndex(remoteAddr, ":"); index > 0 {
		return strings.Trim(remoteAddr[:index], "[]")
	}
	return remoteAddr
}

func withContext[T any](ctx context.Context, key contextKey, value T) context.Context {
	return context.WithValue(ctx, key, value)
}

// pairingDecision returns the in-transaction authorization of one approval.
func (s *server) pairingDecision(actor authz.Actor) func(context.Context, pgx.Tx, authz.PairingTarget) error {
	return func(ctx context.Context, tx pgx.Tx, target authz.PairingTarget) error {
		return s.authorizer().Tx(tx).Pairing(ctx, actor, target)
	}
}

func sameLocation(current, next *uuid.UUID) bool {
	if current == nil || next == nil {
		return current == nil && next == nil
	}
	return *current == *next
}
