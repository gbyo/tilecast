package httpapi

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
)

// scopedActivityFixture adds a second operational screen beside the
// environment's screen and a scoped editor whose location grant covers only
// the first screen, plus a failed playback session on the out-of-scope one.
func scopedActivityFixture(t *testing.T, env activityTestEnvironment) (inScope, outOfScope uuid.UUID, scoped auth.Session) {
	t.Helper()
	ctx := context.Background()
	inScope = env.screenID
	outOfScope = uuid.New()
	var org uuid.UUID
	if err := env.pool.QueryRow(ctx, `SELECT id FROM organization_settings`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(ctx, `INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone) VALUES($1,$2,$3,'Lobby Kiosk','android-tv','Test','TV','14','1.0',1920,1080,1,'en-US','America/New_York')`, outOfScope, org, uuid.NewString()); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(ctx, `INSERT INTO device_credentials(id,screen_id,public_id,secret_hash) VALUES($1,$2,$3,'\x00'::bytea)`, uuid.New(), outOfScope, uuid.NewString()); err != nil {
		t.Fatal(err)
	}
	locationID := uuid.New()
	if _, err := env.pool.Exec(ctx, `INSERT INTO locations(id,organization_id,name) VALUES($1,$2,'Main Building')`, locationID, org); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(ctx, `UPDATE screens SET location_id=$1 WHERE id=$2`, locationID, inScope); err != nil {
		t.Fatal(err)
	}
	scopedID := uuid.New()
	if _, err := env.pool.Exec(ctx, `INSERT INTO users(id,name,username,password_hash,role,active) VALUES($1,'Scoped Editor','scoped-editor','unused-test-hash','editor',TRUE)`, scopedID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(ctx, `WITH policy AS (INSERT INTO user_screen_access(user_id,mode) VALUES($1,'restricted') ON CONFLICT (user_id) DO UPDATE SET mode='restricted') INSERT INTO user_screen_scopes(user_id,scope_type,scope_id) VALUES($1,'location',$2)`, scopedID, locationID); err != nil {
		t.Fatal(err)
	}
	start := time.Now().UTC().Add(-10 * time.Minute).Truncate(time.Second)
	if _, err := env.pool.Exec(ctx, `
		INSERT INTO playback_sessions(id,screen_id,activity_session_id,started_at,ended_at,actual_duration_ms,result,session_type,terminal_reason)
		VALUES($1,$2,$3,$4,$5,$6,'failed','presentation','renderer_failure')`,
		uuid.New(), outOfScope, "out-of-scope-failure", start, start.Add(time.Minute), (time.Minute).Milliseconds()); err != nil {
		t.Fatal(err)
	}
	scoped = auth.Session{User: auth.User{ID: scopedID, Name: "Scoped Editor", Username: "scoped-editor", Role: "editor", Active: true}}
	return inScope, outOfScope, scoped
}

func TestActivityOverviewRespectsScreenScope(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		_, _, scoped := scopedActivityFixture(t, env)

		overview := func(session auth.Session) activityOverviewData {
			t.Helper()
			request := httptest.NewRequest(http.MethodGet, "/api/v1/activity/overview?range=24h", nil)
			request = requestWithTestPrincipal(request, session)
			response := httptest.NewRecorder()
			env.server.activityOverview(response, request)
			if response.Code != http.StatusOK {
				t.Fatalf("overview status=%d body=%s", response.Code, response.Body.String())
			}
			var envelope struct {
				Data activityOverviewData `json:"data"`
			}
			if err := json.Unmarshal(response.Body.Bytes(), &envelope); err != nil {
				t.Fatal(err)
			}
			return envelope.Data
		}

		owner := overview(env.owner)
		if owner.Fleet.Measured != 2 {
			t.Fatalf("owner fleet measured=%d, want both screens", owner.Fleet.Measured)
		}
		if owner.Cards.PlaybackFailures != 1 {
			t.Fatalf("owner playback failures=%d, want the out-of-scope failure", owner.Cards.PlaybackFailures)
		}
		narrowed := overview(scoped)
		if narrowed.Fleet.Measured != 1 {
			t.Fatalf("scoped fleet measured=%d, want only the in-scope screen", narrowed.Fleet.Measured)
		}
		if narrowed.Cards.PlaybackFailures != 0 {
			t.Fatalf("scoped playback failures=%d, want the out-of-scope failure excluded", narrowed.Cards.PlaybackFailures)
		}
	})
}

