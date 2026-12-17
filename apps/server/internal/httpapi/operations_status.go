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
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/tilecast/tilecast/apps/server/internal/activityreport"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/authz"
	"github.com/tilecast/tilecast/apps/server/internal/devices"
	"github.com/tilecast/tilecast/apps/server/internal/keyset"
	"github.com/tilecast/tilecast/apps/server/internal/opstatus"
	"github.com/tilecast/tilecast/apps/server/internal/playbackplan"
	"github.com/tilecast/tilecast/apps/server/internal/presentations"
	"github.com/tilecast/tilecast/apps/server/internal/previews"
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

// opsNoStore keeps an operations response out of shared caches. Each one
// depends on the caller's session and screen access.
func opsNoStore(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}

type opsPermissions struct {
	SendCommands    bool `json:"sendCommands"`
	AssignContent   bool `json:"assignContent"`
	ReadActivity    bool `json:"readActivity"`
	ManageIncidents bool `json:"manageIncidents"`
	// ManageScreens covers editing a screen, its Player settings, its
	// Display Group membership, and enabling, disabling, or archiving it.
	ManageScreens bool `json:"manageScreens"`
	PairScreens   bool `json:"pairScreens"`
	ReadSchedules bool `json:"readSchedules"`
	EditSchedules bool `json:"editSchedules"`
	// DeployUpdates covers creating a Player update deployment.
	DeployUpdates bool `json:"deployUpdates"`
}

