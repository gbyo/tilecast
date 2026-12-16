package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/tilecast/tilecast/apps/server/internal/activityreport"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/authz"
	"github.com/tilecast/tilecast/apps/server/internal/devices"
	"github.com/tilecast/tilecast/apps/server/internal/keyset"
	"github.com/tilecast/tilecast/apps/server/internal/opstatus"
	"github.com/tilecast/tilecast/apps/server/internal/playbackplan"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
	"github.com/tilecast/tilecast/apps/server/internal/presentations"
)

// Operational status projections for native clients: the Apple Watch app,
// its complications and widgets, and Live Activities. They restate facts that
// other endpoints own in a compact shape whose objects are open and whose
// vocabularies are plain strings, so an installed client keeps working when
// a newer Server adds a field or a value. They never change anything; every
// action goes through the endpoint that owns it.

const (
	opsAttentionLimit  = 20
	opsIncidentLimit   = 10
	opsActivityWindow  = 24 * time.Hour
	opsActivityLimit   = 40
	opsRecentCommands  = 5
	opsContentLimit    = 50
	opsCurrentPageSize = 500
)

type opsPermissions struct {
	SendCommands    bool `json:"sendCommands"`
	AssignContent   bool `json:"assignContent"`
	ReadActivity    bool `json:"readActivity"`
	ManageIncidents bool `json:"manageIncidents"`
}

func opsPermissionsFor(principal auth.Principal) opsPermissions {
	write := principal.GrantsScope("write")
	return opsPermissions{
		SendCommands:    write && principal.Can(auth.CapScreenManage),
		AssignContent:   write && principal.Can(auth.CapScreenAssign),
		ReadActivity:    principal.Can(auth.CapActivityRead),
		ManageIncidents: write && principal.Can(auth.CapActivityManage),
	}
}

type opsIncident struct {
	ID                uuid.UUID  `json:"id"`
	IncidentType      string     `json:"incidentType"`
	Severity          string     `json:"severity"`
	Status            string     `json:"status"`
	Title             string     `json:"title"`
	Description       string     `json:"description"`
	ProbableCause     string     `json:"probableCause,omitempty"`
	PrimaryScreenID   *uuid.UUID `json:"primaryScreenId,omitempty"`
	PrimaryScreenName string     `json:"primaryScreenName,omitempty"`
	AffectedScreens   int64      `json:"affectedScreens"`
	OpenedAt          time.Time  `json:"openedAt"`
	LastSeenAt        time.Time  `json:"lastSeenAt"`
	RecoveredAt       *time.Time `json:"recoveredAt,omitempty"`
	AcknowledgedAt    *time.Time `json:"acknowledgedAt,omitempty"`
	AcknowledgedBy    string     `json:"acknowledgedBy,omitempty"`
	// StudioPath is the Studio page for incidents. Studio has no page for
	// one incident.
	StudioPath string `json:"studioPath"`
}

func opsIncidentFrom(record incidentRecord) opsIncident {
	return opsIncident{
		ID: record.ID, IncidentType: record.IncidentType, Severity: record.Severity, Status: record.Status,
		Title: record.Title, Description: record.Description, ProbableCause: record.ProbableCause,
		PrimaryScreenID: record.PrimaryScreenID, PrimaryScreenName: record.PrimaryScreenName,
		AffectedScreens: record.AffectedScreens, OpenedAt: record.OpenedAt, LastSeenAt: record.LastSeenAt,
		RecoveredAt: record.RecoveredAt, AcknowledgedAt: record.AcknowledgedAt, AcknowledgedBy: record.AcknowledgedBy,
		StudioPath: opstatus.StudioIncidentsPath,
	}
}

type opsAttentionItem struct {
	ScreenID   uuid.UUID                  `json:"screenId"`
	ScreenName string                     `json:"screenName"`
	Location   string                     `json:"location"`
	Status     string                     `json:"status"`
	Reasons    []opstatus.AttentionReason `json:"reasons"`
}

type opsDeployment struct {
	ID           uuid.UUID  `json:"id"`
	Name         string     `json:"name"`
	Status       string     `json:"status"`
	VersionName  string     `json:"versionName"`
	VersionCode  int64      `json:"versionCode"`
	Platform     string     `json:"platform"`
	PlayerFamily string     `json:"playerFamily"`
	CreatedAt    time.Time  `json:"createdAt"`
	CompletedAt  *time.Time `json:"completedAt,omitempty"`
	PauseReason  *string    `json:"pauseReason,omitempty"`
	LastFailure  *string    `json:"lastFailure,omitempty"`
	// UpdatedAt is the newest screen state change, so a client can tell
	// progress that stopped moving from progress it has not seen yet.
	UpdatedAt *time.Time `json:"updatedAt,omitempty"`
	Terminal  bool       `json:"terminal"`
	// StudioPath is the Studio page for Player updates. It is empty when
	// the caller cannot manage the system, because that page needs it.
	StudioPath string `json:"studioPath,omitempty"`
	opstatus.DeploymentCounts
	// Screens lists each target's update state. Only the single-deployment
	// projection fills it.
	Screens []opsDeploymentScreen `json:"screens,omitempty"`
}

type opsDeploymentScreen struct {
	ScreenID  uuid.UUID `json:"screenId"`
	Name      string    `json:"name"`
	State     string    `json:"state"`
	UpdatedAt time.Time `json:"updatedAt"`
	// SafeError is the Player's sanitized failure code.
	SafeError *string `json:"safeError,omitempty"`
}

// opsDeploymentScreenLimit bounds the targets the deployment projection
// lists, problems first.
const opsDeploymentScreenLimit = 100

func opsDeploymentStudioPaths(principal auth.Principal, items []opsDeployment) {
	if !principal.Can(auth.CapSystemManage) {
		return
	}
	for index := range items {
		items[index].StudioPath = opstatus.StudioUpdatesPath
	}
}

