package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/tilecast/tilecast/apps/server/internal/devices"
	"github.com/tilecast/tilecast/apps/server/internal/opstatus"
	"github.com/tilecast/tilecast/apps/server/internal/scheduling"
)

// Display Group operations for native clients. A group action is one
// request: the Server resolves the members, decides which of them can run
// the command, and queues one command for each. A client never fans a group
// action out into screen requests of its own.
//
// Reaching a Display Group already requires every member to be within the
// caller's screen access (authz.grantedGroupSQL), so the group decision
// covers each member.

// opsGroupCommands are the commands a group action may send, in display
// order. Restart stays a per-screen action. Display power uses the group
// Display Control eligibility rule.
var opsGroupCommands = []struct{ id, command string }{
	{"identify", "identify_screen"},
	{"sync", "sync_now"},
	{"reload", "reload_playback"},
	{"display_on", "display_power_on"},
	{"display_off", "display_power_off"},
}

func opsGroupCommandValid(command string) bool {
	for _, candidate := range opsGroupCommands {
		if candidate.command == command {
			return true
		}
	}
	return false
}

// opsGroupTarget is one member as a group action sees it.
type opsGroupTarget struct {
	ScreenID uuid.UUID `json:"screenId"`
	Name     string    `json:"name"`
	Eligible bool      `json:"eligible"`
	Reason   string    `json:"reason,omitempty"`
}

// opsGroupPlan is the set of members a group action reaches. The
// fingerprint covers every member and its eligibility, so a client that
// confirmed "3 of 4 screens" cannot send to a different set.
type opsGroupPlan struct {
	Command     string
	Targets     []opsGroupTarget
	Eligible    int
	Fingerprint string
}

var errOpsGroupNotFound = errors.New("display group not found")

