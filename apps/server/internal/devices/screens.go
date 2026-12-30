package devices

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/coreevents"
	"github.com/tilecast/tilecast/apps/server/internal/manifestchanges"
	"github.com/tilecast/tilecast/apps/server/internal/settings"
	"github.com/tilecast/tilecast/apps/server/internal/takeovers/precedence"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// host(), not ::text: last_known_ip is an inet, and casting an inet to text
// appends the netmask, so the fleet list rendered "192.0.2.10/32" and the Fire
// TV panel built an unusable "adb connect 192.0.2.10/32:5555". host() keeps the
// bare address and still yields NULL when no heartbeat has reported one.
// screenSelect is a var because it embeds the shared Takeover precedence
// fragments.
var screenSelect = `
SELECT s.id,s.name,s.description,COALESCE(l.name,''),s.location_id,s.room_name,s.room_number,
       s.map_latitude,s.map_longitude,
       l.address_line_1,l.address_line_2,l.city,l.state,l.postal_code,l.country,l.latitude,l.longitude,l.created_at,l.updated_at,
       s.platform,s.device_manufacturer,s.device_model,s.android_version,s.player_version,
       s.screen_width,s.screen_height,s.density,s.locale,s.timezone,s.available_storage_bytes,s.uptime_seconds,s.enabled,s.paired_at,
       s.last_connected_at,s.last_disconnected_at,s.last_heartbeat_at,host(s.last_known_ip),s.created_at,s.updated_at,
       EXISTS(SELECT 1 FROM device_credentials c WHERE c.screen_id=s.id AND c.revoked_at IS NULL),
       s.archived_at,s.archived_reason,
       sg.id,sg.name,COALESCE(tp.name,p.name,ly.name),
       CASE WHEN tp.id IS NOT NULL OR p.id IS NOT NULL THEN 'playlist' WHEN ly.id IS NOT NULL THEN 'presentation' END,
       ps.player_version_code,ps.android_sdk,ps.installer_source,ps.install_permission_status,ps.current_update_deployment_id,ps.update_state,ps.update_downloaded_bytes,ps.update_expected_bytes,ps.update_error,
       ps.player_family,ps.player_architecture,
       EXISTS(SELECT 1 FROM browser_player_slots bp WHERE bp.screen_id=s.id AND bp.active_binding_epoch=0)
FROM screens s
LEFT JOIN locations l ON l.id=s.location_id
LEFT JOIN screen_group_memberships gm ON gm.screen_id=s.id
LEFT JOIN screen_groups sg ON sg.id=gm.screen_group_id
LEFT JOIN screen_playlist_assignments sa ON sa.screen_id=s.id
LEFT JOIN screen_group_playlist_assignments ga ON ga.screen_group_id=sg.id
LEFT JOIN LATERAL (
       SELECT e.playlist_id ` + precedence.CandidatesSQL("e", "es", "s.id", "now()") + `
       ORDER BY ` + precedence.OrderSQL("e") + `
       LIMIT 1
) active_takeover ON TRUE
LEFT JOIN playlists tp ON tp.id=active_takeover.playlist_id
LEFT JOIN playlists p ON p.id=COALESCE(ga.playlist_id,sa.playlist_id)
LEFT JOIN layouts ly ON ly.id=COALESCE(ga.layout_id,sa.layout_id)
LEFT JOIN screen_player_status ps ON ps.screen_id=s.id`

const liveScreenSQL = `(EXISTS (SELECT 1 FROM device_credentials c WHERE c.screen_id=s.id AND c.revoked_at IS NULL) OR EXISTS(SELECT 1 FROM browser_player_slots bp WHERE bp.screen_id=s.id AND bp.active_binding_epoch=0))`

func (s *Service) ListScreens(ctx context.Context) ([]Screen, error) {
	rows, err := s.db.Query(ctx, screenSelect+` WHERE s.archived_at IS NULL AND `+liveScreenSQL+` ORDER BY s.name ASC LIMIT 500`)
	if err != nil {
		return nil, fmt.Errorf("list screens: %w", err)
	}
	defer rows.Close()
	result := make([]Screen, 0)
	for rows.Next() {
		screen, err := scanScreen(rows, s.presence, s.now())
		if err != nil {
			return nil, err
		}
		result = append(result, screen)
	}
	return result, rows.Err()
}