func opsPermissionsFor(principal auth.Principal) opsPermissions {
	write := principal.GrantsScope("write")
	return opsPermissions{
		SendCommands:    write && principal.Can(auth.CapScreenManage),
		AssignContent:   write && principal.Can(auth.CapScreenAssign),
		ReadActivity:    principal.Can(auth.CapActivityRead),
		ManageIncidents: write && principal.Can(auth.CapActivityManage),
		ManageScreens:   write && principal.Can(auth.CapScreenManage),
		PairScreens:     write && principal.Can(auth.CapScreenPair),
		ReadSchedules:   principal.Can(auth.CapScheduleRead),
		EditSchedules:   write && principal.Can(auth.CapScheduleEdit),
		DeployUpdates:   write && principal.Can(auth.CapPlayerReleases),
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
	// Recap is Studio's one-sentence fleet summary as domain facts. It is
	// absent when there is no screen to describe.
	Recap *opstatus.Recap `json:"recap,omitempty"`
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

// opsIncidentEventSQL is the moment an incident enters the activity feed: when
// it recovered, when it was acknowledged, or else when it last failed. Go
// reads the same moment through opsIncidentEvent, so the window, the order,
// and occurredAt agree.
const opsIncidentEventSQL = `CASE
	WHEN i.status NOT IN ('open','acknowledged') AND i.recovered_at IS NOT NULL THEN i.recovered_at
	WHEN i.status='acknowledged' AND i.acknowledged_at IS NOT NULL THEN i.acknowledged_at
	ELSE i.last_seen_at END`

// opsIncidentEvent is opsIncidentEventSQL for a loaded record, with the state
// the feed reports for it.
func opsIncidentEvent(record incidentRecord) (time.Time, string) {
	switch {
	case record.RecoveredAt != nil && !opstatus.IncidentActive(record.Status):
		return *record.RecoveredAt, "recovered"
	case record.AcknowledgedAt != nil && record.Status == "acknowledged":
		return *record.AcknowledgedAt, "acknowledged"
	}
	return record.LastSeenAt, "opened"
}

// opsIncidents reads active incidents within access, most severe first. A
// limit of zero reads every one.
func (s *server) opsIncidents(ctx context.Context, access authz.ScreenAccess, screen *uuid.UUID, limit int) ([]incidentRecord, error) {
	if err := s.syncOfflineIncidents(ctx); err != nil {
		return nil, err
	}
	args := []any{access.UserID, incidentActiveStatuses}
	clauses := []string{access.IncidentSQL("i", "$1"), "i.status = ANY($2)"}
	if screen != nil {
		args = append(args, *screen)
		clauses = append(clauses, "i.primary_screen_id = $"+strconv.Itoa(len(args)))
	}
	return s.opsIncidentRows(ctx, access, clauses, args, `
		ORDER BY CASE i.severity WHEN 'critical' THEN 0 WHEN 'error' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END,
		         i.last_seen_at DESC, i.id`, limit)
}

// opsActivityIncidents reads the incidents whose activity moment falls inside
// the window, newest moment first, so the limit never drops a recent
// recovery behind older active incidents.
func (s *server) opsActivityIncidents(ctx context.Context, access authz.ScreenAccess, since time.Time, limit int) ([]incidentRecord, error) {
	if err := s.syncOfflineIncidents(ctx); err != nil {
		return nil, err
	}
	return s.opsIncidentRows(ctx, access,
		[]string{access.IncidentSQL("i", "$1"), "(" + opsIncidentEventSQL + ") >= $2"},
		[]any{access.UserID, since}, ` ORDER BY (`+opsIncidentEventSQL+`) DESC, i.id`, limit)
}

func (s *server) opsIncidentRows(ctx context.Context, access authz.ScreenAccess, clauses []string, args []any, order string, limit int) ([]incidentRecord, error) {
	query := incidentSelectSQL(access, "$1") + ` WHERE ` + strings.Join(clauses, " AND ") + order
	if limit > 0 {
		args = append(args, limit)
		query += ` LIMIT $` + strconv.Itoa(len(args))
	}
	rows, err := s.db.Query(ctx, query, args...)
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

// opsAttentionIncidents reads what attention needs from every active incident
// within access. Attention counts screens, so no display limit applies.
func (s *server) opsAttentionIncidents(ctx context.Context, access authz.ScreenAccess) ([]opstatus.AttentionIncident, error) {
	if err := s.syncOfflineIncidents(ctx); err != nil {
		return nil, err
	}
	rows, err := s.db.Query(ctx, `SELECT i.primary_screen_id,i.incident_type,i.severity,i.status FROM incidents i
		WHERE `+access.IncidentSQL("i", "$1")+` AND i.status = ANY($2)`, access.UserID, incidentActiveStatuses)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []opstatus.AttentionIncident{}
	for rows.Next() {
		var item opstatus.AttentionIncident
		if err := rows.Scan(&item.PrimaryScreenID, &item.IncidentType, &item.Severity, &item.Status); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

// opsQuerier is the read surface shared by the pool and a transaction, so a
// projection can read from one snapshot.
type opsQuerier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

// opsDeploymentLimit bounds the deployments one projection reads.
const opsDeploymentLimit = 100

// opsDeployments reads Player update deployments within access, counted the
// way Studio's deployment status counts them. With id, only that deployment;
// otherwise those still running and those that ended inside the activity
// window.
func (s *server) opsDeployments(ctx context.Context, access authz.ScreenAccess, id *uuid.UUID) ([]opsDeployment, error) {
	s.reconcileUpdateDeployments(ctx)
	return opsReadDeployments(ctx, s.db, access, id)
}

// opsReadDeployments chooses the deployments first, then reads every state
// group of the chosen ones, so a deployment never loses states to a row
// limit. A cancelled deployment ends when it was cancelled.
func opsReadDeployments(ctx context.Context, q opsQuerier, access authz.ScreenAccess, id *uuid.UUID) ([]opsDeployment, error) {
	args := []any{}
	states, visible := `LEFT JOIN screen_update_states st ON st.deployment_id=d.id`, ``
	if !access.All {
		args = append(args, access.UserID)
		states = `JOIN screen_update_states st ON st.deployment_id=d.id JOIN screens sc ON sc.id=st.screen_id AND ` +
			access.ScreenSQL("sc", "$1")
		visible = ` AND EXISTS(SELECT 1 FROM screen_update_states vt JOIN screens vs ON vs.id=vt.screen_id AND ` +
			access.ScreenSQL("vs", "$1") + ` WHERE vt.deployment_id=d.id)`
	}
	var where string
	if id != nil {
		args = append(args, *id)
		where = `d.id=$` + strconv.Itoa(len(args))
	} else {
		args = append(args, time.Now().UTC().Add(-opsActivityWindow))
		where = `(d.status NOT IN ('completed','cancelled') OR COALESCE(d.completed_at,d.cancelled_at) >= $` + strconv.Itoa(len(args)) + `)`
	}
	rows, err := q.Query(ctx, `WITH picked AS (
			SELECT d.id FROM update_deployments d WHERE `+where+visible+`
			ORDER BY d.created_at DESC,d.id LIMIT `+strconv.Itoa(opsDeploymentLimit)+`)
		SELECT d.id,d.name,d.status,d.created_at,COALESCE(d.completed_at,d.cancelled_at),d.pause_reason,r.version_name,r.version_code,r.platform,r.player_family,
		COALESCE(st.state,''),count(st.screen_id),max(st.updated_at),max(st.safe_error) FILTER(WHERE st.state='failed')
		FROM picked JOIN update_deployments d ON d.id=picked.id JOIN player_releases r ON r.id=d.release_id `+states+`
		GROUP BY d.id,r.id,st.state ORDER BY d.created_at DESC,d.id`, args...)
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
	screens, err := s.devices.ListAllScreensForAccess(ctx, access)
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

	var attentionIncidents []opstatus.AttentionIncident
	if fleet.Permissions.ReadActivity {
		if attentionIncidents, err = s.opsAttentionIncidents(ctx, access); err != nil {
			s.internalError(w, r, err)
			return
		}
		incidents, err := s.opsIncidents(ctx, access, nil, opsIncidentLimit)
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
		for _, record := range incidents {
			summary.Items = append(summary.Items, opsIncidentFrom(record))
		}
		fleet.Incidents = summary
	}
	attention := opstatus.Attention(attentionScreens(screens), attentionIncidents)
	fleet.Attention.Total = len(attention)
	// Without activity.read the count leaves incidents out, so it is a floor.
	fleet.Recap = opstatus.DeriveRecap(opstatus.RecapInput{
		Total: fleet.Screens.Total, Online: fleet.Screens.Online, AttentionCount: len(attention),
		IncidentsKnown: fleet.Permissions.ReadActivity,
		Playback:       &opstatus.RecapPlayback{Healthy: health.Healthy, Impaired: health.Impaired, Measured: health.Measured},
	})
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
	// Preview is the latest screenshot's state, so a screen grid shows
	// capture times without reading each screen.
	Preview *opsPreview `json:"preview,omitempty"`
}

// opsRowFor builds one screen row from the reads a screen list shares.
func opsRowFor(screen devices.Screen, current map[uuid.UUID]activityreport.CurrentScreen,
	reasons map[uuid.UUID][]opstatus.AttentionReason, previewMetadata map[uuid.UUID]previews.Metadata) opsScreenRow {
	row := opsScreenRow{
		ID: screen.ID, Name: screen.Name, Location: screen.Location, LocationID: screen.LocationID,
		Status: string(screen.Status), Playback: opsPlayback(current, screen.ID), LastContactAt: screen.LastContactAt,
		NowPlayingName: screen.NowPlayingName, NowPlayingType: screen.NowPlayingType,
		SyncGroupID: screen.SyncGroupID, SyncGroupName: screen.SyncGroupName, Attention: reasons[screen.ID],
	}
	if row.Attention == nil {
		row.Attention = []opstatus.AttentionReason{}
	}
	metadata, ok := previewMetadata[screen.ID]
	if !ok {
		metadata = previews.Metadata{ScreenID: screen.ID, Status: "unavailable"}
	}
	row.Preview = opsPreviewFrom(screen, metadata)
	return row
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
	if principal.Can(auth.CapActivityRead) {
		if incidents, err = s.opsAttentionIncidents(ctx, access); err != nil {
			s.internalError(w, r, err)
			return
		}
	}
	reasons := map[uuid.UUID][]opstatus.AttentionReason{}
	for _, item := range opstatus.Attention(attentionScreens(screens), incidents) {
		reasons[item.ScreenID] = item.Reasons
	}
	ids := make([]uuid.UUID, 0, len(screens))
	for _, screen := range screens {
		ids = append(ids, screen.ID)
	}
	previewMetadata, err := s.previewService().ListMetadata(ctx, ids)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	rows := make([]opsScreenRow, 0, len(screens))
	visible := map[uuid.UUID]bool{}
	for _, screen := range screens {
		visible[screen.ID] = true
		rows = append(rows, opsRowFor(screen, current, reasons, previewMetadata))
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
	DefaultContent *opsAssignedContent `json:"defaultContent,omitempty"`
	Overrides      []opsOverride       `json:"overrides"`
	Preview        *opsPreview         `json:"preview,omitempty"`
	// Presentations are the Studio presentations a native client may open
	// for this screen, such as Watch Live.
	Presentations []opsPresentation `json:"presentations"`
	Incidents     []opsIncident     `json:"incidents"`
	Actions       []opsAction       `json:"actions"`
	// CommandActions describe every catalog command for the screen, with
	// localized titles and parameters. Actions stays for older clients.
	CommandActions []opsCommandAction `json:"commandActions"`
	Commands       []opsCommand       `json:"commands"`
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
		Actions: []opsAction{}, CommandActions: []opsCommandAction{}, Commands: []opsCommand{},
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

	var selectedPlan *playbackplan.Selection
	planKnown := false
	if s.playbackPlan != nil {
		// A screen with no manifest state yet has no plan: it expects nothing.
		inspection, err := s.playbackPlan.Inspect(ctx, id, nil)
		if err != nil && !errors.Is(err, playbackplan.ErrAmbiguousExpectation) && !errors.Is(err, playbackplan.ErrNotFound) {
			s.internalError(w, r, err)
			return
		}
		detail.Expected.Source = "none"
		if plan := inspection.Current; plan != nil {
			planKnown, selectedPlan = true, plan.Selected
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

	// Default content is what the screen itself is assigned. Content it
	// inherits from a Display Group belongs to the expected playback.
	if detail.DefaultContent, err = s.opsDirectAssignment(ctx, id); err != nil {
		s.internalError(w, r, err)
		return
	}

	if err := s.opsScreenOverrides(ctx, principal, screen, planKnown, selectedPlan, &detail); err != nil {
		s.internalError(w, r, err)
		return
	}
	if err := s.opsScreenPreview(ctx, screen, &detail); err != nil {
		s.internalError(w, r, err)
		return
	}
	detail.Presentations = opsScreenPresentations(screen, detail.Preview, detail.Permissions, principal.GrantsScope("write"))
	if detail.Permissions.ReadActivity {
		incidents, err := s.opsIncidents(ctx, access, &id, opsIncidentLimit)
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
	queueFull := false
	for _, action := range detail.Actions {
		queueFull = queueFull || action.Reason == "command_limit_reached"
	}
	if detail.CommandActions, err = s.opsCommandActions(ctx, s.nativeLanguage(r), screen, detail.Permissions, queueFull); err != nil {
		s.internalError(w, r, err)
		return
	}
	if detail.Commands, err = s.opsScreenCommands(r, id); err != nil {
		s.internalError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": detail})
}

// opsAssignedContent is a playlist or Layout as an assignment names it.
type opsAssignedContent = struct {
	Type string    `json:"type"`
	ID   uuid.UUID `json:"id"`
	Name string    `json:"name"`
}

// opsDirectAssignment reads the screen's own assignment, without the group
// inheritance and without creating manifest state.
func (s *server) opsDirectAssignment(ctx context.Context, screenID uuid.UUID) (*opsAssignedContent, error) {
	var playlistID, layoutID *uuid.UUID
	var playlistName, layoutName *string
	err := s.db.QueryRow(ctx, `SELECT a.playlist_id,p.name,a.layout_id,l.name FROM screen_playlist_assignments a
		LEFT JOIN playlists p ON p.id=a.playlist_id LEFT JOIN layouts l ON l.id=a.layout_id WHERE a.screen_id=$1`, screenID).
		Scan(&playlistID, &playlistName, &layoutID, &layoutName)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	switch {
	case layoutID != nil && layoutName != nil:
		return &opsAssignedContent{"layout", *layoutID, *layoutName}, nil
	case playlistID != nil && playlistName != nil:
		return &opsAssignedContent{"playlist", *playlistID, *playlistName}, nil
	}
	return nil, nil
}

// opsCanEnd says whether the caller may end the override: the same object
// check the cancel route applies, which covers every screen it affects.
func (s *server) opsCanEnd(ctx context.Context, principal auth.Principal, kind string, id uuid.UUID) (bool, error) {
	actor := authz.ActorFor(principal)
	var err error
	if kind == "takeover" {
		err = s.authorizer().Takeover(ctx, actor, auth.CapScreenAssign, id)
	} else {
		err = s.authorizer().PresentationOverride(ctx, actor, auth.CapScreenAssign, id)
	}
	if errors.Is(err, authz.ErrNotFound) || errors.Is(err, authz.ErrForbidden) {
		return false, nil
	}
	return err == nil, err
}

// opsScreenOverrides lists the overrides that reach the screen. selected is
// the playback plan's choice, nil when the plan names no override or could not
// be read; a Quick Present is shown only when the plan selects it.
func (s *server) opsScreenOverrides(ctx context.Context, principal auth.Principal, screen devices.Screen, planKnown bool, selected *playbackplan.Selection, detail *opsScreenDetail) error {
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
		shown := !planKnown || (selected != nil && selected.Source == "quick_present" && selected.SelectionID != nil && *selected.SelectionID == item.ID)
		endable := false
		if canAssign {
			if endable, err = s.opsCanEnd(ctx, principal, "quick_present", item.ID); err != nil {
				return err
			}
		}
		detail.Overrides = append(detail.Overrides, opsOverride{
			Kind: "quick_present", ID: item.ID, ContentType: item.ContentType, ContentID: item.ContentID,
			ContentName: item.ContentName, TargetType: item.TargetType, TargetID: item.TargetID, TargetName: item.TargetName,
			StartedAt: item.StartedAt, ExpiresAt: item.ExpiresAt, Shown: shown, Endable: endable,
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
	takeovers := []opsOverride{}
	for rows.Next() {
		var item opsOverride
		var expires time.Time
		var suspended bool
		if err := rows.Scan(&item.ID, &item.Class, &item.ContentID, &item.ContentName, &item.StartedAt, &expires, &suspended); err != nil {
			return err
		}
		item.Kind, item.ContentType, item.TargetType, item.TargetID, item.TargetName = "takeover", "playlist", "screen", screen.ID, screen.Name
		item.ExpiresAt, item.Shown = &expires, !suspended
		takeovers = append(takeovers, item)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()
	for _, item := range takeovers {
		// Ordinary operator Takeovers only: ending an emergency or life-safety
		// Takeover needs a reason and belongs in Studio. The Takeover may reach
		// screens beyond this one, and the cancel route needs access to all.
		if canAssign && item.Class == "operator" {
			var err error
			if item.Endable, err = s.opsCanEnd(ctx, principal, "takeover", item.ID); err != nil {
				return err
			}
		}
		detail.Overrides = append(detail.Overrides, item)
	}
	return nil
}

// opsPreview is a screen's screenshot state, the same in the screen list
// and the screen detail.
type opsPreview struct {
	Status         string     `json:"status"`
	ImageAvailable bool       `json:"imageAvailable"`
	CapturedAt     *time.Time `json:"capturedAt,omitempty"`
	Width          int        `json:"width,omitempty"`
	Height         int        `json:"height,omitempty"`
	FailureStatus  string     `json:"failureStatus,omitempty"`
	// Protected is true when the Player withheld the image because the
	// content on screen is sensitive.
	Protected bool `json:"protected"`
	// CaptureAvailable says whether a capture request can reach the Player
	// now. CaptureReason names why not.
	CaptureAvailable bool   `json:"captureAvailable"`
	CaptureReason    string `json:"captureReason,omitempty"`
}

func opsPreviewFrom(screen devices.Screen, metadata previews.Metadata) *opsPreview {
	preview := &opsPreview{
		Status: metadata.Status, ImageAvailable: metadata.ImageAvailable, CapturedAt: metadata.CapturedAt,
		Width: metadata.Width, Height: metadata.Height, FailureStatus: metadata.CaptureFailureStatus,
		Protected: strings.HasPrefix(metadata.CaptureFailureStatus, "sensitive_"),
	}
	preview.CaptureReason = opsCaptureReason(screen, metadata.CaptureFailureStatus)
	preview.CaptureAvailable = preview.CaptureReason == ""
	return preview
}

func (s *server) opsScreenPreview(ctx context.Context, screen devices.Screen, detail *opsScreenDetail) error {
	metadata, err := s.previewService().GetMetadata(ctx, screen.ID)
	if err != nil {
		return err
	}
	detail.Preview = opsPreviewFrom(screen, metadata)
	return nil
}

// opsPresentation is a Studio presentation that a native client may open
// in a native sheet. The Server names its path, so a native client never
// builds a Studio route, and reports whether it can work now.
type opsPresentation struct {
	ID        string `json:"id"`
	Path      string `json:"path"`
	Available bool   `json:"available"`
	Reason    string `json:"reason,omitempty"`
}

// The presentation identifiers. A client ignores an identifier it does not
// know.
const (
	opsPresentationWatchLive = "watch_live"
	opsPresentationShowNow   = "show_now"
)

// opsScreenPresentations reports Watch Live and Show Now for one screen.
// Watch Live follows the capture rule, because a stream needs a connected
// Player that may capture, and the stream routes need write scope. Show Now
// needs the assignment permission; the Server applies Takeover precedence
// when it starts.
func opsScreenPresentations(screen devices.Screen, preview *opsPreview, permissions opsPermissions, write bool) []opsPresentation {
	live := opsPresentation{ID: opsPresentationWatchLive, Path: opstatus.StudioLiveStreamPath(screen.ID)}
	switch {
	case !write:
		live.Reason = "permission_denied"
	case preview != nil && preview.CaptureReason != "":
		live.Reason = preview.CaptureReason
	}
	live.Available = live.Reason == ""
	presentations := []opsPresentation{live}
	if permissions.AssignContent {
		presentations = append(presentations, opsPresentation{
			ID: opsPresentationShowNow, Path: opstatus.StudioQuickPresentScreenPath(screen.ID), Available: true,
		})
	}
	return presentations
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
	case failureStatus == "capture_unsupported":
		// A renderer that was temporarily unable to capture reports
		// renderer_capture_unavailable. The preview service accepts a new
		// request after it, so it does not block one here.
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
	// A screen at its pending-command limit refuses any new command.
	var pending int
	if permissions.SendCommands {
		if err := s.db.QueryRow(ctx, `SELECT count(*) FROM player_commands WHERE screen_id=$1 AND state IN ('pending','delivered','acknowledged','running') AND expires_at>now()`, screen.ID).Scan(&pending); err != nil {
			return nil, err
		}
	}
	queueFull := pending >= s.operations.MaxPendingCommands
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
		case queueFull:
			action.Available, action.Reason = false, "command_limit_reached"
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
	// The limit is 120 characters. Cut at a character boundary so a search
	// ending in a multibyte character stays valid text.
	search := strings.TrimSpace(strings.ToValidUTF8(query.Get("search"), ""))
	if utf8.RuneCountInString(search) > 120 {
		search = string([]rune(search)[:120])
	}
	kind := query.Get("type")
	if kind != "" && kind != "playlist" && kind != "layout" {
		writeError(w, http.StatusUnprocessableEntity, "content_type_invalid", "Type must be playlist or layout.")
		return
	}
	items := []opsContentItem{}
	if (kind == "" || kind == "playlist") && principal.Can(auth.CapPlaylistRead) && s.playlists != nil {
		result, err := s.playlists.ListPresentable(r.Context(), search, opsContentLimit)
		if err != nil {
			s.writePlaylistError(w, r, err)
			return
		}
		for _, playlist := range result {
			items = append(items, opsContentItem{Type: "playlist", ID: playlist.ID, Name: playlist.Name, Ready: playlist.Ready, UpdatedAt: playlist.UpdatedAt})
		}
	}
	if (kind == "" || kind == "layout") && principal.Can(auth.CapLayoutRead) && s.layouts != nil {
		result, err := s.layouts.ListPublishedFirst(r.Context(), search, opsContentLimit)
		if err != nil {
			s.writeLayoutError(w, r, err)
			return
		}
		for _, layout := range result {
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
		if incidents, err = s.opsActivityIncidents(ctx, access, since, opsActivityLimit); err != nil {
			s.internalError(w, r, err)
			return
		}
	}
	for _, record := range incidents {
		incident := opsIncidentFrom(record)
		occurred, state := opsIncidentEvent(record)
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
	ctx := r.Context()
	// Reconciliation can change states, so it runs before the snapshot that
	// the counts and the target list both read.
	s.reconcileUpdateDeployments(ctx)
	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	defer tx.Rollback(ctx)
	items, err := opsReadDeployments(ctx, tx, access, &id)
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
	if items[0].Screens, err = opsReadDeploymentScreens(ctx, tx, access, id); err != nil {
		s.internalError(w, r, err)
		return
	}
	opsDeploymentStudioPaths(principal, items)
	writeJSON(w, http.StatusOK, map[string]any{"data": map[string]any{"generatedAt": time.Now().UTC(), "deployment": items[0]}})
}

// opsReadDeploymentScreens lists a deployment's targets within access, failed
// and blocked first.
func opsReadDeploymentScreens(ctx context.Context, q opsQuerier, access authz.ScreenAccess, id uuid.UUID) ([]opsDeploymentScreen, error) {
	args := []any{id, opsDeploymentScreenLimit}
	scope := ``
	if !access.All {
		args = append(args, access.UserID)
		scope = ` AND ` + access.ScreenSQL("sc", "$3")
	}
	rows, err := q.Query(ctx, `SELECT sc.id,sc.name,st.state,st.updated_at,st.safe_error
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