func TestScreenActivityRequiresScope(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		inScope, outOfScope, scoped := scopedActivityFixture(t, env)

		get := func(session auth.Session, id uuid.UUID) *httptest.ResponseRecorder {
			t.Helper()
			request := httptest.NewRequest(http.MethodGet, "/api/v1/activity/screens/"+id.String(), nil)
			request = requestWithTestPrincipal(request, session)
			response := httptest.NewRecorder()
			route := activityDispatchRoute{contractPath: "/api/v1/activity/screens/{id}", capability: auth.CapActivityRead, screen: true}
			env.server.activityScreenGuard(route, http.HandlerFunc(env.server.screenActivity)).ServeHTTP(response, request)
			return response
		}

		if response := get(scoped, outOfScope); response.Code != http.StatusNotFound {
			t.Fatalf("out-of-scope screen status=%d body=%s, want 404", response.Code, response.Body.String())
		} else if body := response.Body.String(); !strings.Contains(body, "screen_not_found") {
			t.Fatalf("out-of-scope screen body=%s, want screen_not_found", body)
		}
		if response := get(scoped, inScope); response.Code != http.StatusOK {
			t.Fatalf("in-scope screen status=%d body=%s, want 200", response.Code, response.Body.String())
		}
		if response := get(env.owner, outOfScope); response.Code != http.StatusOK {
			t.Fatalf("owner out-of-scope screen status=%d body=%s, want 200", response.Code, response.Body.String())
		}
	})
}

func TestScreenTimelineRequiresScope(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		inScope, outOfScope, scoped := scopedActivityFixture(t, env)

		get := func(session auth.Session, id uuid.UUID) *httptest.ResponseRecorder {
			t.Helper()
			request := httptest.NewRequest(http.MethodGet, "/api/v1/activity/screens/"+id.String()+"/timeline?range=24h", nil)
			request = requestWithTestPrincipal(request, session)
			response := httptest.NewRecorder()
			route := activityDispatchRoute{contractPath: "/api/v1/activity/screens/{id}/timeline", capability: auth.CapActivityRead, screen: true}
			env.server.activityScreenGuard(route, http.HandlerFunc(env.server.screenTimeline)).ServeHTTP(response, request)
			return response
		}

		if response := get(scoped, outOfScope); response.Code != http.StatusNotFound {
			t.Fatalf("out-of-scope timeline status=%d body=%s, want 404", response.Code, response.Body.String())
		}
		if response := get(scoped, inScope); response.Code != http.StatusOK {
			t.Fatalf("in-scope timeline status=%d body=%s, want 200", response.Code, response.Body.String())
		}
	})
}

// scopedAdministrator gives the fixture's scoped account the Administrator
// role, which holds activity.manage, without changing its screen access.
func scopedAdministrator(t *testing.T, env activityTestEnvironment, scoped auth.Session) auth.Session {
	t.Helper()
	if _, err := env.pool.Exec(context.Background(), `UPDATE users SET role=$2 WHERE id=$1`, scoped.User.ID, auth.RoleAdministrator); err != nil {
		t.Fatal(err)
	}
	scoped.User.Role = auth.RoleAdministrator
	return scoped
}

// callScopedActivity runs one Activity handler as session and returns the
// response.
func callScopedActivity(t *testing.T, handler http.HandlerFunc, session auth.Session, method, target string, body []byte) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequest(method, target, bytes.NewReader(body))
	request = requestWithTestPrincipal(request, session)
	response := httptest.NewRecorder()
	handler(response, request)
	return response
}