// opsGroupCommandPlan decides which members can run command. A member is
// eligible when it is enabled, not archived, has an active credential, and
// its Player and display support the command.
func (s *server) opsGroupCommandPlan(ctx context.Context, groupID uuid.UUID, command string) (opsGroupPlan, error) {
	plan := opsGroupPlan{Command: command, Targets: []opsGroupTarget{}}
	var exists bool
	if err := s.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM screen_groups WHERE id=$1 AND deleted_at IS NULL)`, groupID).Scan(&exists); err != nil {
		return plan, err
	}
	if !exists {
		return plan, errOpsGroupNotFound
	}
	rows, err := s.db.Query(ctx, `
		SELECT s.id,s.name,s.platform,s.enabled,(s.archived_at IS NULL),
		       EXISTS(SELECT 1 FROM device_credentials c WHERE c.screen_id=s.id AND c.revoked_at IS NULL),
		       COALESCE(ps.display_control_capabilities,'{}'::jsonb)
		FROM screen_group_memberships m
		JOIN screens s ON s.id=m.screen_id
		LEFT JOIN screen_player_status ps ON ps.screen_id=s.id
		WHERE m.screen_group_id=$1 AND s.deleted_at IS NULL
		ORDER BY lower(s.name),s.id`, groupID)
	if err != nil {
		return plan, err
	}
	defer rows.Close()
	for rows.Next() {
		var target opsGroupTarget
		var platform string
		var enabled, active, credential bool
		var raw []byte
		if err := rows.Scan(&target.ScreenID, &target.Name, &platform, &enabled, &active, &credential, &raw); err != nil {
			return plan, err
		}
		display := map[string]string{}
		_ = json.Unmarshal(raw, &display)
		switch {
		case !active:
			target.Reason = "screen_archived"
		case !enabled:
			target.Reason = "screen_disabled"
		case !credential:
			target.Reason = "no_active_credential"
		case !devices.PlatformSupportsCommand(platform, command):
			target.Reason = "unsupported_by_player"
		case displayControlCommandTypes[command] && !supportsGroupDisplayControl(display, command):
			target.Reason = "unsupported_by_display"
		default:
			target.Eligible = true
			plan.Eligible++
		}
		plan.Targets = append(plan.Targets, target)
	}
	if err := rows.Err(); err != nil {
		return plan, err
	}
	canonical, err := json.Marshal(struct {
		GroupID uuid.UUID        `json:"groupId"`
		Command string           `json:"command"`
		Targets []opsGroupTarget `json:"targets"`
	}{groupID, command, plan.Targets})
	if err != nil {
		return plan, err
	}
	digest := sha256.Sum256(canonical)
	plan.Fingerprint = hex.EncodeToString(digest[:])
	return plan, nil
}

type opsGroupAction struct {
	ID          string `json:"id"`
	CommandType string `json:"commandType"`
	Available   bool   `json:"available"`
	Reason      string `json:"reason,omitempty"`
	// Eligible of Total members would receive the command.
	Eligible    int    `json:"eligible"`
	Total       int    `json:"total"`
	Fingerprint string `json:"fingerprint"`
}

type opsGroupCommand struct {
	ScreenID   uuid.UUID `json:"screenId"`
	ScreenName string    `json:"screenName"`
	opsCommand
}

type opsGroupDetail struct {
	GeneratedAt time.Time      `json:"generatedAt"`
	ID          uuid.UUID      `json:"id"`
	Name        string         `json:"name"`
	Description string         `json:"description"`
	DisplayMode string         `json:"displayMode"`
	StudioPath  string         `json:"studioPath"`
	Permissions opsPermissions `json:"permissions"`
	Summary     struct {
		Total     int            `json:"total"`
		Online    int            `json:"online"`
		Attention int            `json:"attention"`
		ByStatus  map[string]int `json:"byStatus"`
		// ByPlayback counts members by playback health state.
		ByPlayback map[string]int `json:"byPlayback"`
		// TakeoverScreens counts members that show a Takeover now. A group
		// Show Now does not displace it on those screens.
		TakeoverScreens int `json:"takeoverScreens"`
	} `json:"summary"`
	DefaultContent *struct {
		Type string    `json:"type"`
		ID   uuid.UUID `json:"id"`
		Name string    `json:"name"`
	} `json:"defaultContent,omitempty"`
	// Overrides are the Quick Present sessions that target the group.
	Overrides []opsOverride     `json:"overrides"`
	Screens   []opsScreenRow    `json:"screens"`
	Actions   []opsGroupAction  `json:"actions"`
	Commands  []opsGroupCommand `json:"commands"`
}

// opsGroupCommandWindow bounds the member commands a group projection
// returns: enough to follow a group action to its result.
const (
	opsGroupCommandWindow = 15 * time.Minute
	opsGroupCommandLimit  = 200
)

func (s *server) operationsGroup(w http.ResponseWriter, r *http.Request) {
	principal, access, ok := s.opsAccess(w, r)
	if !ok {
		return
	}
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	if s.scheduling == nil {
		writeError(w, http.StatusNotFound, "display_group_not_found", "Display Group was not found.")
		return
	}
	ctx := r.Context()
	now := time.Now().UTC()
	group, err := s.scheduling.GetGroup(ctx, id)
	if errors.Is(err, scheduling.ErrNotFound) {
		writeError(w, http.StatusNotFound, "display_group_not_found", "Display Group was not found.")
		return
	}
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	detail := opsGroupDetail{
		GeneratedAt: now, ID: group.ID, Name: group.Name, Description: group.Description,
		DisplayMode: group.DisplayMode, StudioPath: opstatus.StudioGroupPath(group.ID),
		Permissions: opsPermissionsFor(principal), Overrides: []opsOverride{}, Screens: []opsScreenRow{},
		Actions: []opsGroupAction{}, Commands: []opsGroupCommand{},
	}
	detail.Summary.ByStatus, detail.Summary.ByPlayback = map[string]int{}, map[string]int{}
	switch {
	case group.LayoutID != nil && group.LayoutName != nil:
		detail.DefaultContent = &struct {
			Type string    `json:"type"`
			ID   uuid.UUID `json:"id"`
			Name string    `json:"name"`
		}{"layout", *group.LayoutID, *group.LayoutName}
	case group.PlaylistID != nil && group.PlaylistName != nil:
		detail.DefaultContent = &struct {
			Type string    `json:"type"`
			ID   uuid.UUID `json:"id"`
			Name string    `json:"name"`
		}{"playlist", *group.PlaylistID, *group.PlaylistName}
	}

	members := map[uuid.UUID]bool{}
	for _, member := range group.Screens {
		members[member.ID] = true
	}
	screens, err := s.devices.ListScreensForAccess(ctx, access)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	current, err := s.opsCurrentScreens(ctx, now, access)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	var incidents []incidentRecord
	if detail.Permissions.ReadActivity {
		if incidents, err = s.opsIncidents(ctx, access, nil, true, 200); err != nil {
			s.internalError(w, r, err)
			return
		}
	}
	memberScreens := []devices.Screen{}
	for _, screen := range screens {
		if members[screen.ID] {
			memberScreens = append(memberScreens, screen)
		}
	}
	reasons := map[uuid.UUID][]opstatus.AttentionReason{}
	for _, item := range opstatus.Attention(attentionScreens(memberScreens), attentionIncidents(incidents)) {
		if members[item.ScreenID] {
			reasons[item.ScreenID] = item.Reasons
		}
	}
	names := map[uuid.UUID]string{}
	ids := make([]uuid.UUID, 0, len(memberScreens))
	for _, screen := range memberScreens {
		row := opsScreenRow{
			ID: screen.ID, Name: screen.Name, Location: screen.Location, LocationID: screen.LocationID,
			Status: string(screen.Status), Playback: opsPlayback(current, screen.ID), LastContactAt: screen.LastContactAt,
			NowPlayingName: screen.NowPlayingName, NowPlayingType: screen.NowPlayingType,
			SyncGroupID: screen.SyncGroupID, SyncGroupName: screen.SyncGroupName, Attention: reasons[screen.ID],
		}
		if row.Attention == nil {
			row.Attention = []opstatus.AttentionReason{}
		} else {
			detail.Summary.Attention++
		}
		detail.Summary.ByStatus[row.Status]++
		detail.Summary.ByPlayback[string(row.Playback.State)]++
		detail.Screens = append(detail.Screens, row)
		names[screen.ID] = screen.Name
		ids = append(ids, screen.ID)
	}
	detail.Summary.Total = len(detail.Screens)
	detail.Summary.Online = detail.Summary.ByStatus[string(devices.StatusOnline)]

	if err := s.db.QueryRow(ctx, `SELECT count(DISTINCT x.screen_id) FROM takeovers e
		JOIN LATERAL (`+takeoverScreenStatesSQL("$2")+` AND es.screen_id=ANY($1)) x ON TRUE
		WHERE e.status='active' AND e.expires_at > $2 AND NOT x.suspended`, ids, now).Scan(&detail.Summary.TakeoverScreens); err != nil {
		s.internalError(w, r, err)
		return
	}
	overrides, err := s.opsOverrides(ctx, principal)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	for _, item := range overrides {
		if item.TargetType != "group" || item.TargetID != group.ID {
			continue
		}
		detail.Overrides = append(detail.Overrides, opsOverride{
			Kind: "quick_present", ID: item.ID, ContentType: item.ContentType, ContentID: item.ContentID,
			ContentName: item.ContentName, TargetType: item.TargetType, TargetID: item.TargetID, TargetName: item.TargetName,
			StartedAt: item.StartedAt, ExpiresAt: item.ExpiresAt, Shown: true, Endable: detail.Permissions.AssignContent,
		})
	}

	for _, candidate := range opsGroupCommands {
		plan, err := s.opsGroupCommandPlan(ctx, group.ID, candidate.command)
		if err != nil {
			s.internalError(w, r, err)
			return
		}
		action := opsGroupAction{
			ID: candidate.id, CommandType: candidate.command, Available: true,
			Eligible: plan.Eligible, Total: len(plan.Targets), Fingerprint: plan.Fingerprint,
		}
		switch {
		case !detail.Permissions.SendCommands:
			action.Available, action.Reason = false, "permission_denied"
		case plan.Eligible == 0:
			action.Available, action.Reason = false, "no_eligible_screens"
		}
		detail.Actions = append(detail.Actions, action)
	}

	s.expireCommands(r)
	rows, err := s.db.Query(ctx, `SELECT screen_id,id,type,state,created_at,expires_at,delivered_at,acknowledged_at,completed_at,safe_result_code,idempotency_key
		FROM player_commands WHERE screen_id=ANY($1) AND created_at >= $2 ORDER BY created_at DESC LIMIT $3`,
		ids, now.Add(-opsGroupCommandWindow), opsGroupCommandLimit)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	defer rows.Close()
	for rows.Next() {
		var item opsGroupCommand
		if err := rows.Scan(&item.ScreenID, &item.ID, &item.Type, &item.State, &item.CreatedAt, &item.ExpiresAt, &item.DeliveredAt,
			&item.AcknowledgedAt, &item.CompletedAt, &item.ResultCode, &item.IdempotencyKey); err != nil {
			s.internalError(w, r, err)
			return
		}
		item.ScreenName = names[item.ScreenID]
		detail.Commands = append(detail.Commands, item)
	}
	if err := rows.Err(); err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": detail})
}

type opsGroupCommandInput struct {
	Type string `json:"type"`
	// Fingerprint is the action's fingerprint from the group projection.
	// The command is refused when the members or their eligibility changed.
	Fingerprint string `json:"fingerprint"`
	// IdempotencyKey identifies the group action. Each member's command
	// uses a key derived from it, so a repeated request queues nothing new.
	IdempotencyKey uuid.UUID `json:"idempotencyKey"`
}

type opsGroupCommandResult struct {
	ScreenID  uuid.UUID  `json:"screenId"`
	Name      string     `json:"name"`
	State     string     `json:"state"`
	Reason    string     `json:"reason,omitempty"`
	CommandID *uuid.UUID `json:"commandId,omitempty"`
}

// opsMemberCommandKey derives one member's idempotency key from the group
// action's key.
func opsMemberCommandKey(action uuid.UUID, screen uuid.UUID) uuid.UUID {
	return uuid.NewSHA1(action, screen[:])
}

func (s *server) operationsGroupCommand(w http.ResponseWriter, r *http.Request) {
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	var input opsGroupCommandInput
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	input.Type = strings.TrimSpace(input.Type)
	if !opsGroupCommandValid(input.Type) {
		writeError(w, http.StatusUnprocessableEntity, "group_command_invalid", "Choose a supported group action.")
		return
	}
	if input.IdempotencyKey == uuid.Nil || strings.TrimSpace(input.Fingerprint) == "" {
		writeError(w, http.StatusBadRequest, "invalid_request", "idempotencyKey and fingerprint are required.")
		return
	}
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	ctx := r.Context()
	plan, err := s.opsGroupCommandPlan(ctx, id, input.Type)
	if errors.Is(err, errOpsGroupNotFound) {
		writeError(w, http.StatusNotFound, "display_group_not_found", "Display Group was not found.")
		return
	}
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	if input.Fingerprint != plan.Fingerprint {
		writeError(w, http.StatusConflict, "group_preview_stale", "The group's screens changed. Review the group again.")
		return
	}
	results := make([]opsGroupCommandResult, 0, len(plan.Targets))
	queued, failed := 0, 0
	for _, target := range plan.Targets {
		result := opsGroupCommandResult{ScreenID: target.ScreenID, Name: target.Name, State: "skipped", Reason: target.Reason}
		if target.Eligible {
			commandID, _, queueErr := s.queueCommand(ctx, target.ScreenID, principal.User.ID, input.Type, []byte(`{}`),
				opsMemberCommandKey(input.IdempotencyKey, target.ScreenID))
			switch {
			case queueErr == nil:
				result.State, result.Reason, result.CommandID = "queued", "", &commandID
				queued++
			case errors.Is(queueErr, errCommandLimit):
				result.State, result.Reason = "failed", "command_limit_reached"
			case errors.Is(queueErr, errCommandUnsupported):
				result.State, result.Reason = "failed", "unsupported_by_player"
			case errors.Is(queueErr, errCommandConflict):
				result.State, result.Reason = "failed", "command_idempotency_conflict"
			case errors.Is(queueErr, errScreenNotFound):
				result.State, result.Reason = "failed", "screen_not_found"
			default:
				s.internalError(w, r, queueErr)
				return
			}
			if result.State == "failed" {
				failed++
			}
		}
		results = append(results, result)
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"data": map[string]any{
		"groupId": id, "commandType": input.Type, "idempotencyKey": input.IdempotencyKey,
		"total": len(plan.Targets), "queued": queued, "failed": failed, "skipped": len(plan.Targets) - queued - failed,
		"results": results,
	}})
}
