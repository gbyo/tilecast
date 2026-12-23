package activityreport

import (
	"context"
	"fmt"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/authz"
)

// VisitorFilter narrows visitor sessions. Empty members do not filter.
type VisitorFilter struct {
	Screen *uuid.UUID
	Group  *uuid.UUID
	// Access narrows the sessions to screens within an account's screen
	// access. Nil reads the whole installation.
	Access *authz.ScreenAccess
}

// VisitorReport is how interactive screens were used. It counts sessions and
// actions. One person can start many sessions, and several can share one, so
// neither is a number of people.
type VisitorReport struct {
	Sessions          int64
	AverageDurationMS int64
	// AveragePages includes the start page.
	AveragePages float64
	// Actions is how often visitors used an action, on any page.
	Actions    int64
	TopActions []VisitorAction
	Screens    []VisitorScreen
}

// VisitorAction is one tap action of a Layout.
type VisitorAction struct {
	LayoutID    uuid.UUID
	LayoutName  string
	PlacementID uuid.UUID
	// Label is what the published Layout calls the action now. It is empty
	// when the Layout does not have the action any more.
	Label string
	Uses  int64
	// Sessions is in how many sessions a visitor used the action.
	Sessions int64
}

// VisitorScreen is the use of one screen.
type VisitorScreen struct {
	ScreenID          uuid.UUID
	ScreenName        string
	Sessions          int64
	AverageDurationMS int64
	Actions           int64
}

// Visitors reports the sessions that started in the window, with at most
// limit actions and limit screens, most used first.
func (r *Reports) Visitors(ctx context.Context, filter VisitorFilter, window Window, limit int) (VisitorReport, error) {
	report := VisitorReport{TopActions: []VisitorAction{}, Screens: []VisitorScreen{}}
	clauses := []string{"v.started_at >= $1", "v.started_at < $2", "s.enabled = TRUE", "s.deleted_at IS NULL", "s.archived_at IS NULL"}
	args := []any{window.From, window.To}
	add := func(expression string, value any) {
		args = append(args, value)
		clauses = append(clauses, fmt.Sprintf(expression, len(args)))
	}
	if filter.Access != nil && !filter.Access.All {
		args = append(args, filter.Access.UserID)
		clauses = append(clauses, filter.Access.ScreenSQL("s", "$"+strconv.Itoa(len(args))))
	}
	if filter.Screen != nil {
		add("v.screen_id = $%d", *filter.Screen)
	}
	if filter.Group != nil {
		add("v.group_id = $%d", *filter.Group)
	}
	selected := `WITH selected AS (
		SELECT v.id,v.screen_id,s.name AS screen_name,v.duration_ms,v.pages
		FROM visitor_sessions v JOIN screens s ON s.id=v.screen_id
		WHERE ` + strings.Join(clauses, " AND ") + `), used AS (
		SELECT selected.id,selected.screen_id,a.layout_id,a.placement_id,a.uses
		FROM selected JOIN visitor_session_actions a ON a.visitor_session_id=selected.id) `
	if err := r.db.QueryRow(ctx, selected+`
		SELECT count(*),COALESCE(avg(duration_ms),0)::bigint,COALESCE(avg(pages),0)::float8,
		       (SELECT COALESCE(sum(uses),0)::bigint FROM used)
		FROM selected`, args...).
		Scan(&report.Sessions, &report.AverageDurationMS, &report.AveragePages, &report.Actions); err != nil {
		return report, err
	}
	if report.Sessions == 0 {
		return report, nil
	}
	args = append(args, limit)
	last := "$" + strconv.Itoa(len(args))
	actions, err := r.db.Query(ctx, selected+`, top AS (
			SELECT layout_id,placement_id,sum(uses)::bigint AS uses,count(*) AS sessions
			FROM used GROUP BY layout_id,placement_id
			ORDER BY uses DESC,layout_id,placement_id LIMIT `+last+`)
		SELECT top.layout_id,COALESCE(l.name,''),top.placement_id,COALESCE(placement.label,''),top.uses,top.sessions
		FROM top
		LEFT JOIN layouts l ON l.id=top.layout_id AND l.deleted_at IS NULL
		LEFT JOIN layout_revisions published ON published.id=l.published_revision_id
		LEFT JOIN LATERAL (
			SELECT COALESCE(item->'interaction'->>'label',item->'widgetInput'->>'label') AS label
			FROM jsonb_array_elements(published.document->'placements') item
			WHERE item->>'id'=top.placement_id::text LIMIT 1) placement ON TRUE
		ORDER BY top.uses DESC,top.layout_id,top.placement_id`, args...)
	if err != nil {
		return report, err
	}
	defer actions.Close()
	for actions.Next() {
		var item VisitorAction
		if err := actions.Scan(&item.LayoutID, &item.LayoutName, &item.PlacementID, &item.Label, &item.Uses, &item.Sessions); err != nil {
			return report, err
		}
		report.TopActions = append(report.TopActions, item)
	}
	if err := actions.Err(); err != nil {
		return report, err
	}
	screens, err := r.db.Query(ctx, selected+`
		SELECT selected.screen_id,selected.screen_name,count(*) AS sessions,avg(duration_ms)::bigint,
		       COALESCE((SELECT sum(uses) FROM used WHERE used.screen_id=selected.screen_id),0)::bigint
		FROM selected GROUP BY selected.screen_id,selected.screen_name
		ORDER BY sessions DESC,selected.screen_name,selected.screen_id LIMIT `+last, args...)
	if err != nil {
		return report, err
	}
	defer screens.Close()
	for screens.Next() {
		var item VisitorScreen
		if err := screens.Scan(&item.ScreenID, &item.ScreenName, &item.Sessions, &item.AverageDurationMS, &item.Actions); err != nil {
			return report, err
		}
		report.Screens = append(report.Screens, item)
	}
	return report, screens.Err()
}