func decodeActivityData(t *testing.T, response *httptest.ResponseRecorder, target any) {
	t.Helper()
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	envelope := struct {
		Data any `json:"data"`
	}{Data: target}
	if err := json.Unmarshal(response.Body.Bytes(), &envelope); err != nil {
		t.Fatal(err)
	}
}

func insertScopeIncident(t *testing.T, env activityTestEnvironment, screen *uuid.UUID, incidentType, title string) uuid.UUID {
	t.Helper()
	id := uuid.New()
	opened := time.Now().UTC().Add(-30 * time.Minute)
	if _, err := env.pool.Exec(context.Background(), `
		INSERT INTO incidents(id,incident_type,severity,status,title,opened_at,last_seen_at,primary_screen_id,dedupe_key)
		VALUES($1,$2,'error','open',$3,$4,$4,$5,$6)`,
		id, incidentType, title, opened, screen, "scope-test:"+id.String()); err != nil {
		t.Fatal(err)
	}
	return id
}

func TestIncidentsRespectScreenScope(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		inScope, outOfScope, scoped := scopedActivityFixture(t, env)
		scoped = scopedAdministrator(t, env, scoped)
		visible := insertScopeIncident(t, env, &inScope, "playback", "In-scope playback")
		hidden := insertScopeIncident(t, env, &outOfScope, "playback", "Out-of-scope playback")
		unanchored := insertScopeIncident(t, env, nil, "content", "Playlist has nothing to play")

		list := func(session auth.Session) map[uuid.UUID]bool {
			t.Helper()
			var data struct {
				Items []incidentRecord `json:"items"`
			}
			decodeActivityData(t, callScopedActivity(t, env.server.listIncidents, session, http.MethodGet, "/api/v1/activity/incidents?status=all", nil), &data)
			ids := map[uuid.UUID]bool{}
			for _, item := range data.Items {
				ids[item.ID] = true
			}
			return ids
		}
		if owner := list(env.owner); !owner[visible] || !owner[hidden] || !owner[unanchored] {
			t.Fatalf("owner incidents=%v, want all three", owner)
		}
		if narrowed := list(scoped); !narrowed[visible] || narrowed[hidden] || narrowed[unanchored] {
			t.Fatalf("scoped incidents=%v, want only the in-scope incident", narrowed)
		}

		get := func(session auth.Session, id uuid.UUID) *httptest.ResponseRecorder {
			return callScopedActivity(t, env.server.getIncident, session, http.MethodGet, "/api/v1/activity/incidents/"+id.String(), nil)
		}
		for _, id := range []uuid.UUID{hidden, unanchored} {
			if response := get(scoped, id); response.Code != http.StatusNotFound || !strings.Contains(response.Body.String(), "incident_not_found") {
				t.Fatalf("scoped get %s status=%d body=%s, want 404 incident_not_found", id, response.Code, response.Body.String())
			}
		}
		if response := get(scoped, visible); response.Code != http.StatusOK {
			t.Fatalf("scoped get in-scope status=%d body=%s", response.Code, response.Body.String())
		}
		if response := get(env.owner, hidden); response.Code != http.StatusOK {
			t.Fatalf("owner get out-of-scope status=%d body=%s", response.Code, response.Body.String())
		}

		note, _ := json.Marshal(incidentActionInput{Action: "note", Notes: "Checked the cable."})
		patch := func(session auth.Session, id uuid.UUID) *httptest.ResponseRecorder {
			return callScopedActivity(t, env.server.updateIncident, session, http.MethodPatch, "/api/v1/activity/incidents/"+id.String(), note)
		}
		if response := patch(scoped, hidden); response.Code != http.StatusNotFound || !strings.Contains(response.Body.String(), "incident_not_found") {
			t.Fatalf("scoped patch out-of-scope status=%d body=%s, want 404 incident_not_found", response.Code, response.Body.String())
		}
		var actions int
		if err := env.pool.QueryRow(context.Background(), `SELECT count(*) FROM incident_events WHERE incident_id=$1`, hidden).Scan(&actions); err != nil {
			t.Fatal(err)
		}
		if actions != 0 {
			t.Fatalf("refused patch recorded %d incident events", actions)
		}
		if response := patch(scoped, visible); response.Code != http.StatusOK {
			t.Fatalf("scoped patch in-scope status=%d body=%s", response.Code, response.Body.String())
		}

		analytics := func(session auth.Session) map[string]bool {
			t.Helper()
			var data incidentAnalytics
			decodeActivityData(t, callScopedActivity(t, env.server.incidentAnalytics, session, http.MethodGet, "/api/v1/activity/incidents/analytics?range=24h", nil), &data)
			keys := map[string]bool{}
			for _, item := range data.ByScreen {
				keys[item.Key] = true
			}
			return keys
		}
		if owner := analytics(env.owner); !owner[outOfScope.String()] || !owner[""] {
			t.Fatalf("owner analytics screens=%v, want the out-of-scope and unanchored incidents", owner)
		}
		if narrowed := analytics(scoped); !narrowed[inScope.String()] || narrowed[outOfScope.String()] || narrowed[""] {
			t.Fatalf("scoped analytics screens=%v, want only the in-scope screen", narrowed)
		}
	})
}

