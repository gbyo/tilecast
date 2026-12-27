package media

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// One failing address of a source with several must not take its live events or
// alerts off the screens while the others refresh.
func TestPartialRefreshKeepsWhatTheFailedAddressShowed(t *testing.T) {
	ctx, pool, userID := setupContributionDB(t)
	service := NewService(pool, nil, Config{SourceFetch: SourceFetchPolicy{AllowPrivateNetworks: true, Timeout: 10 * time.Second, MaximumBytes: 1 << 20, MaximumRedirects: 3, MinimumRefresh: time.Minute, MaximumRefresh: 24 * time.Hour}})
	var down atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if down.Load() && strings.HasSuffix(r.URL.Path, "second") {
			http.Error(w, "unavailable", http.StatusServiceUnavailable)
			return
		}
		switch r.URL.Path {
		case "/index":
			_, _ = fmt.Fprint(w, `<feed xmlns="http://www.w3.org/2005/Atom"><entry><link href="/cap-first"/></entry><entry><link href="/cap-second"/></entry></feed>`)
		case "/ics-first", "/ics-second":
			start := time.Now().UTC().Add(time.Hour).Format("20060102T150405Z")
			w.Header().Set("Content-Type", "text/calendar")
			_, _ = w.Write(calendarFeed(calendarFeedEvent(r.URL.Path[1:], "DTSTART:"+start+"\nDURATION:PT1H\n")))
		default:
			_, _ = w.Write(capMessage("", "Actual", r.URL.Path[1:], "Alert", "", "Severe", "Flood"))
		}
	}))
	defer server.Close()

	for provider, configuration := range map[string]any{
		"calendar":   CalendarConfig{Calendars: []CalendarFeed{{Name: "First", URL: server.URL + "/ics-first"}, {Name: "Second", URL: server.URL + "/ics-second"}}, RefreshIntervalSeconds: 300},
		"cap_alerts": CAPAlertsSourceConfig{URL: server.URL + "/index", FeedMode: "auto", MinimumSeverity: "minor", MaximumAlerts: 20, RefreshIntervalSeconds: 300, StalenessLimitHours: 24},
	} {
		t.Run(provider, func(t *testing.T) {
			down.Store(false)
			raw, err := json.Marshal(configuration)
			if err != nil {
				t.Fatal(err)
			}
			source, err := service.CreateDataSource(ctx, userID, DataSourceInput{Provider: provider, Name: provider, Configuration: raw})
			if err != nil {
				t.Fatal(err)
			}
			worker := NewDataSourceRefreshWorker(service, nil)
			refresh := func(wantStatus string) {
				t.Helper()
				if _, err := pool.Exec(ctx, `UPDATE data_source_refresh_states SET next_refresh_at=CASE WHEN data_source_id=$1 THEN now() ELSE now()+interval '1 day' END`, source.ID); err != nil {
					t.Fatal(err)
				}
				if worked, err := worker.runOne(ctx); err != nil || !worked {
					t.Fatalf("refresh worked=%t err=%v", worked, err)
				}
				var payload, status string
				if err := pool.QueryRow(ctx, `SELECT cached_payload::text,parse_status FROM data_source_refresh_states WHERE data_source_id=$1`, source.ID).Scan(&payload, &status); err != nil {
					t.Fatal(err)
				}
				if status != wantStatus || strings.Count(payload, "-first") == 0 || strings.Count(payload, "-second") == 0 {
					t.Fatalf("status=%s payload=%s", status, payload)
				}
			}
			refresh("success")
			down.Store(true)
			refresh("partial")
			// The kept events survive further failures too.
			refresh("partial")
			down.Store(false)
			refresh("success")
		})
	}
}
