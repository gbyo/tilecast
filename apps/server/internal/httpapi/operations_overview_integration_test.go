package httpapi

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/tilecast/tilecast/apps/server/internal/contenthealth"
	"github.com/tilecast/tilecast/apps/server/internal/oauth"
	"github.com/tilecast/tilecast/apps/server/internal/settings"
)

func overviewRecommendation(t *testing.T, data map[string]any, id string) map[string]any {
	t.Helper()
	for _, raw := range data["recommendations"].([]any) {
		item := raw.(map[string]any)
		if item["id"] == id {
			return item
		}
	}
	return nil
}

func TestOperationsOverviewProjection(t *testing.T) {
	withOperationsHarness(t, func(h *iosHarness, bearer string) {
		ctx := context.Background()
		h.env.server.contentHealthService = contenthealth.NewService(h.env.pool, settings.NewService(h.env.pool, nil, settings.HardLimits{}))
		exec := func(query string, args ...any) {
			t.Helper()
			if _, err := h.env.pool.Exec(ctx, query, args...); err != nil {
				t.Fatal(err)
			}
		}
		var org uuid.UUID
		if err := h.env.pool.QueryRow(ctx, `SELECT id FROM organization_settings`).Scan(&org); err != nil {
			t.Fatal(err)
		}

		// The harness screen is offline with nothing assigned.
		fleet := h.do(http.MethodGet, "/api/v1/operations/fleet", nil, withBearer(bearer))
		if fleet.status != http.StatusOK {
			t.Fatalf("fleet: %d %v", fleet.status, fleet.body)
		}
		recap, ok := fleet.data()["recap"].(map[string]any)
		if !ok || recap["kind"] != "singleScreen" || recap["online"].(float64) != 0 || recap["total"].(float64) != 1 {
			t.Fatalf("recap = %v", fleet.data()["recap"])
		}
		if attention := recap["attention"].(map[string]any); attention["kind"] != "exact" || attention["count"].(float64) != 1 {
			t.Fatalf("recap attention = %v", attention)
		}

		overview := h.do(http.MethodGet, "/api/v1/operations/overview", nil, withBearer(bearer))
		if overview.status != http.StatusOK {
			t.Fatalf("overview: %d %v", overview.status, overview.body)
		}
		data := overview.data()
		if data["accountId"] != h.userID.String() {
			t.Fatalf("accountId = %v, want %s", data["accountId"], h.userID)
		}
		presentations := data["presentations"].([]any)
		if len(presentations) != 1 {
			t.Fatalf("presentations = %v", presentations)
		}
		if pair := presentations[0].(map[string]any); pair["id"] != "add_screen" || pair["available"] != true || pair["path"] != "/__native/modal/add-screen" {
			t.Fatalf("add_screen = %v", pair)
		}
		// The test server speaks plain HTTP to an Owner who can manage the
		// system, and the only screen has nothing assigned.
		if overviewRecommendation(t, data, "https") == nil {
			t.Fatalf("missing https recommendation: %v", data["recommendations"])
		}
		unassigned := overviewRecommendation(t, data, "unassigned")
		if unassigned == nil || unassigned["subject"] != h.env.screenID.String() || unassigned["studioPath"] != "/screens/"+h.env.screenID.String() {
			t.Fatalf("unassigned = %v", unassigned)
		}
		setup, ok := data["setup"].(map[string]any)
		if !ok {
			t.Fatalf("setup must be present while nothing is assigned: %v", data)
		}
		steps := map[string]bool{}
		for _, raw := range setup["steps"].([]any) {
			step := raw.(map[string]any)
			steps[step["id"].(string)] = step["complete"].(bool)
		}
		if !steps["screen"] || steps["assign"] || steps["playback"] {
			t.Fatalf("setup steps = %v", steps)
		}
		upcoming, ok := data["upcoming"].(map[string]any)
		if !ok || len(upcoming["items"].([]any)) != 0 {
			t.Fatalf("upcoming = %v", data["upcoming"])
		}

		// A schedule that starts in two hours, content on the screen, and a
		// Takeover reaching it.
		playlist, schedule, takeover := uuid.New(), uuid.New(), uuid.New()
		exec(`INSERT INTO playlists(id,organization_id,name,revision) VALUES($1,$2,'Lunch loop',1)`, playlist, org)
		exec(`INSERT INTO screen_playlist_assignments(id,screen_id,playlist_id) VALUES($1,$2,$3)`, uuid.New(), h.env.screenID, playlist)
		future := time.Now().UTC().Add(2 * time.Hour).Truncate(time.Second)
		exec(`INSERT INTO schedules(id,organization_id,name,playlist_id,type,timezone,one_time_start,one_time_end) VALUES($1,$2,'Lunch',$3,'one_time','UTC',$4,$5)`, schedule, org, playlist, future, future.Add(time.Hour))
		exec(`INSERT INTO schedule_targets(schedule_id,target_type,screen_id) VALUES($1,'screen',$2)`, schedule, h.env.screenID)
		exec(`INSERT INTO takeovers(id,organization_id,name,class,playlist_id,status,activated_at,expires_at) VALUES($1,$2,'Drill','operator',$3,'active',now()-interval '1 minute',now()+interval '1 hour')`, takeover, org, playlist)
		exec(`INSERT INTO takeover_screen_states(takeover_id,screen_id,manifest_version,state) VALUES($1,$2,1,'pending')`, takeover, h.env.screenID)

		data = h.do(http.MethodGet, "/api/v1/operations/overview", nil, withBearer(bearer)).data()
		if _, ok := data["setup"]; ok {
			t.Fatalf("setup must leave once a screen has content: %v", data["setup"])
		}
		items := data["upcoming"].(map[string]any)["items"].([]any)
		if len(items) != 2 {
			t.Fatalf("upcoming items = %v", items)
		}
		first := items[0].(map[string]any)
		if first["scheduleId"] != schedule.String() || first["kind"] != "starts" || first["contentName"] != "Lunch loop" || first["targetCount"].(float64) != 1 {
			t.Fatalf("first change = %v", first)
		}
		overrides := data["overrides"].([]any)
		if len(overrides) != 1 || data["overridesTotal"].(float64) != 1 {
			t.Fatalf("overrides = %v", overrides)
		}
		if item := overrides[0].(map[string]any); item["kind"] != "takeover" || item["class"] != "operator" || item["screens"].(float64) != 1 {
			t.Fatalf("takeover = %v", item)
		}
	})
}