func TestProofOfPlayRespectsScreenScope(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		inScope, outOfScope, scoped := scopedActivityFixture(t, env)
		scoped = scopedAdministrator(t, env, scoped)
		start := time.Now().UTC().Add(-20 * time.Minute).Truncate(time.Second)
		if _, err := env.pool.Exec(context.Background(), `
			INSERT INTO playback_sessions(id,screen_id,activity_session_id,started_at,ended_at,actual_duration_ms,result,session_type,terminal_reason)
			VALUES($1,$2,'in-scope-play',$3,$4,60000,'completed','presentation','completed_duration')`,
			uuid.New(), inScope, start, start.Add(time.Minute)); err != nil {
			t.Fatal(err)
		}

		listed := func(session auth.Session) map[uuid.UUID]bool {
			t.Helper()
			var data proofOfPlayPage
			decodeActivityData(t, callScopedActivity(t, env.server.listProofOfPlay, session, http.MethodGet, "/api/v1/activity/proof-of-play?range=24h", nil), &data)
			screens := map[uuid.UUID]bool{}
			for _, item := range data.Items {
				screens[item.ScreenID] = true
			}
			return screens
		}
		if owner := listed(env.owner); !owner[inScope] || !owner[outOfScope] {
			t.Fatalf("owner proof screens=%v, want both screens", owner)
		}
		if narrowed := listed(scoped); !narrowed[inScope] || narrowed[outOfScope] {
			t.Fatalf("scoped proof screens=%v, want only the in-scope screen", narrowed)
		}

		var summary struct {
			Items []proofSummaryItem `json:"items"`
		}
		decodeActivityData(t, callScopedActivity(t, env.server.proofOfPlaySummary, scoped, http.MethodGet, "/api/v1/activity/proof-of-play/summary?range=24h&dimension=screen", nil), &summary)
		if len(summary.Items) != 1 || summary.Items[0].Key != inScope.String() {
			t.Fatalf("scoped summary=%+v, want only the in-scope screen", summary.Items)
		}

		export := callScopedActivity(t, env.server.exportProofOfPlay, scoped, http.MethodGet, "/api/v1/activity/proof-of-play/export.csv?range=24h", nil)
		if export.Code != http.StatusOK {
			t.Fatalf("scoped export status=%d body=%s", export.Code, export.Body.String())
		}
		records, err := csv.NewReader(strings.NewReader(export.Body.String())).ReadAll()
		if err != nil {
			t.Fatal(err)
		}
		if len(records) != 2 || records[1][2] != "Cafeteria TV" {
			t.Fatalf("scoped export rows=%v, want the header and the in-scope session", records)
		}
	})
}