type opsFleet struct {
	GeneratedAt      time.Time `json:"generatedAt"`
	InstallationID   string    `json:"installationId"`
	InstallationName string    `json:"installationName"`
	StudioPath       string    `json:"studioPath"`
	// UpdatesStudioPath is the Studio page for Server and Player updates,
	// for callers who can manage the system.
	UpdatesStudioPath string         `json:"updatesStudioPath,omitempty"`
	Permissions       opsPermissions `json:"permissions"`
	Screens           struct {
		Total    int            `json:"total"`
		Online   int            `json:"online"`
		ByStatus map[string]int `json:"byStatus"`
	} `json:"screens"`
	Playback  activityFleetHealth `json:"playback"`
	Attention struct {
		Total int                `json:"total"`
		Items []opsAttentionItem `json:"items"`
	} `json:"attention"`
	// Incidents is absent when the caller cannot read Activity.
	Incidents *struct {
		Active     int            `json:"active"`
		BySeverity map[string]int `json:"bySeverity"`
		Items      []opsIncident  `json:"items"`
	} `json:"incidents,omitempty"`
	Operations struct {
		TemporaryContent int             `json:"temporaryContent"`
		Takeovers        int             `json:"takeovers"`
		Deployments      []opsDeployment `json:"deployments"`
	} `json:"operations"`
}

// opsCurrentScreens classifies every measured screen within access, keyed by
// screen. A screen missing from the map is outside the measured population.
func (s *server) opsCurrentScreens(ctx context.Context, now time.Time, access authz.ScreenAccess) (map[uuid.UUID]activityreport.CurrentScreen, error) {
	reports := activityreport.New(s.db)
	current := map[uuid.UUID]activityreport.CurrentScreen{}
	var after *keyset.After
	for {
		page, err := reports.CurrentScreens(ctx, now, &access, after, opsCurrentPageSize)
		if err != nil {
			return nil, err
		}
		for _, item := range page {
			current[item.ScreenID] = item
		}
		if len(page) < opsCurrentPageSize {
			return current, nil
		}
		last := page[len(page)-1]
		after = &keyset.After{At: last.CreatedAt, ID: last.ScreenID}
	}
}

func opsPlayback(current map[uuid.UUID]activityreport.CurrentScreen, id uuid.UUID) opstatus.PlaybackHealth {
	item, ok := current[id]
	if !ok {
		return opstatus.PlaybackHealth{State: opstatus.PlaybackNotMeasured}
	}
	return opstatus.ClassifiedPlayback(item.State, item.Reason)
}

