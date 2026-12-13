package httpapi

import (
	"net/http"
	"time"

	"github.com/tilecast/tilecast/apps/server/internal/authz"
)

type incidentAnalytics struct {
	Range struct {
		From time.Time `json:"from"`
		To   time.Time `json:"to"`
	} `json:"range"`

	// Active is measured now; the counts below are measured over the range.
	Active   int64 `json:"activeIncidents"`
	Opened   int64 `json:"incidentsOpened"`
	Resolved int64 `json:"incidentsResolved"`

	// Null rather than zero when nothing recovered in the range: zero would
	// read as "recovery is instant", which is the opposite of no data.
	MeanTimeToRecoverSeconds   *float64 `json:"meanTimeToRecoverSeconds"`
	MedianTimeToRecoverSeconds *float64 `json:"medianTimeToRecoverSeconds"`
	LongestIncidentSeconds     *float64 `json:"longestIncidentSeconds"`
	LongestIncidentTitle       string   `json:"longestIncidentTitle,omitempty"`

	AutomaticRecoveries int64 `json:"automaticRecoveries"`
	ManualRecoveries    int64 `json:"manualRecoveries"`

	Recurring  []incidentRecurrence `json:"recurring"`
	ByScreen   []incidentBreakdown  `json:"byScreen"`
	ByLocation []incidentBreakdown  `json:"byLocation"`
	ByModel    []incidentBreakdown  `json:"byDeviceModel"`
	ByVersion  []incidentBreakdown  `json:"byPlayerVersion"`
	ByFailure  []incidentBreakdown  `json:"byFailureCode"`
	ByType     []incidentBreakdown  `json:"byType"`
}

type incidentBreakdown struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Count int64  `json:"count"`
}

type incidentRecurrence struct {
	ScreenID     string `json:"screenId,omitempty"`
	ScreenName   string `json:"screenName"`
	IncidentType string `json:"incidentType"`
	// Separate counts: five short outages and one outage reported five times
	// are different problems, and collapsing them would hide which it is.
	Incidents   int64 `json:"incidents"`
	Occurrences int64 `json:"occurrences"`
}

// Recovery duration is measured to whichever came first: the condition ending
// on its own, or a person closing it. Using resolved_at alone would blame the
// operator's response time on the fleet. $3 holds the caller's account id
// for the screen access predicate.
func incidentRecoveryDurationSQL(access authz.ScreenAccess) string {
	return `
	SELECT EXTRACT(EPOCH FROM (LEAST(COALESCE(i.recovered_at,i.resolved_at),COALESCE(i.resolved_at,i.recovered_at)) - i.opened_at))::float8
	FROM incidents i
	WHERE i.opened_at < $2 AND COALESCE(i.recovered_at,i.resolved_at) >= $1
	  AND COALESCE(i.recovered_at,i.resolved_at) IS NOT NULL
	  AND COALESCE(i.recovered_at,i.resolved_at) > i.opened_at
	  AND i.status <> 'ignored' AND ` + access.IncidentSQL("i", "$3")
}