func (s *Service) ListArchivedScreens(ctx context.Context) ([]Screen, error) {
	rows, err := s.db.Query(ctx, screenSelect+` WHERE s.archived_at IS NOT NULL ORDER BY s.archived_at DESC,s.name ASC LIMIT 500`)
	if err != nil {
		return nil, fmt.Errorf("list archived screens: %w", err)
	}
	defer rows.Close()
	result := make([]Screen, 0)
	for rows.Next() {
		screen, err := scanScreen(rows, s.presence, s.now())
		if err != nil {
			return nil, err
		}
		result = append(result, screen)
	}
	return result, rows.Err()
}

func (s *Service) GetScreen(ctx context.Context, id uuid.UUID) (Screen, error) {
	row := s.db.QueryRow(ctx, screenSelect+` WHERE s.id=$1`, id)
	screen, err := scanScreen(row, s.presence, s.now())
	if errors.Is(err, pgx.ErrNoRows) {
		return Screen{}, ErrNotFound
	}
	return screen, err
}

type scanner interface {
	Scan(...any) error
}

func scanScreen(row scanner, presence *PresenceHub, now time.Time) (Screen, error) {
	var screen Screen
	var awaitingPlayer bool
	var addressLine1, addressLine2, city, state, postalCode, country *string
	var mapLatitude, mapLongitude, latitude, longitude *float64
	var locationCreatedAt, locationUpdatedAt *time.Time
	if err := row.Scan(&screen.ID, &screen.Name, &screen.Description, &screen.Location, &screen.LocationID, &screen.RoomName, &screen.RoomNumber,
		&mapLatitude, &mapLongitude,
		&addressLine1, &addressLine2, &city, &state, &postalCode, &country, &latitude, &longitude, &locationCreatedAt, &locationUpdatedAt,
		&screen.Platform, &screen.DeviceManufacturer, &screen.DeviceModel, &screen.AndroidVersion, &screen.PlayerVersion, &screen.ScreenWidth, &screen.ScreenHeight, &screen.Density, &screen.Locale, &screen.Timezone, &screen.AvailableStorageBytes, &screen.UptimeSeconds, &screen.Enabled, &screen.PairedAt, &screen.LastConnectedAt, &screen.LastDisconnectedAt, &screen.LastHeartbeatAt, &screen.LastKnownIP, &screen.CreatedAt, &screen.UpdatedAt, &screen.HasActiveCredential,
		&screen.ArchivedAt, &screen.ArchivedReason,
		&screen.SyncGroupID, &screen.SyncGroupName, &screen.NowPlayingName, &screen.NowPlayingType,
		&screen.PlayerVersionCode, &screen.AndroidSDK, &screen.InstallerSource, &screen.InstallPermissionStatus, &screen.CurrentUpdateDeploymentID, &screen.UpdateState, &screen.UpdateDownloadedBytes, &screen.UpdateExpectedBytes, &screen.UpdateError, &screen.PlayerFamily, &screen.PlayerArchitecture, &awaitingPlayer); err != nil {
		return Screen{}, err
	}
	if screen.LocationID != nil {
		screen.LocationDetails = &Location{
			ID: *screen.LocationID, Name: screen.Location,
			AddressLine1: valueOrEmpty(addressLine1), AddressLine2: valueOrEmpty(addressLine2),
			City: valueOrEmpty(city), State: valueOrEmpty(state), PostalCode: valueOrEmpty(postalCode),
			Country: valueOrEmpty(country), Latitude: latitude, Longitude: longitude,
			CreatedAt: *locationCreatedAt, UpdatedAt: *locationUpdatedAt,
		}
	}
	if mapLatitude != nil && mapLongitude != nil {
		screen.MapPositionOverride = &MapCoordinates{Latitude: *mapLatitude, Longitude: *mapLongitude}
		screen.MapPosition = &ScreenMapPosition{
			MapCoordinates: *screen.MapPositionOverride,
			Source:         "screen",
		}
	} else if latitude != nil && longitude != nil {
		screen.MapPosition = &ScreenMapPosition{
			MapCoordinates: MapCoordinates{Latitude: *latitude, Longitude: *longitude},
			Source:         "location",
		}
	}
	screen.LastContactAt = latestContact(screen.LastConnectedAt, screen.LastDisconnectedAt, screen.LastHeartbeatAt)
	screen.Status = computeScreenStatus(now, presence.Connected(screen.ID), screen.Enabled, screen.HasActiveCredential, awaitingPlayer && screen.ArchivedAt == nil, screen.LastContactAt)
	return screen, nil
}