func TestActivityReportsRespectScreenScope(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		inScope, outOfScope, scoped := scopedActivityFixture(t, env)
		scoped = scopedAdministrator(t, env, scoped)
		ctx := context.Background()
		now := time.Now().UTC()
		for index, screen := range []uuid.UUID{inScope, outOfScope} {
			if _, err := env.pool.Exec(ctx, `INSERT INTO player_activity_events(id,screen_id,sequence,event_type,category,severity,occurred_at,player_timezone,result) VALUES($1,$2,$3,'player.connected','connectivity','info',$4,'UTC','success')`, uuid.New(), screen, index+1, now.Add(-15*time.Minute)); err != nil {
				t.Fatal(err)
			}
			if _, err := env.pool.Exec(ctx, `INSERT INTO expected_playback_windows(id,screen_id,expected_start,expected_end) VALUES($1,$2,$3,$4)`, uuid.New(), screen, now.Add(-40*time.Minute), now.Add(-30*time.Minute)); err != nil {
				t.Fatal(err)
			}
			if _, err := env.pool.Exec(ctx, `INSERT INTO screen_state_intervals(id,screen_id,state,started_at) VALUES($1,$2,'offline',$3)`, uuid.New(), screen, now.Add(-2*time.Hour)); err != nil {
				t.Fatal(err)
			}
		}

		events := func(session auth.Session) map[uuid.UUID]bool {
			t.Helper()
			var data screenEventPage
			decodeActivityData(t, callScopedActivity(t, env.server.listScreenEvents, session, http.MethodGet, "/api/v1/activity/screen-events?range=24h", nil), &data)
			screens := map[uuid.UUID]bool{}
			for _, item := range data.Items {
				screens[item.ScreenID] = true
			}
			return screens
		}
		if owner := events(env.owner); !owner[inScope] || !owner[outOfScope] {
			t.Fatalf("owner event screens=%v, want both screens", owner)
		}
		if narrowed := events(scoped); !narrowed[inScope] || narrowed[outOfScope] {
			t.Fatalf("scoped event screens=%v, want only the in-scope screen", narrowed)
		}

		compliance := func(session auth.Session) complianceReport {
			t.Helper()
			var data complianceReport
			decodeActivityData(t, callScopedActivity(t, env.server.playbackCompliance, session, http.MethodGet, "/api/v1/activity/compliance?range=24h&dimension=screen", nil), &data)
			return data
		}
		if owner := compliance(env.owner); owner.Windows != 2 {
			t.Fatalf("owner compliance windows=%d, want both screens' windows", owner.Windows)
		}
		narrowed := compliance(scoped)
		if narrowed.Windows != 1 || len(narrowed.Breakdown) != 1 || narrowed.Breakdown[0].Key != inScope.String() {
			t.Fatalf("scoped compliance windows=%d breakdown=%+v, want only the in-scope screen", narrowed.Windows, narrowed.Breakdown)
		}

		uptime := func(session auth.Session) uptimeReport {
			t.Helper()
			var data uptimeReport
			decodeActivityData(t, callScopedActivity(t, env.server.activityUptime, session, http.MethodGet, "/api/v1/activity/uptime?window=24h", nil), &data)
			return data
		}
		if owner := uptime(env.owner); owner.ScreensTracked != 2 {
			t.Fatalf("owner uptime tracked=%d, want both screens", owner.ScreensTracked)
		}
		if scopedUptime := uptime(scoped); scopedUptime.ScreensTracked != 1 {
			t.Fatalf("scoped uptime tracked=%d, want only the in-scope screen", scopedUptime.ScreensTracked)
		}
	})
}

