package httpapi

import (
	"context"
	"net/http"
	"time"

	"github.com/google/uuid"

	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/authz"
	"github.com/tilecast/tilecast/apps/server/internal/devices"
	"github.com/tilecast/tilecast/apps/server/internal/opstatus"
	"github.com/tilecast/tilecast/apps/server/internal/scheduling"
)

const (
	// opsOverrideLimit caps the active Show Now sessions and Takeovers listed.
	opsOverrideLimit = 20
	// opsUpcomingLimit caps the upcoming schedule changes listed.
	opsUpcomingLimit = 5
	// opsUpcomingTargetLimit caps the targets named for one change.
	opsUpcomingTargetLimit = 3
	// opsPresentationAddScreen is guided screen pairing.
	opsPresentationAddScreen = "add_screen"
)

// opsOverview is the part of Studio's Overview that the fleet projection
// does not carry: active overrides, upcoming schedule changes,
// recommendations, first-run setup, and installation-level presentations.
// Each section is computed by the rule Studio uses, on the Server, so native
// clients do not repeat it.
type opsOverview struct {
	GeneratedAt time.Time `json:"generatedAt"`
	// AccountID identifies the signed-in account, so a client can keep its
	// local Overview preferences apart for each account. It is not a
	// credential.
	AccountID       uuid.UUID               `json:"accountId"`
	Overrides       []opsOverviewOverride   `json:"overrides"`
	OverridesTotal  int                     `json:"overridesTotal"`
	Upcoming        *opsUpcoming            `json:"upcoming,omitempty"`
	Recommendations []opstatus.GuidanceItem `json:"recommendations"`
	Setup           *opsSetup               `json:"setup,omitempty"`
	Presentations   []opsPresentation       `json:"presentations"`
}

// opsOverviewOverride is an active Show Now session or Takeover that reaches
// a screen in the caller's access.
type opsOverviewOverride struct {
	Kind        string     `json:"kind"`
	ID          uuid.UUID  `json:"id"`
	Class       string     `json:"class,omitempty"`
	ContentType string     `json:"contentType"`
	ContentID   uuid.UUID  `json:"contentId"`
	ContentName string     `json:"contentName"`
	TargetType  string     `json:"targetType,omitempty"`
	TargetID    *uuid.UUID `json:"targetId,omitempty"`
	TargetName  string     `json:"targetName,omitempty"`
	Screens     int        `json:"screens,omitempty"`
	StartedAt   time.Time  `json:"startedAt"`
	ExpiresAt   *time.Time `json:"expiresAt,omitempty"`
}

type opsUpcoming struct {
	DefaultTimezone string            `json:"defaultTimezone"`
	Items           []opsUpcomingItem `json:"items"`
}

type opsUpcomingItem struct {
	ScheduleID   uuid.UUID           `json:"scheduleId"`
	ScheduleName string              `json:"scheduleName"`
	Kind         string              `json:"kind"`
	At           time.Time           `json:"at"`
	Timezone     string              `json:"timezone"`
	ContentType  string              `json:"contentType"`
	ContentName  string              `json:"contentName"`
	Targets      []scheduling.Target `json:"targets"`
	TargetCount  int                 `json:"targetCount"`
}

// opsSetup is the first-run checklist, from Server facts. Steps are screen,
// content, assign, and playback.
type opsSetup struct {
	Steps []opsSetupStep `json:"steps"`
}

type opsSetupStep struct {
	ID       string `json:"id"`
	Complete bool   `json:"complete"`
}