func (s *server) incidentAnalytics(w http.ResponseWriter, r *http.Request) {
	window, err := parseActivityWindow(r)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, "activity_range_invalid", err.Error())
		return
	}
	if err := s.syncOfflineIncidents(r.Context()); err != nil {
		s.internalError(w, r, err)
		return
	}
	access, ok := s.callerAccess(w, r)
	if !ok {
		return
	}
	// Every query below reads $3 as the caller's account id. The predicate
	// is constant for whole-fleet access.
	scope := access.IncidentSQL("i", "$3")
	var data incidentAnalytics
	data.Range.From, data.Range.To = window.From, window.To
	data.Recurring = []incidentRecurrence{}
	for _, list := range []*[]incidentBreakdown{
		&data.ByScreen, &data.ByLocation, &data.ByModel, &data.ByVersion, &data.ByFailure, &data.ByType,
	} {
		*list = []incidentBreakdown{}
	}

	if err := s.db.QueryRow(r.Context(), `
		SELECT
			count(*) FILTER (WHERE status IN('open','acknowledged')),
			count(*) FILTER (WHERE opened_at>=$1 AND opened_at<$2),
			count(*) FILTER (WHERE resolved_at>=$1 AND resolved_at<$2),
			count(*) FILTER (WHERE recovery_mode='automatic' AND COALESCE(recovered_at,resolved_at)>=$1 AND COALESCE(recovered_at,resolved_at)<$2),
			count(*) FILTER (WHERE recovery_mode='manual' AND COALESCE(recovered_at,resolved_at)>=$1 AND COALESCE(recovered_at,resolved_at)<$2)
		FROM incidents i WHERE `+scope, window.From, window.To, access.UserID).Scan(
		&data.Active, &data.Opened, &data.Resolved, &data.AutomaticRecoveries, &data.ManualRecoveries,
	); err != nil {
		s.internalError(w, r, err)
		return
	}

	// Mean and median together, because one long outage skews the mean and the
	// pair tells an operator whether the typical case matches the average.
	if err := s.db.QueryRow(r.Context(), `
		SELECT avg(seconds),percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds),max(seconds)
		FROM (`+incidentRecoveryDurationSQL(access)+`) AS durations(seconds)`,
		window.From, window.To, access.UserID).Scan(
		&data.MeanTimeToRecoverSeconds, &data.MedianTimeToRecoverSeconds, &data.LongestIncidentSeconds,
	); err != nil {
		s.internalError(w, r, err)
		return
	}
	_ = s.db.QueryRow(r.Context(), `
		SELECT i.title FROM incidents i
		WHERE i.opened_at < $2 AND COALESCE(i.recovered_at,i.resolved_at) >= $1
		  AND COALESCE(i.recovered_at,i.resolved_at) IS NOT NULL AND i.status <> 'ignored' AND `+scope+`
		ORDER BY COALESCE(i.recovered_at,i.resolved_at) - i.opened_at DESC LIMIT 1`,
		window.From, window.To, access.UserID).Scan(&data.LongestIncidentTitle)

	recurringRows, err := s.db.Query(r.Context(), `
		SELECT COALESCE(i.primary_screen_id::text,''),COALESCE(s.name,'Unknown screen'),i.incident_type,
		       count(*),sum(i.occurrence_count)
		FROM incidents i LEFT JOIN screens s ON s.id=i.primary_screen_id
		WHERE i.opened_at>=$1 AND i.opened_at<$2 AND i.status<>'ignored' AND `+scope+`
		GROUP BY 1,2,3 HAVING count(*)>1 OR sum(i.occurrence_count)>2
		ORDER BY count(*) DESC,sum(i.occurrence_count) DESC LIMIT 20`, window.From, window.To, access.UserID)
	if err == nil {
		defer recurringRows.Close()
		for recurringRows.Next() {
			var item incidentRecurrence
			if recurringRows.Scan(&item.ScreenID, &item.ScreenName, &item.IncidentType, &item.Incidents, &item.Occurrences) == nil {
				data.Recurring = append(data.Recurring, item)
			}
		}
	}

	// The location join below shows only locations the account may see, so a
	// scoped account groups by the joined id and a hidden location falls into
	// the empty bucket. Whole-fleet access hides nothing and groups by the id
	// the incident stored, which outlives a deleted location: its incidents
	// stay apart from those that never had a location.
	locationKey := "COALESCE(l.id::text,'')"
	locationLabel := "COALESCE(l.name,'No location')"
	if access.All {
		locationKey = "COALESCE(i.location_id::text,'')"
		// A deleted location gets its own label, with the start of its id so
		// two deleted locations stay apart, instead of reading as no location.
		locationLabel = "CASE WHEN l.id IS NOT NULL THEN l.name WHEN i.location_id IS NULL THEN 'No location' ELSE 'Deleted location ' || left(i.location_id::text,8) END"
	}
	breakdowns := []struct {
		target *[]incidentBreakdown
		key    string
		label  string
	}{
		{&data.ByScreen, "COALESCE(i.primary_screen_id::text,'')", "COALESCE(s.name,'Unknown screen')"},
		{&data.ByLocation, locationKey, locationLabel},
		{&data.ByModel, "i.device_model", "COALESCE(NULLIF(i.device_model,''),'Unknown model')"},
		{&data.ByVersion, "i.player_version", "COALESCE(NULLIF(i.player_version,''),'Unknown version')"},
		{&data.ByFailure, "i.failure_code", "COALESCE(NULLIF(i.failure_code,''),'No failure code')"},
		{&data.ByType, "i.incident_type", "i.incident_type"},
	}
	for _, breakdown := range breakdowns {
		rows, err := s.db.Query(r.Context(), `
			SELECT `+breakdown.key+`,`+breakdown.label+`,count(*)
			FROM incidents i
			LEFT JOIN screens s ON s.id=i.primary_screen_id
			LEFT JOIN locations l ON l.id=i.location_id AND `+access.LocationVisibleSQL("l", "$3")+`
			WHERE i.opened_at>=$1 AND i.opened_at<$2 AND i.status<>'ignored' AND `+scope+`
			GROUP BY 1,2 ORDER BY 3 DESC,2 LIMIT 20`, window.From, window.To, access.UserID)
		if err != nil {
			continue
		}
		for rows.Next() {
			var item incidentBreakdown
			if rows.Scan(&item.Key, &item.Label, &item.Count) == nil {
				*breakdown.target = append(*breakdown.target, item)
			}
		}
		rows.Close()
	}

	writeJSON(w, http.StatusOK, map[string]any{"data": data})
}