// An incident keeps the location and Display Group its screen had when it opened.
// After the screen moves into a scoped account's reach, the account sees the
// incident but not the names of a location or group outside its reach.
func TestIncidentLabelsRespectScreenScope(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		ctx := context.Background()
		inScope, _, scoped := scopedActivityFixture(t, env)
		scoped = scopedAdministrator(t, env, scoped)
		var org, mainBuilding uuid.UUID
		if err := env.pool.QueryRow(ctx, `SELECT organization_id,location_id FROM screens WHERE id=$1`, inScope).Scan(&org, &mainBuilding); err != nil {
			t.Fatal(err)
		}
		lab, team := uuid.New(), uuid.New()
		if _, err := env.pool.Exec(ctx, `INSERT INTO locations(id,organization_id,name) VALUES($1,$2,'Secret Lab')`, lab, org); err != nil {
			t.Fatal(err)
		}
		if _, err := env.pool.Exec(ctx, `INSERT INTO screen_groups(id,organization_id,name) VALUES($1,$2,'Secret Team')`, team, org); err != nil {
			t.Fatal(err)
		}
		moved := insertScopeIncident(t, env, &inScope, "playback", "Opened before the move")
		current := insertScopeIncident(t, env, &inScope, "playback", "Opened after the move")
		if _, err := env.pool.Exec(ctx, `UPDATE incidents SET location_id=$2,group_id=$3 WHERE id=$1`, moved, lab, team); err != nil {
			t.Fatal(err)
		}
		if _, err := env.pool.Exec(ctx, `UPDATE incidents SET location_id=$2 WHERE id=$1`, current, mainBuilding); err != nil {
			t.Fatal(err)
		}

		list := func(session auth.Session) map[uuid.UUID]incidentRecord {
			t.Helper()
			var data struct {
				Items []incidentRecord `json:"items"`
			}
			decodeActivityData(t, callScopedActivity(t, env.server.listIncidents, session, http.MethodGet, "/api/v1/activity/incidents?status=all", nil), &data)
			items := map[uuid.UUID]incidentRecord{}
			for _, item := range data.Items {
				items[item.ID] = item
			}
			return items
		}
		if owner := list(env.owner)[moved]; owner.LocationName != "Secret Lab" || owner.GroupName != "Secret Team" {
			t.Fatalf("owner sees location %q and group %q", owner.LocationName, owner.GroupName)
		}
		items := list(scoped)
		if item, ok := items[moved]; !ok || item.LocationName != "" || item.GroupName != "" {
			t.Fatalf("scoped list shows location %q and group %q (listed=%v)", item.LocationName, item.GroupName, ok)
		}
		if item := items[current]; item.LocationName != "Main Building" {
			t.Fatalf("scoped list hides its own location: %q", item.LocationName)
		}

		var detail incidentRecord
		decodeActivityData(t, callScopedActivity(t, env.server.getIncident, scoped, http.MethodGet, "/api/v1/activity/incidents/"+moved.String(), nil), &detail)
		if detail.LocationName != "" || detail.GroupName != "" {
			t.Fatalf("scoped detail shows location %q and group %q", detail.LocationName, detail.GroupName)
		}
		note, _ := json.Marshal(incidentActionInput{Action: "note", Notes: "Checked the cable."})
		var updated incidentRecord
		decodeActivityData(t, callScopedActivity(t, env.server.updateIncident, scoped, http.MethodPatch, "/api/v1/activity/incidents/"+moved.String(), note), &updated)
		if updated.LocationName != "" || updated.GroupName != "" {
			t.Fatalf("scoped update shows location %q and group %q", updated.LocationName, updated.GroupName)
		}

		locations := func(session auth.Session) map[string]string {
			t.Helper()
			var data incidentAnalytics
			decodeActivityData(t, callScopedActivity(t, env.server.incidentAnalytics, session, http.MethodGet, "/api/v1/activity/incidents/analytics?range=24h", nil), &data)
			labels := map[string]string{}
			for _, item := range data.ByLocation {
				labels[item.Key] = item.Label
			}
			return labels
		}
		if owner := locations(env.owner); owner[lab.String()] != "Secret Lab" {
			t.Fatalf("owner analytics locations=%v", owner)
		}
		narrowed := locations(scoped)
		for key, label := range narrowed {
			if key == lab.String() || label == "Secret Lab" {
				t.Fatalf("scoped analytics locations=%v name the hidden location", narrowed)
			}
		}
		if narrowed[mainBuilding.String()] != "Main Building" {
			t.Fatalf("scoped analytics locations=%v lost its own location", narrowed)
		}
	})
}