// opsIncidents reads incidents within access. With active, only open and
// acknowledged incidents; otherwise those seen inside the activity window.
func (s *server) opsIncidents(ctx context.Context, access authz.ScreenAccess, screen *uuid.UUID, active bool, limit int) ([]incidentRecord, error) {
	if err := s.syncOfflineIncidents(ctx); err != nil {
		return nil, err
	}
	clauses := []string{access.IncidentSQL("i", "$1")}
	args := []any{access.UserID}
	if active {
		args = append(args, incidentActiveStatuses)
		clauses = append(clauses, "i.status = ANY($"+strconv.Itoa(len(args))+")")
	} else {
		args = append(args, time.Now().UTC().Add(-opsActivityWindow))
		clauses = append(clauses, "i.last_seen_at >= $"+strconv.Itoa(len(args)))
	}
	if screen != nil {
		args = append(args, *screen)
		clauses = append(clauses, "i.primary_screen_id = $"+strconv.Itoa(len(args)))
	}
	args = append(args, limit)
	rows, err := s.db.Query(ctx, incidentSelectSQL(access, "$1")+` WHERE `+strings.Join(clauses, " AND ")+`
		ORDER BY CASE WHEN i.status IN('open','acknowledged') THEN 0 ELSE 1 END,
		         CASE i.severity WHEN 'critical' THEN 0 WHEN 'error' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END,
		         i.last_seen_at DESC, i.id
		LIMIT $`+strconv.Itoa(len(args)), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []incidentRecord{}
	for rows.Next() {
		item, err := scanIncident(rows.Scan)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

// opsDeployments reads Player update deployments within access, counted the
// way Studio's deployment status counts them. With id, only that deployment;
// otherwise those still running and those that ended inside the activity
// window.
func (s *server) opsDeployments(ctx context.Context, access authz.ScreenAccess, id *uuid.UUID) ([]opsDeployment, error) {
	s.reconcileUpdateDeployments(ctx)
	states := `LEFT JOIN screen_update_states st ON st.deployment_id=d.id`
	args := []any{}
	if !access.All {
		args = append(args, access.UserID)
		states = `JOIN screen_update_states st ON st.deployment_id=d.id JOIN screens sc ON sc.id=st.screen_id AND ` +
			access.ScreenSQL("sc", "$1")
	}
	where := ``
	if id != nil {
		args = append(args, *id)
		where = `WHERE d.id=$` + strconv.Itoa(len(args))
	} else {
		args = append(args, time.Now().UTC().Add(-opsActivityWindow))
		where = `WHERE d.status NOT IN ('completed','cancelled') OR d.completed_at >= $` + strconv.Itoa(len(args))
	}
	rows, err := s.db.Query(ctx, `SELECT d.id,d.name,d.status,d.created_at,d.completed_at,d.pause_reason,r.version_name,r.version_code,r.platform,r.player_family,
		COALESCE(st.state,''),count(st.screen_id),max(st.updated_at),max(st.safe_error) FILTER(WHERE st.state='failed')
		FROM update_deployments d JOIN player_releases r ON r.id=d.release_id `+states+` `+where+`
		GROUP BY d.id,r.id,st.state ORDER BY d.created_at DESC,d.id LIMIT 400`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	byID := map[uuid.UUID]*opsDeployment{}
	order := []uuid.UUID{}
	for rows.Next() {
		var item opsDeployment
		var state string
		var screens int64
		var updated *time.Time
		var failure *string
		if err := rows.Scan(&item.ID, &item.Name, &item.Status, &item.CreatedAt, &item.CompletedAt, &item.PauseReason,
			&item.VersionName, &item.VersionCode, &item.Platform, &item.PlayerFamily, &state, &screens, &updated, &failure); err != nil {
			return nil, err
		}
		existing, ok := byID[item.ID]
		if !ok {
			item.Terminal = opstatus.DeploymentTerminal(item.Status)
			existing = &item
			byID[item.ID] = existing
			order = append(order, item.ID)
		}
		if state != "" {
			existing.Add(state, screens)
		}
		if updated != nil && (existing.UpdatedAt == nil || updated.After(*existing.UpdatedAt)) {
			existing.UpdatedAt = updated
		}
		if failure != nil {
			existing.LastFailure = failure
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	items := make([]opsDeployment, 0, len(order))
	for _, key := range order {
		items = append(items, *byID[key])
	}
	return items, nil
}

// opsOverrides lists the active Quick Present sessions the caller can see.
func (s *server) opsOverrides(ctx context.Context, principal auth.Principal) ([]presentations.Override, error) {
	if s.presentations == nil {
		return nil, nil
	}
	items, err := s.presentations.List(ctx)
	if err != nil {
		return nil, err
	}
	ids := make([]uuid.UUID, 0, len(items))
	for _, item := range items {
		ids = append(ids, item.ID)
	}
	reached, err := s.authorizer().Reachable(ctx, authz.ActorFor(principal), auth.CapScreenRead, authz.KindPresentationOverride, ids)
	if err != nil {
		return nil, err
	}
	visible := []presentations.Override{}
	for _, item := range items {
		if reached[item.ID] {
			visible = append(visible, item)
		}
	}
	return visible, nil
}

func (s *server) opsActiveTakeoverCount(ctx context.Context, access authz.ScreenAccess) (int, error) {
	var count int
	err := s.db.QueryRow(ctx, `SELECT count(DISTINCT e.id) FROM takeovers e
		JOIN takeover_screen_states es ON es.takeover_id=e.id JOIN screens s ON s.id=es.screen_id
		WHERE e.status='active' AND e.expires_at > now() AND `+access.ScreenSQL("s", "$1"), access.UserID).Scan(&count)
	return count, err
}

func attentionScreens(screens []devices.Screen) []opstatus.AttentionScreen {
	items := make([]opstatus.AttentionScreen, 0, len(screens))
	for _, screen := range screens {
		item := opstatus.AttentionScreen{ID: screen.ID, Name: screen.Name, Status: string(screen.Status)}
		if screen.UpdateError != nil {
			item.UpdateError = *screen.UpdateError
		}
		items = append(items, item)
	}
	return items
}

func attentionIncidents(records []incidentRecord) []opstatus.AttentionIncident {
	items := make([]opstatus.AttentionIncident, 0, len(records))
	for _, record := range records {
		items = append(items, opstatus.AttentionIncident{
			PrimaryScreenID: record.PrimaryScreenID, IncidentType: record.IncidentType,
			Severity: record.Severity, Status: record.Status,
		})
	}
	return items
}

// opsAccess resolves the caller and their screen access in one step.
func (s *server) opsAccess(w http.ResponseWriter, r *http.Request) (auth.Principal, authz.ScreenAccess, bool) {
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return auth.Principal{}, authz.ScreenAccess{}, false
	}
	access, ok := s.callerAccess(w, r)
	return principal, access, ok
}

func (s *server) operationsFleet(w http.ResponseWriter, r *http.Request) {
	principal, access, ok := s.opsAccess(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	now := time.Now().UTC()
	var fleet opsFleet
	fleet.GeneratedAt = now
	fleet.StudioPath = opstatus.StudioFleetPath
	if principal.Can(auth.CapSystemManage) {
		fleet.UpdatesStudioPath = opstatus.StudioUpdatesPath
	}
	fleet.Permissions = opsPermissionsFor(principal)
	identity, err := s.devices.Identity(ctx)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	fleet.InstallationID, fleet.InstallationName = identity.InstallationID, identity.OrganizationName
	screens, err := s.devices.ListScreensForAccess(ctx, access)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	fleet.Screens.Total = len(screens)
	fleet.Screens.ByStatus = map[string]int{}
	byID := map[uuid.UUID]devices.Screen{}
	for _, screen := range screens {
		fleet.Screens.ByStatus[string(screen.Status)]++
		byID[screen.ID] = screen
	}
	fleet.Screens.Online = fleet.Screens.ByStatus[string(devices.StatusOnline)]
	health, err := s.fleetHealth(ctx, now, access)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	fleet.Playback = health

	var incidents []incidentRecord
	if fleet.Permissions.ReadActivity {
		incidents, err = s.opsIncidents(ctx, access, nil, true, 200)
		if err != nil {
			s.internalError(w, r, err)
			return
		}
		summary := &struct {
			Active     int            `json:"active"`
			BySeverity map[string]int `json:"bySeverity"`
			Items      []opsIncident  `json:"items"`
		}{BySeverity: map[string]int{}, Items: []opsIncident{}}
		// Count every active incident, not only the rows read for attention.
		rows, err := s.db.Query(ctx, `SELECT i.severity,count(*) FROM incidents i WHERE `+access.IncidentSQL("i", "$1")+` AND i.status = ANY($2) GROUP BY i.severity`, access.UserID, incidentActiveStatuses)
		if err != nil {
			s.internalError(w, r, err)
			return
		}
		for rows.Next() {
			var severity string
			var count int
			if err := rows.Scan(&severity, &count); err != nil {
				rows.Close()
				s.internalError(w, r, err)
				return
			}
			summary.BySeverity[severity], summary.Active = count, summary.Active+count
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			s.internalError(w, r, err)
			return
		}
		for index, record := range incidents {
			if index == opsIncidentLimit {
				break
			}
			summary.Items = append(summary.Items, opsIncidentFrom(record))
		}
		fleet.Incidents = summary
	}
	attention := opstatus.Attention(attentionScreens(screens), attentionIncidents(incidents))
	fleet.Attention.Total = len(attention)
	fleet.Attention.Items = []opsAttentionItem{}
	for index, item := range attention {
		if index == opsAttentionLimit {
			break
		}
		screen := byID[item.ScreenID]
		fleet.Attention.Items = append(fleet.Attention.Items, opsAttentionItem{
			ScreenID: item.ScreenID, ScreenName: item.Name, Location: screen.Location,
			Status: string(screen.Status), Reasons: item.Reasons,
		})
	}

	overrides, err := s.opsOverrides(ctx, principal)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	fleet.Operations.TemporaryContent = len(overrides)
	if fleet.Operations.Takeovers, err = s.opsActiveTakeoverCount(ctx, access); err != nil {
		s.internalError(w, r, err)
		return
	}
	if fleet.Operations.Deployments, err = s.opsDeployments(ctx, access, nil); err != nil {
		s.internalError(w, r, err)
		return
	}
	opsDeploymentStudioPaths(principal, fleet.Operations.Deployments)
	writeJSON(w, http.StatusOK, map[string]any{"data": fleet})
}

type opsScreenRow struct {
	ID             uuid.UUID                  `json:"id"`
	Name           string                     `json:"name"`
	Location       string                     `json:"location"`
	LocationID     *uuid.UUID                 `json:"locationId,omitempty"`
	Status         string                     `json:"status"`
	Playback       opstatus.PlaybackHealth    `json:"playback"`
	LastContactAt  *time.Time                 `json:"lastContactAt,omitempty"`
	NowPlayingName *string                    `json:"nowPlayingName,omitempty"`
	NowPlayingType *string                    `json:"nowPlayingType,omitempty"`
	SyncGroupID    *uuid.UUID                 `json:"syncGroupId,omitempty"`
	SyncGroupName  *string                    `json:"syncGroupName,omitempty"`
	Attention      []opstatus.AttentionReason `json:"attention"`
}

type opsGroupRow struct {
	ID          uuid.UUID   `json:"id"`
	Name        string      `json:"name"`
	DisplayMode string      `json:"displayMode"`
	ScreenIDs   []uuid.UUID `json:"screenIds"`
}

func (s *server) operationsScreens(w http.ResponseWriter, r *http.Request) {
	principal, access, ok := s.opsAccess(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	now := time.Now().UTC()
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
	if principal.Can(auth.CapActivityRead) {
		if incidents, err = s.opsIncidents(ctx, access, nil, true, 200); err != nil {
			s.internalError(w, r, err)
			return
		}
	}
	reasons := map[uuid.UUID][]opstatus.AttentionReason{}
	for _, item := range opstatus.Attention(attentionScreens(screens), attentionIncidents(incidents)) {
		reasons[item.ScreenID] = item.Reasons
	}
	rows := make([]opsScreenRow, 0, len(screens))
	visible := map[uuid.UUID]bool{}
	for _, screen := range screens {
		visible[screen.ID] = true
		row := opsScreenRow{
			ID: screen.ID, Name: screen.Name, Location: screen.Location, LocationID: screen.LocationID,
			Status: string(screen.Status), Playback: opsPlayback(current, screen.ID), LastContactAt: screen.LastContactAt,
			NowPlayingName: screen.NowPlayingName, NowPlayingType: screen.NowPlayingType,
			SyncGroupID: screen.SyncGroupID, SyncGroupName: screen.SyncGroupName, Attention: reasons[screen.ID],
		}
		if row.Attention == nil {
			row.Attention = []opstatus.AttentionReason{}
		}
		rows = append(rows, row)
	}
	groups, err := s.opsGroups(ctx, principal, visible)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"generatedAt": now, "items": rows, "groups": groups}})
}

// opsGroups lists the Display Groups the caller can reach, each with the
// members the caller can see.
func (s *server) opsGroups(ctx context.Context, principal auth.Principal, visible map[uuid.UUID]bool) ([]opsGroupRow, error) {
	rows := []opsGroupRow{}
	if s.scheduling == nil {
		return rows, nil
	}
	actor := authz.ActorFor(principal)
	for page := 1; ; page++ {
		batch, err := s.scheduling.ListGroups(ctx, "", page, 100)
		if err != nil {
			return nil, err
		}
		ids := make([]uuid.UUID, 0, len(batch.Items))
		for _, group := range batch.Items {
			ids = append(ids, group.ID)
		}
		reached, err := s.authorizer().Reachable(ctx, actor, auth.CapScreenRead, authz.KindGroup, ids)
		if err != nil {
			return nil, err
		}
		for _, group := range batch.Items {
			if !reached[group.ID] {
				continue
			}
			row := opsGroupRow{ID: group.ID, Name: group.Name, DisplayMode: group.DisplayMode, ScreenIDs: []uuid.UUID{}}
			for _, member := range group.Screens {
				if visible[member.ID] {
					row.ScreenIDs = append(row.ScreenIDs, member.ID)
				}
			}
			rows = append(rows, row)
		}
		if batch.PageSize == 0 || page*batch.PageSize >= batch.Total {
			return rows, nil
		}
	}
}

type opsSession struct {
	Type      string    `json:"type"`
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	StartedAt time.Time `json:"startedAt"`
}

type opsOverride struct {
	Kind        string     `json:"kind"`
	ID          uuid.UUID  `json:"id"`
	Class       string     `json:"class,omitempty"`
	ContentType string     `json:"contentType"`
	ContentID   uuid.UUID  `json:"contentId"`
	ContentName string     `json:"contentName"`
	TargetType  string     `json:"targetType"`
	TargetID    uuid.UUID  `json:"targetId"`
	TargetName  string     `json:"targetName"`
	StartedAt   time.Time  `json:"startedAt"`
	ExpiresAt   *time.Time `json:"expiresAt,omitempty"`
	// Shown is false for a Takeover that a stronger one suspends here.
	Shown bool `json:"shown"`
	// Endable says whether an ordinary operator action may end it. An
	// emergency or life-safety Takeover is never endable here.
	Endable bool `json:"endable"`
}

type opsCommand struct {
	ID             uuid.UUID  `json:"id"`
	Type           string     `json:"type"`
	State          string     `json:"state"`
	CreatedAt      time.Time  `json:"createdAt"`
	ExpiresAt      time.Time  `json:"expiresAt"`
	DeliveredAt    *time.Time `json:"deliveredAt,omitempty"`
	AcknowledgedAt *time.Time `json:"acknowledgedAt,omitempty"`
	CompletedAt    *time.Time `json:"completedAt,omitempty"`
	ResultCode     *string    `json:"resultCode,omitempty"`
	// IdempotencyKey lets the client that sent the command find it here.
	IdempotencyKey uuid.UUID `json:"idempotencyKey"`
}

type opsAction struct {
	ID          string `json:"id"`
	CommandType string `json:"commandType"`
	Available   bool   `json:"available"`
	Reason      string `json:"reason,omitempty"`
}

type opsScreenDetail struct {
	GeneratedAt     time.Time               `json:"generatedAt"`
	ID              uuid.UUID               `json:"id"`
	Name            string                  `json:"name"`
	Location        string                  `json:"location"`
	RoomName        string                  `json:"roomName"`
	StudioPath      string                  `json:"studioPath"`
	Status          string                  `json:"status"`
	Enabled         bool                    `json:"enabled"`
	LastContactAt   *time.Time              `json:"lastContactAt,omitempty"`
	LastHeartbeatAt *time.Time              `json:"lastHeartbeatAt,omitempty"`
	Platform        string                  `json:"platform"`
	PlayerFamily    *string                 `json:"playerFamily,omitempty"`
	PlayerVersion   string                  `json:"playerVersion"`
	SyncGroupID     *uuid.UUID              `json:"syncGroupId,omitempty"`
	SyncGroupName   *string                 `json:"syncGroupName,omitempty"`
	Permissions     opsPermissions          `json:"permissions"`
	Playback        opstatus.PlaybackHealth `json:"playback"`
	Actual          struct {
		Presentation        *opsSession `json:"presentation,omitempty"`
		Content             *opsSession `json:"content,omitempty"`
		LastHealthyPlayback *time.Time  `json:"lastHealthyPlayback,omitempty"`
	} `json:"actual"`
	Expected struct {
		Source           string     `json:"source"`
		ContentType      string     `json:"contentType,omitempty"`
		ContentID        *uuid.UUID `json:"contentId,omitempty"`
		ContentName      string     `json:"contentName,omitempty"`
		ScheduleName     string     `json:"scheduleName,omitempty"`
		NextEvaluationAt *time.Time `json:"nextEvaluationAt,omitempty"`
		Synchronization  string     `json:"synchronization,omitempty"`
	} `json:"expected"`
	Upcoming []struct {
		Start       time.Time `json:"start"`
		Source      string    `json:"source"`
		ContentType string    `json:"contentType"`
		ContentName string    `json:"contentName"`
	} `json:"upcoming"`
	DefaultContent *struct {
		Type string    `json:"type"`
		ID   uuid.UUID `json:"id"`
		Name string    `json:"name"`
	} `json:"defaultContent,omitempty"`
	Overrides []opsOverride `json:"overrides"`
	Preview   *struct {
		Status         string     `json:"status"`
		ImageAvailable bool       `json:"imageAvailable"`
		CapturedAt     *time.Time `json:"capturedAt,omitempty"`
		Width          int        `json:"width,omitempty"`
		Height         int        `json:"height,omitempty"`
		FailureStatus  string     `json:"failureStatus,omitempty"`
		// Protected is true when the Player withheld the image because
		// the content on screen is sensitive.
		Protected bool `json:"protected"`
		// CaptureAvailable says whether a capture request can reach the
		// Player now. CaptureReason names why not.
		CaptureAvailable bool   `json:"captureAvailable"`
		CaptureReason    string `json:"captureReason,omitempty"`
	} `json:"preview,omitempty"`
	Incidents []opsIncident `json:"incidents"`
	Actions   []opsAction   `json:"actions"`
	Commands  []opsCommand  `json:"commands"`
}

// The operational quick actions a native client may offer, in display order.
var opsActionCommands = []struct{ id, command string }{
	{"identify", "identify_screen"},
	{"sync", "sync_now"},
	{"reload", "reload_playback"},
	{"restart", "restart_player_process"},
	{"display_on", "display_power_on"},
	{"display_off", "display_power_off"},
}

func (s *server) operationsScreen(w http.ResponseWriter, r *http.Request) {
	principal, access, ok := s.opsAccess(w, r)
	if !ok {
		return
	}
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	ctx := r.Context()
	now := time.Now().UTC()
	screen, err := s.devices.GetScreen(ctx, id)
	if err != nil {
		s.writeDeviceError(w, r, err)
		return
	}
	detail := opsScreenDetail{
		GeneratedAt: now, ID: screen.ID, Name: screen.Name, Location: screen.Location, RoomName: screen.RoomName,
		StudioPath: opstatus.StudioScreenPath(screen.ID),
		Status:     string(screen.Status), Enabled: screen.Enabled, LastContactAt: screen.LastContactAt,
		LastHeartbeatAt: screen.LastHeartbeatAt, Platform: screen.Platform, PlayerFamily: screen.PlayerFamily,
		PlayerVersion: screen.PlayerVersion, SyncGroupID: screen.SyncGroupID, SyncGroupName: screen.SyncGroupName,
		Permissions: opsPermissionsFor(principal), Overrides: []opsOverride{}, Incidents: []opsIncident{},
		Actions: []opsAction{}, Commands: []opsCommand{},
	}
	detail.Upcoming = []struct {
		Start       time.Time `json:"start"`
		Source      string    `json:"source"`
		ContentType string    `json:"contentType"`
		ContentName string    `json:"contentName"`
	}{}

	current, measured, err := activityreport.New(s.db).CurrentScreenByID(ctx, now, &access, id)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	detail.Playback = opstatus.PlaybackHealth{State: opstatus.PlaybackNotMeasured}
	if measured {
		detail.Playback = opstatus.ClassifiedPlayback(current.State, current.Reason)
		if session := current.Presentation; session != nil {
			detail.Actual.Presentation = &opsSession{Type: session.Type, ID: session.ID, Name: session.Name, StartedAt: session.StartedAt}
		}
		if session := current.Content; session != nil {
			detail.Actual.Content = &opsSession{Type: session.Type, ID: session.ID, Name: session.Name, StartedAt: session.StartedAt}
		}
		detail.Actual.LastHealthyPlayback = current.LastHealthyPlayback
	}

	if s.playbackPlan != nil {
		// A screen with no manifest state yet has no plan: it expects nothing.
		inspection, err := s.playbackPlan.Inspect(ctx, id, nil)
		if err != nil && !errors.Is(err, playbackplan.ErrAmbiguousExpectation) && !errors.Is(err, playbackplan.ErrNotFound) {
			s.internalError(w, r, err)
			return
		}
		detail.Expected.Source = "none"
		if plan := inspection.Current; plan != nil {
			if selected := plan.Selected; selected != nil {
				contentID := selected.ContentID
				detail.Expected.Source, detail.Expected.ContentType, detail.Expected.ContentID = selected.Source, selected.ContentType, &contentID
				detail.Expected.ContentName, detail.Expected.ScheduleName = selected.Name, selected.ScheduleName
			}
			detail.Expected.NextEvaluationAt = plan.NextEvaluationAt
			if plan.Synchronization != nil {
				detail.Expected.Synchronization = plan.Synchronization.Status
			}
			for _, segment := range plan.Upcoming {
				if segment.Selected == nil || !segment.Start.After(now) {
					continue
				}
				detail.Upcoming = append(detail.Upcoming, struct {
					Start       time.Time `json:"start"`
					Source      string    `json:"source"`
					ContentType string    `json:"contentType"`
					ContentName string    `json:"contentName"`
				}{segment.Start, segment.Selected.Source, segment.Selected.ContentType, segment.Selected.Name})
				if len(detail.Upcoming) == 3 {
					break
				}
			}
		}
	}

	if s.playlists != nil {
		assignment, err := s.playlists.Assignment(ctx, id)
		if err != nil && !errors.Is(err, playlists.ErrNotFound) {
			s.writePlaylistError(w, r, err)
			return
		}
		switch {
		case assignment.LayoutID != nil && assignment.LayoutName != nil:
			detail.DefaultContent = &struct {
				Type string    `json:"type"`
				ID   uuid.UUID `json:"id"`
				Name string    `json:"name"`
			}{"layout", *assignment.LayoutID, *assignment.LayoutName}
		case assignment.PlaylistID != nil && assignment.PlaylistName != nil:
			detail.DefaultContent = &struct {
				Type string    `json:"type"`
				ID   uuid.UUID `json:"id"`
				Name string    `json:"name"`
			}{"playlist", *assignment.PlaylistID, *assignment.PlaylistName}
		}
	}

	if err := s.opsScreenOverrides(ctx, principal, screen, &detail); err != nil {
		s.internalError(w, r, err)
		return
	}
	if err := s.opsScreenPreview(ctx, screen, &detail); err != nil {
		s.internalError(w, r, err)
		return
	}
	if detail.Permissions.ReadActivity {
		incidents, err := s.opsIncidents(ctx, access, &id, true, opsIncidentLimit)
		if err != nil {
			s.internalError(w, r, err)
			return
		}
		for _, record := range incidents {
			detail.Incidents = append(detail.Incidents, opsIncidentFrom(record))
		}
	}
	if detail.Actions, err = s.opsScreenActions(ctx, screen, detail.Permissions); err != nil {
		s.internalError(w, r, err)
		return
	}
	if detail.Commands, err = s.opsScreenCommands(r, id); err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": detail})
}

func (s *server) opsScreenOverrides(ctx context.Context, principal auth.Principal, screen devices.Screen, detail *opsScreenDetail) error {
	overrides, err := s.opsOverrides(ctx, principal)
	if err != nil {
		return err
	}
	canAssign := detail.Permissions.AssignContent
	for _, item := range overrides {
		applies := (item.TargetType == "screen" && item.TargetID == screen.ID) ||
			(item.TargetType == "group" && screen.SyncGroupID != nil && item.TargetID == *screen.SyncGroupID)
		if !applies {
			continue
		}
		detail.Overrides = append(detail.Overrides, opsOverride{
			Kind: "quick_present", ID: item.ID, ContentType: item.ContentType, ContentID: item.ContentID,
			ContentName: item.ContentName, TargetType: item.TargetType, TargetID: item.TargetID, TargetName: item.TargetName,
			StartedAt: item.StartedAt, ExpiresAt: item.ExpiresAt, Shown: true, Endable: canAssign,
		})
	}
	rows, err := s.db.Query(ctx, `SELECT e.id,e.class,e.playlist_id,p.name,e.activated_at,e.expires_at,x.suspended
		FROM takeovers e JOIN playlists p ON p.id=e.playlist_id
		JOIN LATERAL (`+takeoverScreenStatesSQL("$2")+` AND es.screen_id=$1) x ON TRUE
		WHERE e.status='active' AND e.expires_at > $2
		ORDER BY x.suspended, e.activated_at DESC`, screen.ID, time.Now().UTC())
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var item opsOverride
		var expires time.Time
		var suspended bool
		if err := rows.Scan(&item.ID, &item.Class, &item.ContentID, &item.ContentName, &item.StartedAt, &expires, &suspended); err != nil {
			return err
		}
		item.Kind, item.ContentType, item.TargetType, item.TargetID, item.TargetName = "takeover", "playlist", "screen", screen.ID, screen.Name
		item.ExpiresAt, item.Shown = &expires, !suspended
		// Ordinary operator Takeovers only: ending an emergency or life-safety
		// Takeover needs a reason and belongs in Studio.
		item.Endable = canAssign && item.Class == "operator"
		detail.Overrides = append(detail.Overrides, item)
	}
	return rows.Err()
}

func (s *server) opsScreenPreview(ctx context.Context, screen devices.Screen, detail *opsScreenDetail) error {
	metadata, err := s.previewService().GetMetadata(ctx, screen.ID)
	if err != nil {
		return err
	}
	detail.Preview = &struct {
		Status           string     `json:"status"`
		ImageAvailable   bool       `json:"imageAvailable"`
		CapturedAt       *time.Time `json:"capturedAt,omitempty"`
		Width            int        `json:"width,omitempty"`
		Height           int        `json:"height,omitempty"`
		FailureStatus    string     `json:"failureStatus,omitempty"`
		Protected        bool       `json:"protected"`
		CaptureAvailable bool       `json:"captureAvailable"`
		CaptureReason    string     `json:"captureReason,omitempty"`
	}{
		Status: metadata.Status, ImageAvailable: metadata.ImageAvailable, CapturedAt: metadata.CapturedAt,
		Width: metadata.Width, Height: metadata.Height, FailureStatus: metadata.CaptureFailureStatus,
		Protected: strings.HasPrefix(metadata.CaptureFailureStatus, "sensitive_"),
	}
	detail.Preview.CaptureReason = opsCaptureReason(screen, metadata.CaptureFailureStatus)
	detail.Preview.CaptureAvailable = detail.Preview.CaptureReason == ""
	return nil
}

// opsCaptureReason says why a capture request cannot reach the Player now,
// or "" when it can. Only lasting conditions block a request. A Player that
// reported capture turned off still gets requests, so a capture resumes when
// someone turns it on.
func opsCaptureReason(screen devices.Screen, failureStatus string) string {
	switch {
	case !screen.HasActiveCredential:
		return "no_active_credential"
	case !screen.Enabled:
		return "screen_disabled"
	case strings.HasPrefix(failureStatus, "sensitive_"):
		// The preview service does not request a capture of protected
		// content until the Player reports something else.
		return "protected_content"
	case failureStatus == "capture_unsupported" || failureStatus == "renderer_capture_unavailable":
		return "unsupported_by_player"
	case screen.Status != devices.StatusOnline && screen.Status != devices.StatusRecent:
		return "not_connected"
	}
	return ""
}

// opsScreenActions reports which quick actions this caller may send to this
// screen. Availability uses the same rule the command endpoint enforces, so
// an action shown as available is one the Server would queue.
func (s *server) opsScreenActions(ctx context.Context, screen devices.Screen, permissions opsPermissions) ([]opsAction, error) {
	var display map[string]string
	actions := make([]opsAction, 0, len(opsActionCommands))
	for _, candidate := range opsActionCommands {
		action := opsAction{ID: candidate.id, CommandType: candidate.command, Available: true}
		switch {
		case !permissions.SendCommands:
			action.Available, action.Reason = false, "permission_denied"
		case !screen.HasActiveCredential:
			action.Available, action.Reason = false, "no_active_credential"
		case !screen.Enabled:
			action.Available, action.Reason = false, "screen_disabled"
		case !devices.PlatformSupportsCommand(screen.Platform, candidate.command):
			action.Available, action.Reason = false, "unsupported_by_player"
		}
		if action.Available && displayControlCommandTypes[candidate.command] {
			if display == nil {
				var raw []byte
				err := s.db.QueryRow(ctx, `SELECT COALESCE(display_control_capabilities,'{}'::jsonb) FROM screen_player_status WHERE screen_id=$1`, screen.ID).Scan(&raw)
				if err != nil && !errors.Is(err, pgx.ErrNoRows) {
					return nil, err
				}
				display = map[string]string{}
				_ = json.Unmarshal(raw, &display)
			}
			// The same test the group display-control preview applies.
			if !supportsGroupDisplayControl(display, candidate.command) {
				action.Available, action.Reason = false, "unsupported_by_display"
			}
		}
		actions = append(actions, action)
	}
	return actions, nil
}

func (s *server) opsScreenCommands(r *http.Request, id uuid.UUID) ([]opsCommand, error) {
	s.expireCommands(r)
	rows, err := s.db.Query(r.Context(), `SELECT id,type,state,created_at,expires_at,delivered_at,acknowledged_at,completed_at,safe_result_code,idempotency_key
		FROM player_commands WHERE screen_id=$1 ORDER BY created_at DESC LIMIT $2`, id, opsRecentCommands)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []opsCommand{}
	for rows.Next() {
		var item opsCommand
		if err := rows.Scan(&item.ID, &item.Type, &item.State, &item.CreatedAt, &item.ExpiresAt, &item.DeliveredAt, &item.AcknowledgedAt, &item.CompletedAt, &item.ResultCode, &item.IdempotencyKey); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

type opsContentItem struct {
	Type      string    `json:"type"`
	ID        uuid.UUID `json:"id"`
	Name      string    `json:"name"`
	Ready     bool      `json:"ready"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// operationsContent lists playlists and Layouts a native client can show or
// assign. Ready is a hint for ordering; the Server still validates the
// content for the destination's Players when the action is taken.
func (s *server) operationsContent(w http.ResponseWriter, r *http.Request) {
	principal, ok := principalOf(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
		return
	}
	query := r.URL.Query()
	search := strings.TrimSpace(query.Get("search"))
	if len(search) > 120 {
		search = search[:120]
	}
	kind := query.Get("type")
	if kind != "" && kind != "playlist" && kind != "layout" {
		writeError(w, http.StatusUnprocessableEntity, "content_type_invalid", "Type must be playlist or layout.")
		return
	}
	items := []opsContentItem{}
	if (kind == "" || kind == "playlist") && principal.Can(auth.CapPlaylistRead) && s.playlists != nil {
		result, err := s.playlists.List(r.Context(), search, 1, opsContentLimit)
		if err != nil {
			s.writePlaylistError(w, r, err)
			return
		}
		for _, playlist := range result.Items {
			items = append(items, opsContentItem{Type: "playlist", ID: playlist.ID, Name: playlist.Name, Ready: playlist.ItemCount > 0, UpdatedAt: playlist.UpdatedAt})
		}
	}
	if (kind == "" || kind == "layout") && principal.Can(auth.CapLayoutRead) && s.layouts != nil {
		result, err := s.layouts.List(r.Context(), search, 1, opsContentLimit)
		if err != nil {
			s.writeLayoutError(w, r, err)
			return
		}
		for _, layout := range result.Items {
			items = append(items, opsContentItem{Type: "layout", ID: layout.ID, Name: layout.Name, Ready: layout.PublishedRevision != nil, UpdatedAt: layout.UpdatedAt})
		}
	}
	sort.SliceStable(items, func(i, j int) bool {
		if items[i].Ready != items[j].Ready {
			return items[i].Ready
		}
		return strings.ToLower(items[i].Name) < strings.ToLower(items[j].Name)
	})
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"items": items}})
}

type opsActivityItem struct {
	ID           string       `json:"id"`
	Kind         string       `json:"kind"`
	OccurredAt   time.Time    `json:"occurredAt"`
	Severity     string       `json:"severity"`
	ScreenID     *uuid.UUID   `json:"screenId,omitempty"`
	ScreenName   string       `json:"screenName,omitempty"`
	Incident     *opsIncident `json:"incident,omitempty"`
	CommandType  string       `json:"commandType,omitempty"`
	CommandState string       `json:"commandState,omitempty"`
	DeploymentID *uuid.UUID   `json:"deploymentId,omitempty"`
	Deployment   string       `json:"deploymentName,omitempty"`
	State        string       `json:"state,omitempty"`
}

// operationsActivity is the compact recent-activity feed: incidents seen in
// the last day, command outcomes that did not succeed, and Player update
// deployments that ended. It reads the records each owner keeps; Studio's
// Activity remains the full history.
func (s *server) operationsActivity(w http.ResponseWriter, r *http.Request) {
	principal, access, ok := s.opsAccess(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	since := time.Now().UTC().Add(-opsActivityWindow)
	items := []opsActivityItem{}
	var incidents []incidentRecord
	if principal.Can(auth.CapActivityRead) {
		var err error
		if incidents, err = s.opsIncidents(ctx, access, nil, false, opsActivityLimit); err != nil {
			s.internalError(w, r, err)
			return
		}
	}
	for _, record := range incidents {
		incident := opsIncidentFrom(record)
		occurred, state := record.LastSeenAt, "opened"
		switch {
		case record.RecoveredAt != nil && !opstatus.IncidentActive(record.Status):
			occurred, state = *record.RecoveredAt, "recovered"
		case record.AcknowledgedAt != nil && record.Status == "acknowledged":
			state = "acknowledged"
		}
		items = append(items, opsActivityItem{
			ID: "incident:" + record.ID.String(), Kind: "incident", OccurredAt: occurred, Severity: record.Severity,
			ScreenID: record.PrimaryScreenID, ScreenName: record.PrimaryScreenName, Incident: &incident, State: state,
		})
	}
	s.expireCommands(r)
	rows, err := s.db.Query(ctx, `SELECT c.id,c.type,c.state,COALESCE(c.completed_at,c.expires_at),s.id,s.name
		FROM player_commands c JOIN screens s ON s.id=c.screen_id
		WHERE c.state IN ('failed','expired') AND COALESCE(c.completed_at,c.expires_at) >= $2 AND `+access.ScreenSQL("s", "$1")+`
		ORDER BY COALESCE(c.completed_at,c.expires_at) DESC LIMIT $3`, access.UserID, since, opsActivityLimit)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	for rows.Next() {
		var id, screenID uuid.UUID
		var item opsActivityItem
		if err := rows.Scan(&id, &item.CommandType, &item.CommandState, &item.OccurredAt, &screenID, &item.ScreenName); err != nil {
			rows.Close()
			s.internalError(w, r, err)
			return
		}
		item.ID, item.Kind, item.Severity, item.ScreenID, item.State = "command:"+id.String(), "command", "warning", &screenID, item.CommandState
		items = append(items, item)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		s.internalError(w, r, err)
		return
	}
	deployments, err := s.opsDeployments(ctx, access, nil)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	for _, deployment := range deployments {
		if deployment.CompletedAt == nil {
			continue
		}
		severity := "info"
		if deployment.Failed > 0 {
			severity = "error"
		}
		id := deployment.ID
		items = append(items, opsActivityItem{
			ID: "deployment:" + id.String(), Kind: "deployment", OccurredAt: *deployment.CompletedAt, Severity: severity,
			DeploymentID: &id, Deployment: deployment.Name, State: deployment.Status,
		})
	}
	sort.SliceStable(items, func(i, j int) bool { return items[i].OccurredAt.After(items[j].OccurredAt) })
	if len(items) > opsActivityLimit {
		items = items[:opsActivityLimit]
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"generatedAt": time.Now().UTC(), "items": items}})
}

// operationsDeployment is one Player update deployment's progress, for a
// client that follows a deployment it already knows, such as a Live Activity.
func (s *server) operationsDeployment(w http.ResponseWriter, r *http.Request) {
	principal, access, ok := s.opsAccess(w, r)
	if !ok {
		return
	}
	id, ok := urlUUID(w, r, "id")
	if !ok {
		return
	}
	items, err := s.opsDeployments(r.Context(), access, &id)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	// A restricted caller whose screens the deployment does not reach gets
	// the same answer as for an unknown deployment.
	if len(items) == 0 || (!access.All && items[0].Targets == 0) {
		writeError(w, http.StatusNotFound, "deployment_not_found", "Deployment was not found.")
		return
	}
	if items[0].Screens, err = s.opsDeploymentScreens(r.Context(), access, id); err != nil {
		s.internalError(w, r, err)
		return
	}
	opsDeploymentStudioPaths(principal, items)
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"generatedAt": time.Now().UTC(), "deployment": items[0]}})
}

// opsDeploymentScreens lists a deployment's targets within access, failed
// and blocked first.
func (s *server) opsDeploymentScreens(ctx context.Context, access authz.ScreenAccess, id uuid.UUID) ([]opsDeploymentScreen, error) {
	args := []any{id, opsDeploymentScreenLimit}
	scope := ``
	if !access.All {
		args = append(args, access.UserID)
		scope = ` AND ` + access.ScreenSQL("sc", "$3")
	}
	rows, err := s.db.Query(ctx, `SELECT sc.id,sc.name,st.state,st.updated_at,st.safe_error
		FROM screen_update_states st JOIN screens sc ON sc.id=st.screen_id
		WHERE st.deployment_id=$1`+scope+`
		ORDER BY CASE WHEN st.state='failed' THEN 0 WHEN st.state IN ('waiting_for_permission','waiting_for_user','incompatible') THEN 1
		              WHEN st.state IN ('succeeded','already_current','cancelled') THEN 3 ELSE 2 END,
		         lower(sc.name),sc.id
		LIMIT $2`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []opsDeploymentScreen{}
	for rows.Next() {
		var item opsDeploymentScreen
		if err := rows.Scan(&item.ScreenID, &item.Name, &item.State, &item.UpdatedAt, &item.SafeError); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}
