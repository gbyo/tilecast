package httpapi

import (
	"encoding/json"
	"math"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/activityreport"
)

const (
	visitorSessionEvent = "interaction.completed"
	// maximumVisitorSession is the longest that a Layout can allow, plus the
	// time a Player can need to notice the end.
	maximumVisitorSession = 35 * time.Minute
	maximumVisitorActions = 64
	maximumVisitorCount   = 100_000
	visitorReportLimit    = 50
)

type visitorSessionAction struct {
	LayoutID    uuid.UUID `json:"layoutId"`
	PlacementID uuid.UUID `json:"placementId"`
	Count       int64     `json:"count"`
}

// visitorSessionMetadata is all that a visitor session event can store.
// Anything else is dropped, so a Player cannot add a position, the time of a
// tap, or what a visitor entered.
type visitorSessionMetadata struct {
	Pages   int64                  `json:"pages"`
	Actions []visitorSessionAction `json:"actions"`
}

func visitorSessionMetadataOf(metadata map[string]any) visitorSessionMetadata {
	var value visitorSessionMetadata
	encoded, err := json.Marshal(metadata)
	if err != nil || json.Unmarshal(encoded, &value) != nil {
		return visitorSessionMetadata{}
	}
	value.Pages = min(max(value.Pages, 0), maximumVisitorCount)
	counts := map[[2]uuid.UUID]int{}
	actions := []visitorSessionAction{}
	for _, action := range value.Actions {
		if action.Count < 1 || action.LayoutID == uuid.Nil || action.PlacementID == uuid.Nil {
			continue
		}
		key := [2]uuid.UUID{action.LayoutID, action.PlacementID}
		index, known := counts[key]
		if !known {
			if len(actions) == maximumVisitorActions {
				continue
			}
			index = len(actions)
			counts[key] = index
			actions = append(actions, visitorSessionAction{LayoutID: action.LayoutID, PlacementID: action.PlacementID})
		}
		actions[index].Count = min(actions[index].Count+min(action.Count, maximumVisitorCount), maximumVisitorCount)
	}
	value.Actions = actions
	return value
}

// normalizeVisitorSession keeps only the closed fields of the event.
func normalizeVisitorSession(event *playerActivityEventInput) {
	value := visitorSessionMetadataOf(event.Metadata)
	closed := map[string]any{"pages": value.Pages, "actions": value.Actions}
	for _, key := range []string{"observedPlayerFamily", "observedPlayerVersion"} {
		if observed, ok := event.Metadata[key]; ok {
			closed[key] = observed
		}
	}
	event.Metadata = closed
}

// recordVisitorSession stores a visitor session next to proof of play, not in
// it: a page that a visitor opened is not a play.
func recordVisitorSession(r *http.Request, tx pgx.Tx, screenID uuid.UUID, event playerActivityEventInput) error {
	sessionID := event.ActivitySessionID
	if sessionID == "" {
		sessionID = event.ID.String()
	}
	var duration time.Duration
	if event.DurationMS != nil {
		duration = time.Duration(min(*event.DurationMS, maximumVisitorSession.Milliseconds())) * time.Millisecond
	}
	value := visitorSessionMetadataOf(event.Metadata)
	id := uuid.New()
	tag, err := tx.Exec(r.Context(), `
		INSERT INTO visitor_sessions(id,screen_id,group_id,activity_session_id,started_at,ended_at,duration_ms,end_reason,pages,presentation_type,presentation_id)
		VALUES($1,$2,(SELECT screen_group_id FROM screen_group_memberships WHERE screen_id=$2 ORDER BY screen_group_id LIMIT 1),
		       $3,$4,$5,$6,$7,$8,NULLIF($9,''),NULLIF($10,''))
		ON CONFLICT(screen_id,activity_session_id) DO NOTHING`,
		id, screenID, sessionID, event.OccurredAt.Add(-duration), event.OccurredAt, duration.Milliseconds(),
		contractTerminalReason(event), value.Pages, event.PresentationType, event.PresentationID)
	if err != nil || tag.RowsAffected() == 0 {
		return err
	}
	for _, action := range value.Actions {
		if _, err := tx.Exec(r.Context(), `INSERT INTO visitor_session_actions(visitor_session_id,layout_id,placement_id,uses) VALUES($1,$2,$3,$4)`,
			id, action.LayoutID, action.PlacementID, action.Count); err != nil {
			return err
		}
	}
	return nil
}

type visitorActionReport struct {
	LayoutID    uuid.UUID `json:"layoutId"`
	LayoutName  string    `json:"layoutName"`
	PlacementID uuid.UUID `json:"placementId"`
	Label       string    `json:"label"`
	Uses        int64     `json:"uses"`
	Sessions    int64     `json:"sessions"`
}

type visitorScreenReport struct {
	ScreenID          uuid.UUID `json:"screenId"`
	ScreenName        string    `json:"screenName"`
	Sessions          int64     `json:"sessions"`
	AverageDurationMS int64     `json:"averageDurationMs"`
	Actions           int64     `json:"actions"`
}

type visitorReport struct {
	Sessions          int64                 `json:"sessions"`
	AverageDurationMS int64                 `json:"averageDurationMs"`
	AveragePages      float64               `json:"averagePages"`
	Actions           int64                 `json:"actions"`
	TopActions        []visitorActionReport `json:"topActions"`
	Screens           []visitorScreenReport `json:"screens"`
}

func (s *server) activityVisitors(w http.ResponseWriter, r *http.Request) {
	window, err := parseActivityWindow(r)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, "activity_range_invalid", err.Error())
		return
	}
	var filter activityreport.VisitorFilter
	for key, target := range map[string]**uuid.UUID{"screen": &filter.Screen, "group": &filter.Group} {
		value := queryValue(r, key)
		if value == "" {
			continue
		}
		parsed, err := uuid.Parse(value)
		if err != nil {
			writeError(w, http.StatusUnprocessableEntity, "visitor_filter_invalid", "identifier filter is invalid")
			return
		}
		*target = &parsed
	}
	access, ok := s.callerAccess(w, r)
	if !ok {
		return
	}
	filter.Access = &access
	found, err := activityreport.New(s.db).Visitors(r.Context(), filter, window, visitorReportLimit)
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	report := visitorReport{
		Sessions: found.Sessions, AverageDurationMS: found.AverageDurationMS, Actions: found.Actions,
		AveragePages: math.Round(found.AveragePages*10) / 10,
		TopActions:   make([]visitorActionReport, 0, len(found.TopActions)),
		Screens:      make([]visitorScreenReport, 0, len(found.Screens)),
	}
	for _, action := range found.TopActions {
		report.TopActions = append(report.TopActions, visitorActionReport(action))
	}
	for _, screen := range found.Screens {
		report.Screens = append(report.Screens, visitorScreenReport(screen))
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": report})
}
