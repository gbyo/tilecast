package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/authz"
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
// covers each member. A group action reads the group decision and the member
// plan from one snapshot, and keeps the accepted plan under the request key
// (operations_group_actions), so a retry resumes that plan.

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

// opsReader is the read surface of the pool and of a transaction.
type opsReader interface {
	opsQuerier
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// opsGroupCommandPlan decides which members can run command. A member is
// eligible when it is enabled, not archived, has an active credential, and
// its Player and display support the command.
func opsGroupCommandPlan(ctx context.Context, q opsReader, groupID uuid.UUID, command string) (opsGroupPlan, error) {
	plan := opsGroupPlan{Command: command, Targets: []opsGroupTarget{}}
	var exists bool
	if err := q.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM screen_groups WHERE id=$1 AND deleted_at IS NULL)`, groupID).Scan(&exists); err != nil {
		return plan, err
	}
	if !exists {
		return plan, errOpsGroupNotFound
	}
	rows, err := q.Query(ctx, `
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
	DefaultContent *opsAssignedContent `json:"defaultContent,omitempty"`
	// Overrides are the Quick Present sessions that target the group.
	Overrides []opsOverride     `json:"overrides"`
	Screens   []opsScreenRow    `json:"screens"`
	Actions   []opsGroupAction  `json:"actions"`
	Commands  []opsGroupCommand `json:"commands"`
	// Presentations are the Studio presentations a native client may open
	// for the group, such as Show Now.
	Presentations []opsPresentation `json:"presentations"`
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
		Actions: []opsGroupAction{}, Commands: []opsGroupCommand{}, Presentations: []opsPresentation{},
	}
	if detail.Permissions.AssignContent {
		detail.Presentations = append(detail.Presentations, opsPresentation{
			ID: opsPresentationShowNow, Path: opstatus.StudioQuickPresentGroupPath(group.ID), Available: true,
		})
	}
	detail.Summary.ByStatus, detail.Summary.ByPlayback = map[string]int{}, map[string]int{}
	switch {
	case group.LayoutID != nil && group.LayoutName != nil:
		detail.DefaultContent = &opsAssignedContent{"layout", *group.LayoutID, *group.LayoutName}
	case group.PlaylistID != nil && group.PlaylistName != nil:
		detail.DefaultContent = &opsAssignedContent{"playlist", *group.PlaylistID, *group.PlaylistName}
	}

	members := map[uuid.UUID]bool{}
	for _, member := range group.Screens {
		members[member.ID] = true
	}
	screens, err := s.devices.ListAllScreensForAccess(ctx, access)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	current, err := s.opsCurrentScreens(ctx, now, access)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	var incidents []opstatus.AttentionIncident
	if detail.Permissions.ReadActivity {
		if incidents, err = s.opsAttentionIncidents(ctx, access); err != nil {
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
	for _, item := range opstatus.Attention(attentionScreens(memberScreens), incidents) {
		if members[item.ScreenID] {
			reasons[item.ScreenID] = item.Reasons
		}
	}
	names := map[uuid.UUID]string{}
	ids := make([]uuid.UUID, 0, len(memberScreens))
	for _, screen := range memberScreens {
		ids = append(ids, screen.ID)
	}
	previewMetadata, err := s.previewService().ListMetadata(ctx, ids)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	for _, screen := range memberScreens {
		row := opsRowFor(screen, current, reasons, previewMetadata)
		if len(row.Attention) > 0 {
			detail.Summary.Attention++
		}
		detail.Summary.ByStatus[row.Status]++
		detail.Summary.ByPlayback[string(row.Playback.State)]++
		detail.Screens = append(detail.Screens, row)
		names[screen.ID] = screen.Name
	}
	detail.Summary.Total = len(detail.Screens)
	detail.Summary.Online = detail.Summary.ByStatus[string(devices.StatusOnline)]

	if err := s.db.QueryRow(ctx, `SELECT count(DISTINCT x.screen_id) FROM takeovers e
		JOIN LATERAL (`+takeoverScreenStatesSQL("$2")+` AND es.screen_id=ANY($1)) x ON TRUE
		WHERE e.status='active' AND e.expires_at > $2 AND NOT x.suspended AND x.state NOT IN ('restored','cancelled','expired')`, ids, now).Scan(&detail.Summary.TakeoverScreens); err != nil {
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
		endable := false
		if detail.Permissions.AssignContent {
			if endable, err = s.opsCanEnd(ctx, principal, "quick_present", item.ID); err != nil {
				s.internalError(w, r, err)
				return
			}
		}
		detail.Overrides = append(detail.Overrides, opsOverride{
			Kind: "quick_present", ID: item.ID, ContentType: item.ContentType, ContentID: item.ContentID,
			ContentName: item.ContentName, TargetType: item.TargetType, TargetID: item.TargetID, TargetName: item.TargetName,
			StartedAt: item.StartedAt, ExpiresAt: item.ExpiresAt, Shown: true, Endable: endable,
		})
	}

	for _, candidate := range opsGroupCommands {
		plan, err := opsGroupCommandPlan(ctx, s.db, group.ID, candidate.command)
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
	// IdempotencyKey identifies the group action. The Server keeps the plan
	// it accepted under this key, so a repeated request resumes that plan and
	// returns its outcomes. Each member's command uses a key derived from it.
	IdempotencyKey uuid.UUID `json:"idempotencyKey"`
}

type opsGroupCommandResult struct {
	ScreenID  uuid.UUID  `json:"screenId"`
	Name      string     `json:"name"`
	State     string     `json:"state"`
	Reason    string     `json:"reason,omitempty"`
	CommandID *uuid.UUID `json:"commandId,omitempty"`
}

// opsGroupActionWindow is how long the Server keeps an accepted group action
// for replay.
const opsGroupActionWindow = 24 * time.Hour

// opsGroupAction is the stored form of an accepted group action.
type opsGroupActionRecord struct {
	CommandType string
	Payload     []byte
	Fingerprint string
	RequestedBy *uuid.UUID
	Targets     []opsGroupTarget
	Results     []opsGroupCommandResult
}

// opsMemberCommandKey derives one member's idempotency key from the group
// action's key.
func opsMemberCommandKey(action uuid.UUID, screen uuid.UUID) uuid.UUID {
	return uuid.NewSHA1(action, screen[:])
}

// opsGroupCommandPayload is the payload every member receives. An identify
// command carries a duration inside the Server's limit, so a Player never falls
// back to its own default.
func (s *server) opsGroupCommandPayload(command string) ([]byte, error) {
	if command != "identify_screen" {
		return []byte(`{}`), nil
	}
	duration := 30
	if limit := s.operations.MaxIdentifySeconds; limit < duration {
		duration = limit
	}
	return s.validateCommand(command, json.RawMessage(`{"durationSeconds":`+strconv.Itoa(duration)+`}`))
}

func (s *server) opsLoadGroupAction(ctx context.Context, groupID, key uuid.UUID) (*opsGroupActionRecord, error) {
	var record opsGroupActionRecord
	var targets, results []byte
	err := s.db.QueryRow(ctx, `SELECT command_type,payload,fingerprint,requested_by,targets,results FROM operations_group_actions
		WHERE group_id=$1 AND idempotency_key=$2 AND created_at > now() - make_interval(secs => $3)`,
		groupID, key, opsGroupActionWindow.Seconds()).Scan(&record.CommandType, &record.Payload, &record.Fingerprint, &record.RequestedBy, &targets, &results)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(targets, &record.Targets); err != nil {
		return nil, err
	}
	if results != nil {
		if err := json.Unmarshal(results, &record.Results); err != nil {
			return nil, err
		}
	}
	return &record, nil
}

// opsAcceptGroupAction reads the group decision and the member plan from one
// snapshot, then stores the plan under the key. It returns the stored record,
// which is another request's when two requests share a key.
func (s *server) opsAcceptGroupAction(ctx context.Context, principal auth.Principal, groupID uuid.UUID, input opsGroupCommandInput, payload []byte) (*opsGroupActionRecord, error) {
	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	// The guard that covers the members and the plan that names them are one
	// read, so the plan is the set the guard authorized.
	if err := s.authorizer().Tx(tx).Group(ctx, authz.ActorFor(principal), auth.CapScreenManage, groupID); err != nil {
		return nil, err
	}
	plan, err := opsGroupCommandPlan(ctx, tx, groupID, input.Type)
	if err != nil {
		return nil, err
	}
	if input.Fingerprint != plan.Fingerprint {
		return nil, errOpsGroupStale
	}
	targets, err := json.Marshal(plan.Targets)
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM operations_group_actions WHERE created_at < now() - make_interval(secs => $1)`, opsGroupActionWindow.Seconds()); err != nil {
		return nil, err
	}
	tag, err := tx.Exec(ctx, `INSERT INTO operations_group_actions(group_id,idempotency_key,command_type,payload,fingerprint,requested_by,targets)
		VALUES($1,$2,$3,$4::jsonb,$5,$6,$7::jsonb) ON CONFLICT DO NOTHING`,
		groupID, input.IdempotencyKey, input.Type, string(payload), plan.Fingerprint, principal.User.ID, string(targets))
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		// A concurrent request with this key stored its plan first.
		return s.opsLoadGroupAction(ctx, groupID, input.IdempotencyKey)
	}
	return &opsGroupActionRecord{CommandType: input.Type, Payload: payload, Fingerprint: plan.Fingerprint, RequestedBy: &principal.User.ID, Targets: plan.Targets}, nil
}

var errOpsGroupStale = errors.New("display group plan is stale")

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
	record, err := s.opsLoadGroupAction(ctx, id, input.IdempotencyKey)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	if record == nil {
		payload, payloadErr := s.opsGroupCommandPayload(input.Type)
		if payloadErr != nil {
			writeError(w, http.StatusUnprocessableEntity, "group_command_invalid", payloadErr.Error())
			return
		}
		record, err = s.opsAcceptGroupAction(ctx, principal, id, input, payload)
		switch {
		case errors.Is(err, errOpsGroupNotFound), errors.Is(err, authz.ErrNotFound):
			writeError(w, http.StatusNotFound, "display_group_not_found", "Display Group was not found.")
			return
		case errors.Is(err, authz.ErrForbidden):
			s.writeAuthzError(w, r, err, notFoundAnswer{"display_group_not_found", "Display Group was not found."})
			return
		case errors.Is(err, errOpsGroupStale):
			writeError(w, http.StatusConflict, "group_preview_stale", "The group's screens changed. Review the group again.")
			return
		case err != nil:
			s.internalError(w, r, err)
			return
		}
	}
	if record == nil {
		s.internalError(w, r, errors.New("group action disappeared"))
		return
	}
	// The key names one confirmed action: the same group, command, fingerprint,
	// and caller.
	if record.CommandType != input.Type || record.Fingerprint != input.Fingerprint || record.RequestedBy == nil || *record.RequestedBy != principal.User.ID {
		writeError(w, http.StatusConflict, "group_action_conflict", "This idempotency key belongs to a different group action.")
		return
	}
	results := record.Results
	if results == nil {
		if results, err = s.opsRunGroupAction(ctx, principal, id, input.IdempotencyKey, record); err != nil {
			s.internalError(w, r, err)
			return
		}
	}
	queued, failed := 0, 0
	for _, result := range results {
		switch result.State {
		case "queued":
			queued++
		case "failed":
			failed++
		}
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"data": map[string]any{
		"groupId": id, "commandType": input.Type, "idempotencyKey": input.IdempotencyKey,
		"total": len(record.Targets), "queued": queued, "failed": failed, "skipped": len(record.Targets) - queued - failed,
		"results": results,
	}})
}

// opsRunGroupAction queues the stored plan's commands and stores each member's
// outcome. Every member's key is derived from the action's key, so running the
// plan again after an interruption queues nothing twice.
func (s *server) opsRunGroupAction(ctx context.Context, principal auth.Principal, groupID, key uuid.UUID, record *opsGroupActionRecord) ([]opsGroupCommandResult, error) {
	results := make([]opsGroupCommandResult, 0, len(record.Targets))
	for _, target := range record.Targets {
		result := opsGroupCommandResult{ScreenID: target.ScreenID, Name: target.Name, State: "skipped", Reason: target.Reason}
		if target.Eligible {
			commandID, _, queueErr := s.queueCommand(ctx, target.ScreenID, principal.User.ID, record.CommandType, record.Payload,
				opsMemberCommandKey(key, target.ScreenID))
			switch {
			case queueErr == nil:
				result.State, result.Reason, result.CommandID = "queued", "", &commandID
			case errors.Is(queueErr, errCommandLimit):
				result.State, result.Reason = "failed", "command_limit_reached"
			case errors.Is(queueErr, errCommandUnsupported):
				result.State, result.Reason = "failed", "unsupported_by_player"
			case errors.Is(queueErr, errCommandConflict):
				result.State, result.Reason = "failed", "command_idempotency_conflict"
			case errors.Is(queueErr, errScreenNotFound):
				result.State, result.Reason = "failed", "screen_not_found"
			default:
				return nil, queueErr
			}
		}
		results = append(results, result)
	}
	encoded, err := json.Marshal(results)
	if err != nil {
		return nil, err
	}
	if _, err := s.db.Exec(ctx, `UPDATE operations_group_actions SET results=$3::jsonb,completed_at=now() WHERE group_id=$1 AND idempotency_key=$2 AND results IS NULL`,
		groupID, key, string(encoded)); err != nil {
		return nil, err
	}
	return results, nil
}