func valueOrEmpty(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func (s *Service) UpdateScreen(ctx context.Context, id, userID uuid.UUID, name string, locationID *uuid.UUID, roomName, roomNumber string, mapPosition *MapCoordinates, updateMapPosition bool, description string) (Screen, error) {
	name, roomName, roomNumber, description = strings.TrimSpace(name), strings.TrimSpace(roomName), strings.TrimSpace(roomNumber), strings.TrimSpace(description)
	if len(name) < 2 || len(name) > 120 || len(roomName) > 120 || len(roomNumber) > 80 || len(description) > 1000 {
		return Screen{}, errors.New("screen details are invalid")
	}
	if mapPosition != nil && (mapPosition.Latitude < -90 || mapPosition.Latitude > 90 || mapPosition.Longitude < -180 || mapPosition.Longitude > 180) {
		return Screen{}, errors.New("map position is invalid")
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Screen{}, err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	var previousLocation *uuid.UUID
	var previousRoomName, previousRoomNumber string
	if err := tx.QueryRow(ctx, `SELECT location_id,room_name,room_number FROM screens WHERE id=$1 AND archived_at IS NULL FOR UPDATE`, id).Scan(&previousLocation, &previousRoomName, &previousRoomNumber); errors.Is(err, pgx.ErrNoRows) {
		return Screen{}, ErrNotFound
	} else if err != nil {
		return Screen{}, err
	}
	if locationID != nil {
		var exists bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM locations WHERE id=$1)`, locationID).Scan(&exists); err != nil {
			return Screen{}, err
		}
		if !exists {
			return Screen{}, errors.New("location is invalid")
		}
	}
	var mapLatitude, mapLongitude *float64
	if mapPosition != nil {
		mapLatitude, mapLongitude = &mapPosition.Latitude, &mapPosition.Longitude
	}
	result, err := tx.Exec(ctx, `UPDATE screens SET name=$2,location_id=$3,room_name=$4,room_number=$5,map_latitude=CASE WHEN $6 THEN $7 ELSE map_latitude END,map_longitude=CASE WHEN $6 THEN $8 ELSE map_longitude END,description=$9,updated_at=now() WHERE id=$1 AND archived_at IS NULL`, id, name, locationID, roomName, roomNumber, updateMapPosition, mapLatitude, mapLongitude, description)
	if err != nil {
		return Screen{}, fmt.Errorf("update screen: %w", err)
	}
	if result.RowsAffected() != 1 {
		return Screen{}, ErrNotFound
	}
	if err := insertAudit(ctx, tx, userID, "screen.updated", id); err != nil {
		return Screen{}, err
	}
	var changes []manifestchanges.Change
	locationChanged := (previousLocation == nil) != (locationID == nil) || (previousLocation != nil && locationID != nil && *previousLocation != *locationID)
	if locationChanged {
		// A location schedule also reaches the screen's Display Group peers.
		peers, err := manifestchanges.LocationSchedulePeers(ctx, tx, id, previousLocation, locationID)
		if err != nil {
			return Screen{}, err
		}
		changes, err = manifestchanges.BumpScreens(ctx, tx, append([]uuid.UUID{id}, peers...), "screen.location_changed")
		if err != nil {
			return Screen{}, err
		}
	}
	// Player configuration carries the derived screen location, so a new
	// location or room needs a newer configuration revision.
	var configRevision int64
	if locationChanged || previousRoomName != roomName || previousRoomNumber != roomNumber {
		if err := tx.QueryRow(ctx, `UPDATE screen_config_state SET config_revision=config_revision+1,changed_at=now(),change_reason='screen.location_changed' WHERE screen_id=$1 RETURNING config_revision`, id).Scan(&configRevision); err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return Screen{}, fmt.Errorf("advance screen configuration: %w", err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return Screen{}, err
	}
	for _, change := range changes {
		s.ManifestChanged(change.ScreenID, change.Version)
	}
	if configRevision > 0 {
		s.ConfigChanged(id, configRevision)
	}
	return s.GetScreen(ctx, id)
}

func (s *Service) SetEnabled(ctx context.Context, id, userID uuid.UUID, enabled bool) error {
	action := "screen.disabled"
	if enabled {
		action = "screen.enabled"
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	result, err := tx.Exec(ctx, `UPDATE screens SET enabled=$2,updated_at=now() WHERE id=$1 AND archived_at IS NULL`, id, enabled)
	if err != nil {
		return fmt.Errorf("change screen state: %w", err)
	}
	if result.RowsAffected() != 1 {
		return ErrNotFound
	}
	if err := insertAudit(ctx, tx, userID, action, id); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	if !enabled {
		s.presence.Disconnect(id)
	}
	return nil
}

func (s *Service) Revoke(ctx context.Context, id, userID uuid.UUID, reason string) error {
	reason = strings.TrimSpace(reason)
	if reason == "" {
		reason = "Revoked by administrator"
	}
	if len(reason) > 500 {
		return errors.New("revocation reason is too long")
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	if err := settings.LockPolicyWrites(ctx, tx); err != nil {
		return err
	}
	// Serialize revocation with browser recovery before touching credentials.
	var lockedID uuid.UUID
	var archivedLocation *uuid.UUID
	if err := tx.QueryRow(ctx, `SELECT id,location_id FROM screens WHERE id=$1 FOR UPDATE`, id).Scan(&lockedID, &archivedLocation); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	result, err := tx.Exec(ctx, `UPDATE device_credentials SET revoked_at=now(),revocation_reason=$2 WHERE screen_id=$1 AND revoked_at IS NULL`, id, reason)
	if err != nil {
		return fmt.Errorf("revoke device credential: %w", err)
	}
	if result.RowsAffected() == 0 {
		var awaitingBrowser bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM browser_player_slots p JOIN screens s ON s.id=p.screen_id WHERE p.screen_id=$1 AND p.active_binding_epoch=0 AND s.archived_at IS NULL AND s.deleted_at IS NULL)`, id).Scan(&awaitingBrowser); err != nil {
			return err
		}
		if !awaitingBrowser {
			return ErrConflict
		}
	}
	if _, err := tx.Exec(ctx, `UPDATE browser_player_slots SET recovery_enabled=FALSE,updated_at=now() WHERE screen_id=$1`, id); err != nil {
		return fmt.Errorf("disable browser recovery: %w", err)
	}
	if _, err := tx.Exec(ctx, `UPDATE browser_player_recovery_credentials SET revoked_at=now() WHERE slot_id IN (SELECT id FROM browser_player_slots WHERE screen_id=$1) AND revoked_at IS NULL`, id); err != nil {
		return fmt.Errorf("revoke browser recovery: %w", err)
	}
	if _, err := tx.Exec(ctx, `UPDATE browser_player_bindings SET revoked_at=now() WHERE slot_id IN (SELECT id FROM browser_player_slots WHERE screen_id=$1) AND revoked_at IS NULL`, id); err != nil {
		return fmt.Errorf("revoke browser bindings: %w", err)
	}
	result, err = tx.Exec(ctx, `UPDATE screens SET archived_at=now(),archived_reason=$2,enabled=FALSE,location_id=NULL,map_latitude=NULL,map_longitude=NULL,updated_at=now() WHERE id=$1`, id, reason)
	if err != nil {
		return fmt.Errorf("archive screen: %w", err)
	}
	if result.RowsAffected() != 1 {
		return ErrNotFound
	}
	// Leaving the location and the group can end a location schedule for the
	// screen's Display Group peers.
	locationPeers, err := manifestchanges.LocationSchedulePeers(ctx, tx, id, archivedLocation)
	if err != nil {
		return fmt.Errorf("find location schedule peers: %w", err)
	}
	if _, err := tx.Exec(ctx, `DELETE FROM screen_group_memberships WHERE screen_id=$1`, id); err != nil {
		return fmt.Errorf("detach archived screen from sync groups: %w", err)
	}
	if _, err := tx.Exec(ctx, `DELETE FROM screen_playlist_assignments WHERE screen_id=$1`, id); err != nil {
		return fmt.Errorf("remove archived screen content assignment: %w", err)
	}
	// Nothing can recover an incident of an archived screen, so close its
	// active incidents with the screen.
	if err := s.resolveArchivedScreenIncidents(ctx, tx, userID, id); err != nil {
		return fmt.Errorf("resolve archived screen incidents: %w", err)
	}
	// Stop resolves its target first, and an archived screen no longer
	// resolves, so a Quick Present left running here could never be stopped.
	if _, err := tx.Exec(ctx, `UPDATE presentation_overrides SET stopped_at=now(),stop_reason='Screen pairing revoked' WHERE target_type='screen' AND target_id=$1 AND stopped_at IS NULL`, id); err != nil {
		return fmt.Errorf("stop archived screen Quick Present: %w", err)
	}
	rows, err := tx.Query(ctx, `DELETE FROM schedule_targets WHERE target_type='screen' AND screen_id=$1 RETURNING schedule_id`, id)
	if err != nil {
		return fmt.Errorf("remove archived screen schedule targets: %w", err)
	}
	retargeted, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return fmt.Errorf("remove archived screen schedule targets: %w", err)
	}
	if err := coreevents.EmitSchedules(ctx, tx, s.events, coreevents.ScheduleUpdated, true, s.now(), retargeted...); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM takeover_targets WHERE target_type='screen' AND screen_id=$1`, id); err != nil {
		return fmt.Errorf("remove archived screen takeover targets: %w", err)
	}
	if _, err := tx.Exec(ctx, `DELETE FROM alert_rule_targets WHERE target_type='screen' AND screen_id=$1`, id); err != nil {
		return fmt.Errorf("remove archived screen NWS alert targets: %w", err)
	}
	if _, err := tx.Exec(ctx, `DELETE FROM update_deployment_targets WHERE target_type='screen' AND screen_id=$1`, id); err != nil {
		return fmt.Errorf("remove archived screen update targets: %w", err)
	}
	if _, err := tx.Exec(ctx, `DELETE FROM screen_player_policies WHERE screen_id=$1`, id); err != nil {
		return fmt.Errorf("remove archived screen policy: %w", err)
	}
	if _, err := tx.Exec(ctx, `UPDATE player_commands SET state='cancelled',completed_at=COALESCE(completed_at,now()),safe_result_code=COALESCE(safe_result_code,'screen_archived'),safe_result_message=COALESCE(safe_result_message,'The screen pairing was revoked.'),updated_at=now() WHERE screen_id=$1 AND state IN ('pending','delivered','acknowledged','running')`, id); err != nil {
		return fmt.Errorf("cancel archived screen commands: %w", err)
	}
	if _, err := tx.Exec(ctx, `UPDATE takeover_screen_states SET state='cancelled',last_updated_at=now() WHERE screen_id=$1 AND state IN ('pending','notified','preparing','ready','active','offline')`, id); err != nil {
		return fmt.Errorf("cancel archived screen takeover state: %w", err)
	}
	if _, err := tx.Exec(ctx, `UPDATE screen_update_states SET state='cancelled',completed_at=COALESCE(completed_at,now()),updated_at=now() WHERE screen_id=$1 AND state NOT IN ('succeeded','failed','cancelled','incompatible','already_current')`, id); err != nil {
		return fmt.Errorf("cancel archived screen update state: %w", err)
	}
	if _, err := tx.Exec(ctx, `UPDATE screen_player_status SET assigned_playlist_id=NULL,current_schedule_id=NULL,current_playlist_id=NULL,selection_source=NULL,next_transition_at=NULL,active_takeover_id=NULL,takeover_state=NULL,takeover_preparation_progress=NULL,current_update_deployment_id=NULL,update_state=NULL,update_downloaded_bytes=NULL,update_expected_bytes=NULL,update_error=NULL WHERE screen_id=$1`, id); err != nil {
		return fmt.Errorf("clear archived screen live status: %w", err)
	}
	if err := insertAudit(ctx, tx, userID, "screen.credential.revoked", id); err != nil {
		return err
	}
	peerChanges, err := manifestchanges.BumpScreens(ctx, tx, locationPeers, "screen.location_changed")
	if err != nil {
		return fmt.Errorf("advance location schedule peers: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	for _, change := range peerChanges {
		s.ManifestChanged(change.ScreenID, change.Version)
	}
	s.presence.Disconnect(id)
	return nil
}

// resolveArchivedScreenIncidents closes the active incidents of a screen that
// is being archived. It is an operator action, so the incidents are resolved,
// not recovered.
func (s *Service) resolveArchivedScreenIncidents(ctx context.Context, tx pgx.Tx, userID, screenID uuid.UUID) error {
	rows, err := tx.Query(ctx, `UPDATE incidents SET status='resolved',resolved_at=now(),
		recovery_mode=COALESCE(recovery_mode,'manual'),
		resolution_reason=COALESCE(NULLIF(resolution_reason,''),'The screen pairing was revoked.'),
		updated_at=now()
		WHERE primary_screen_id=$1 AND status IN('open','acknowledged')
		RETURNING id`, screenID)
	if err != nil {
		return err
	}
	resolved, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return err
	}
	for _, incidentID := range resolved {
		if _, err := tx.Exec(ctx, `INSERT INTO incident_events(id,incident_id,role,occurred_at,actor_id,summary)
			VALUES($1,$2,'action',now(),$3,'Resolved: the screen pairing was revoked')`, uuid.New(), incidentID, userID); err != nil {
			return err
		}
	}
	return coreevents.EmitIncidents(ctx, tx, s.events, plugin.CoreIncidentRecovered, coreevents.IncidentResolved, s.now(), resolved...)
}
