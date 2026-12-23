package media

import (
	"encoding/json"
	"testing"
)

// A filter saved after the last good refresh applies to the cached events a
// Player is sent, even while every refresh fails and the cache is kept.
func TestPlayerCalendarProjectionAppliesTheSavedFilterToCachedEvents(t *testing.T) {
	ctx, pool, _ := setupContributionDB(t)
	service := NewService(pool, nil, Config{})
	before := `{"timezone":"UTC","calendars":[{"name":"District","url":"https://example.com/district.ics"}]}`
	id := insertSource(t, ctx, pool, "calendar", before)
	payload := `{"events":[` +
		`{"id":"staff","title":"Staff meeting","calendar":"District","start":"2026-12-14T09:00:00Z","end":"2026-12-14T10:00:00Z"},` +
		`{"id":"fair","title":"Student art fair","calendar":"District","start":"2026-12-15T09:00:00Z","end":"2026-12-15T10:00:00Z"}]}`
	if _, err := pool.Exec(ctx, `INSERT INTO data_source_refresh_states(data_source_id,cache_updated_at,cache_expires_at,cached_payload,using_cached_data,error_code) VALUES($1,now()-interval '1 hour',now()+interval '1 day',$2::jsonb,true,'source_refresh_failed')`, id, payload); err != nil {
		t.Fatal(err)
	}

	after := `{"timezone":"UTC","filterKeyword":"student","calendars":[{"name":"District","url":"https://example.com/district.ics"}]}`
	projected, err := service.PlayerDataSourceConfiguration(ctx, id, "calendar", json.RawMessage(after))
	if err != nil {
		t.Fatal(err)
	}
	var player CalendarPlayerConfig
	if err := json.Unmarshal(projected, &player); err != nil {
		t.Fatal(err)
	}
	if len(player.Data.Events) != 1 || player.Data.Events[0].Title != "Student art fair" {
		t.Fatalf("the saved filter was not applied to the cached events: %s", projected)
	}
	if !player.Data.UsingCachedData {
		t.Fatalf("the projection no longer says it uses cached data: %s", projected)
	}
}