// An incident keeps the location id its screen had, and that id has no
// foreign key, so it outlives the location. A whole-fleet breakdown keeps a
// deleted location's incidents apart from incidents that never had a
// location. A scoped account still cannot tell a hidden location apart.
func TestIncidentAnalyticsKeepsDeletedLocationsApart(t *testing.T) {
	withActivityDatabase(t, func(env activityTestEnvironment) {
		ctx := context.Background()
		inScope, _, scoped := scopedActivityFixture(t, env)
		scoped = scopedAdministrator(t, env, scoped)
		var org uuid.UUID
		if err := env.pool.QueryRow(ctx, `SELECT organization_id FROM screens WHERE id=$1`, inScope).Scan(&org); err != nil {
			t.Fatal(err)
		}
		gone := uuid.New()
		if _, err := env.pool.Exec(ctx, `INSERT INTO locations(id,organization_id,name) VALUES($1,$2,'Building A')`, gone, org); err != nil {
			t.Fatal(err)
		}
		for range 2 {
			id := insertScopeIncident(t, env, &inScope, "playback", "At Building A")
			if _, err := env.pool.Exec(ctx, `UPDATE incidents SET location_id=$2 WHERE id=$1`, id, gone); err != nil {
				t.Fatal(err)
			}
		}
		for range 3 {
			id := insertScopeIncident(t, env, &inScope, "playback", "Never had a location")
			if _, err := env.pool.Exec(ctx, `UPDATE incidents SET location_id=NULL WHERE id=$1`, id); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := env.pool.Exec(ctx, `DELETE FROM locations WHERE id=$1`, gone); err != nil {
			t.Fatal(err)
		}

		counts := func(session auth.Session) (map[string]int, map[string]string) {
			t.Helper()
			var data incidentAnalytics
			decodeActivityData(t, callScopedActivity(t, env.server.incidentAnalytics, session, http.MethodGet, "/api/v1/activity/incidents/analytics?range=24h", nil), &data)
			counts, labels := map[string]int{}, map[string]string{}
			for _, item := range data.ByLocation {
				counts[item.Key] += int(item.Count)
				labels[item.Key] = item.Label
			}
			return counts, labels
		}
		owner, ownerLabels := counts(env.owner)
		if owner[gone.String()] != 2 || owner[""] != 3 {
			t.Fatalf("owner analytics locations=%v, want 2 at the deleted location and 3 with none", owner)
		}
		// Studio shows only labels and counts, so the two buckets need
		// different labels.
		if want := "Deleted location " + gone.String()[:8]; ownerLabels[gone.String()] != want || ownerLabels[""] != "No location" {
			t.Fatalf("owner analytics labels=%v, want %q and \"No location\"", ownerLabels, want)
		}
		narrowed, narrowedLabels := counts(scoped)
		if narrowed[gone.String()] != 0 || narrowed[""] != 5 {
			t.Fatalf("scoped analytics locations=%v, want all 5 in the empty bucket", narrowed)
		}
		if len(narrowedLabels) != 1 || narrowedLabels[""] != "No location" {
			t.Fatalf("scoped analytics labels=%v, want one \"No location\" bucket", narrowedLabels)
		}
	})
}