func TestOperationsOverviewFollowsScreenScope(t *testing.T) {
	withOperationsHarness(t, func(h *iosHarness, _ string) {
		ctx := context.Background()
		inScope, outOfScope, scoped := scopedActivityFixture(t, h.env)
		if _, err := h.env.pool.Exec(ctx, `UPDATE users SET role='viewer' WHERE id=$1`, scoped.User.ID); err != nil {
			t.Fatal(err)
		}
		token, _, err := oauth.NewService(h.env.pool).CreatePAT(ctx, scoped.User.ID, "overview-reader", []string{"read"}, 30)
		if err != nil {
			t.Fatal(err)
		}
		var org uuid.UUID
		if err := h.env.pool.QueryRow(ctx, `SELECT id FROM organization_settings`).Scan(&org); err != nil {
			t.Fatal(err)
		}
		// A Takeover that reaches only the screen outside the viewer's scope.
		playlist, takeover := uuid.New(), uuid.New()
		for _, query := range []string{
			`INSERT INTO playlists(id,organization_id,name,revision) VALUES('` + playlist.String() + `','` + org.String() + `','Hidden',1)`,
			`INSERT INTO takeovers(id,organization_id,name,class,playlist_id,status,activated_at,expires_at) VALUES('` + takeover.String() + `','` + org.String() + `','Drill','operator','` + playlist.String() + `','active',now(),now()+interval '1 hour')`,
			`INSERT INTO takeover_screen_states(takeover_id,screen_id,manifest_version,state) VALUES('` + takeover.String() + `','` + outOfScope.String() + `',1,'pending')`,
		} {
			if _, err := h.env.pool.Exec(ctx, query); err != nil {
				t.Fatal(err)
			}
		}

		response := h.do(http.MethodGet, "/api/v1/operations/overview", nil, withBearer(token))
		if response.status != http.StatusOK {
			t.Fatalf("overview: %d %v", response.status, response.body)
		}
		data := response.data()
		if data["accountId"] != scoped.User.ID.String() {
			t.Fatalf("accountId = %v", data["accountId"])
		}
		if overrides := data["overrides"].([]any); len(overrides) != 0 {
			t.Fatalf("a Takeover outside the scope leaked: %v", overrides)
		}
		// A viewer cannot pair, assign, or manage the system, so the pairing
		// presentation is refused and no recommendation needs those rights.
		pair := data["presentations"].([]any)[0].(map[string]any)
		if pair["available"] != false || pair["reason"] != "permission_denied" {
			t.Fatalf("add_screen = %v", pair)
		}
		for _, id := range []string{"https", "unassigned", "legacy", "groups", "updates", "backups"} {
			if item := overviewRecommendation(t, data, id); item != nil {
				t.Fatalf("viewer got %s: %v", id, item)
			}
		}
		// The fleet recap counts only the screen in scope.
		recap := h.do(http.MethodGet, "/api/v1/operations/fleet", nil, withBearer(token)).data()["recap"].(map[string]any)
		if recap["total"].(float64) != 1 {
			t.Fatalf("scoped recap = %v (in scope %s)", recap, inScope)
		}
	})
}