func (s *server) operationsOverview(w http.ResponseWriter, r *http.Request) {
	principal, access, ok := s.opsAccess(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	now := time.Now().UTC()
	overview := opsOverview{
		GeneratedAt: now, AccountID: principal.User.ID,
		Overrides: []opsOverviewOverride{}, Recommendations: []opstatus.GuidanceItem{},
	}
	screens, err := s.devices.ListAllScreensForAccess(ctx, access)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	if overview.Overrides, overview.OverridesTotal, err = s.opsOverviewOverrides(ctx, principal, access); err != nil {
		s.internalError(w, r, err)
		return
	}
	if principal.Can(auth.CapScheduleRead) {
		if overview.Upcoming, err = s.opsUpcomingChanges(ctx, principal, now); err != nil {
			s.internalError(w, r, err)
			return
		}
	}
	if overview.Recommendations, err = s.opsRecommendations(r, principal, access, screens, now); err != nil {
		s.internalError(w, r, err)
		return
	}
	if overview.Setup, err = s.opsSetup(ctx, principal, access, screens, now); err != nil {
		s.internalError(w, r, err)
		return
	}
	pair := opsPresentation{ID: opsPresentationAddScreen, Path: opstatus.StudioAddScreenPath, Available: true}
	if !principal.Can(auth.CapScreenPair) || !principal.GrantsScope("write") {
		pair.Available, pair.Reason = false, "permission_denied"
	}
	overview.Presentations = []opsPresentation{pair}
	writeJSON(w, http.StatusOK, map[string]any{"data": overview})
}

// opsOverviewOverrides lists the active Show Now sessions the caller can see
// and the active Takeovers that reach a screen in the caller's access, newest
// first, with their total.
func (s *server) opsOverviewOverrides(ctx context.Context, principal auth.Principal, access authz.ScreenAccess) ([]opsOverviewOverride, int, error) {
	items := []opsOverviewOverride{}
	sessions, err := s.opsOverrides(ctx, principal)
	if err != nil {
		return nil, 0, err
	}
	for _, session := range sessions {
		target := session.TargetID
		items = append(items, opsOverviewOverride{
			Kind: "quick_present", ID: session.ID, ContentType: session.ContentType, ContentID: session.ContentID,
			ContentName: session.ContentName, TargetType: session.TargetType, TargetID: &target, TargetName: session.TargetName,
			StartedAt: session.StartedAt, ExpiresAt: session.ExpiresAt,
		})
	}
	rows, err := s.db.Query(ctx, `SELECT e.id,e.class,e.playlist_id,p.name,e.activated_at,e.expires_at,count(DISTINCT s.id)
		FROM takeovers e JOIN playlists p ON p.id=e.playlist_id
		JOIN takeover_screen_states es ON es.takeover_id=e.id JOIN screens s ON s.id=es.screen_id
		WHERE e.status='active' AND e.expires_at > now() AND `+access.ScreenSQL("s", "$1")+`
		GROUP BY e.id,e.class,e.playlist_id,p.name,e.activated_at,e.expires_at`, access.UserID)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	for rows.Next() {
		item := opsOverviewOverride{Kind: "takeover", ContentType: "playlist"}
		var expires time.Time
		if err := rows.Scan(&item.ID, &item.Class, &item.ContentID, &item.ContentName, &item.StartedAt, &expires, &item.Screens); err != nil {
			return nil, 0, err
		}
		item.ExpiresAt = &expires
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}
	// Takeovers first: they outrank Show Now on every screen they reach.
	sortOverviewOverrides(items)
	total := len(items)
	if len(items) > opsOverrideLimit {
		items = items[:opsOverrideLimit]
	}
	return items, total, nil
}

func sortOverviewOverrides(items []opsOverviewOverride) {
	rank := func(item opsOverviewOverride) int {
		if item.Kind == "takeover" {
			return 0
		}
		return 1
	}
	for i := 1; i < len(items); i++ {
		for j := i; j > 0; j-- {
			a, b := items[j-1], items[j]
			if rank(a) < rank(b) || (rank(a) == rank(b) && !a.StartedAt.Before(b.StartedAt)) {
				break
			}
			items[j-1], items[j] = b, a
		}
	}
}

// opsUpcomingChanges lists when the caller's enabled schedules begin or end,
// by the rule Studio's Overview uses. It does not resolve priority between
// overlapping schedules.
func (s *server) opsUpcomingChanges(ctx context.Context, principal auth.Principal, now time.Time) (*opsUpcoming, error) {
	enabled := true
	records, defaultTimezone, err := s.allVisibleSchedules(ctx, principal, scheduling.ListFilter{Enabled: &enabled})
	if err != nil {
		return nil, err
	}
	byID := map[string]scheduling.Record{}
	inputs := make([]opstatus.UpcomingSchedule, 0, len(records))
	for _, record := range records {
		byID[record.ID.String()] = record
		inputs = append(inputs, opstatus.UpcomingSchedule{
			ID: record.ID.String(), Enabled: record.Enabled, PresentationType: record.PresentationType, Type: string(record.Type),
			Timezone: record.Timezone, StartDate: record.StartDate, EndDate: record.EndDate,
			OneTimeStart: record.OneTimeStart, OneTimeEnd: record.OneTimeEnd,
			DailyStart: record.DailyStart, DailyEnd: record.DailyEnd, DaysOfWeek: record.DaysOfWeek,
		})
	}
	upcoming := &opsUpcoming{DefaultTimezone: defaultTimezone, Items: []opsUpcomingItem{}}
	for _, change := range opstatus.UpcomingChanges(inputs, now, defaultTimezone, opsUpcomingLimit) {
		record := byID[change.ScheduleID]
		item := opsUpcomingItem{
			ScheduleID: record.ID, ScheduleName: record.Name, Kind: change.Kind, At: change.At,
			Timezone: record.Timezone, ContentType: "playlist", ContentName: record.PlaylistName,
			Targets: record.Targets, TargetCount: len(record.Targets),
		}
		if record.LayoutName != nil {
			item.ContentType, item.ContentName = "layout", *record.LayoutName
		}
		if item.Targets == nil {
			item.Targets = []scheduling.Target{}
		}
		if len(item.Targets) > opsUpcomingTargetLimit {
			item.Targets = item.Targets[:opsUpcomingTargetLimit]
		}
		upcoming.Items = append(upcoming.Items, item)
	}
	return upcoming, nil
}

// allVisibleSchedules reads every schedule that matches the filter and that
// the caller may read, with the installation's default time zone. It keeps
// the schedules the single-schedule decision would allow, as the schedule
// list does.
func (s *server) allVisibleSchedules(ctx context.Context, principal auth.Principal, filter scheduling.ListFilter) ([]scheduling.Record, string, error) {
	actor := authz.ActorFor(principal)
	access, err := s.authorizer().Access(ctx, actor)
	if err != nil {
		return nil, "", err
	}
	visible := []scheduling.Record{}
	defaultTimezone := ""
	for page := 1; ; page++ {
		batch, err := s.scheduling.List(ctx, filter, page, 100)
		if err != nil {
			return nil, "", err
		}
		defaultTimezone = batch.DefaultTimezone
		if access.All {
			visible = append(visible, batch.Items...)
		} else {
			ids := make([]uuid.UUID, 0, len(batch.Items))
			for _, record := range batch.Items {
				ids = append(ids, record.ID)
			}
			reached, err := s.authorizer().Reachable(ctx, actor, auth.CapScheduleRead, authz.KindSchedule, ids)
			if err != nil {
				return nil, "", err
			}
			for _, record := range batch.Items {
				if reached[record.ID] {
					visible = append(visible, record)
				}
			}
		}
		if batch.PageSize == 0 || page*batch.PageSize >= batch.Total {
			return visible, defaultTimezone, nil
		}
	}
}

// opsRecommendations runs Studio's recommendation rule on the facts the
// caller may read. A fact the caller cannot read is left unknown, so its
// recommendation is left out.
func (s *server) opsRecommendations(r *http.Request, principal auth.Principal, access authz.ScreenAccess, screens []devices.Screen, now time.Time) ([]opstatus.GuidanceItem, error) {
	ctx := r.Context()
	input := opstatus.GuidanceInput{
		Now:         now,
		CanManage:   principal.Can(auth.CapScreenManage),
		CanAssign:   principal.Can(auth.CapScreenAssign),
		CanUpdate:   principal.Can(auth.CapPlayerReleases),
		CanActivity: principal.Can(auth.CapActivityRead),
		Insecure:    principal.Can(auth.CapSystemManage) && requestScheme(r) == "http",
	}
	for _, screen := range screens {
		item := opstatus.GuidanceScreen{
			ID: screen.ID.String(), Enabled: screen.Enabled, HasActiveCredential: screen.HasActiveCredential,
			Platform: screen.Platform, Contacted: screen.LastContactAt != nil,
		}
		if screen.PlayerFamily != nil {
			item.PlayerFamily = *screen.PlayerFamily
		}
		if screen.NowPlayingName != nil {
			item.NowPlayingName = *screen.NowPlayingName
		}
		if screen.NowPlayingType != nil {
			item.NowPlayingType = *screen.NowPlayingType
		}
		if screen.SyncGroupID != nil {
			item.SyncGroupID = screen.SyncGroupID.String()
		}
		input.Screens = append(input.Screens, item)
	}
	if input.CanUpdate {
		updates, err := s.updateRecommendationsFor(ctx, access)
		if err != nil {
			return nil, err
		}
		input.Updates = []opstatus.GuidanceUpdate{}
		for _, update := range updates {
			item := opstatus.GuidanceUpdate{ScreenID: update.ScreenID.String(), Status: update.Status}
			if update.ReleaseID != nil {
				item.ReleaseID = update.ReleaseID.String()
			}
			input.Updates = append(input.Updates, item)
		}
	}
	// The backup list needs system.backups and the admin scope.
	if s.backups != nil && principal.Can(auth.CapSystemBackups) && principal.GrantsScope("admin") {
		current, err := s.backups.CurrentJob(ctx)
		if err != nil {
			return nil, err
		}
		last, err := s.backups.LastSuccessful(ctx)
		if err != nil {
			return nil, err
		}
		schedule, err := s.backups.Schedule(ctx)
		if err != nil {
			return nil, err
		}
		backups := &opstatus.GuidanceBackups{Running: current != nil, ScheduledNextRunAt: schedule.NextRunAt}
		if last != nil {
			created := last.CreatedAt
			backups.LastSuccessfulID, backups.LastSuccessfulAt = last.ID.String(), &created
		}
		input.Backups = backups
	}
	if input.CanAssign && s.contentHealthService != nil {
		report, err := s.visibleContentHealth(r)
		if err != nil {
			return nil, err
		}
		input.UnassignedScreenIDs = []string{}
		for _, screen := range report.UnassignedScreens {
			input.UnassignedScreenIDs = append(input.UnassignedScreenIDs, screen.ID.String())
		}
	}
	if input.CanActivity {
		incidents, err := s.opsAttentionIncidents(ctx, access)
		if err != nil {
			return nil, err
		}
		input.Attention = opstatus.Attention(attentionScreens(screens), incidents)
	}
	if input.CanManage && len(screens) >= 2 {
		groups, err := s.opsGroups(ctx, principal, nil)
		if err != nil {
			return nil, err
		}
		count := len(groups)
		input.GroupCount = &count
	}
	return opstatus.Guidance(input), nil
}

// opsSetup is the first-run checklist while the caller's fleet has no screen
// or no screen with content assigned. Studio's guided setup has the same
// stages; once a screen has content, the Overview reports the fleet instead.
func (s *server) opsSetup(ctx context.Context, principal auth.Principal, access authz.ScreenAccess, screens []devices.Screen, now time.Time) (*opsSetup, error) {
	assigned := false
	for _, screen := range screens {
		if screen.NowPlayingName != nil && *screen.NowPlayingName != "" {
			assigned = true
			break
		}
	}
	if len(screens) > 0 && assigned {
		return nil, nil
	}
	content := assigned
	if !content && principal.Can(auth.CapPlaylistRead) && s.playlists != nil {
		ready, err := s.playlists.ListPresentable(ctx, "", 1)
		if err != nil {
			return nil, err
		}
		content = len(ready) > 0 && ready[0].Ready
	}
	if !content && principal.Can(auth.CapLayoutRead) && s.layouts != nil {
		layouts, err := s.layouts.ListPublishedFirst(ctx, "", 1)
		if err != nil {
			return nil, err
		}
		content = len(layouts) > 0 && layouts[0].PublishedRevision != nil
	}
	playing := false
	if len(screens) > 0 {
		health, err := s.fleetHealth(ctx, now, access)
		if err != nil {
			return nil, err
		}
		playing = health.Healthy > 0
	}
	return &opsSetup{Steps: []opsSetupStep{
		{ID: "screen", Complete: len(screens) > 0},
		{ID: "content", Complete: content},
		{ID: "assign", Complete: assigned},
		{ID: "playback", Complete: playing},
	}}, nil
}
