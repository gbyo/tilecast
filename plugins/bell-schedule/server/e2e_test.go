package server_test

import (
	"encoding/json"
	"net/http"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/pluginharness"
	bellschedule "github.com/tilecast/tilecast/plugins/bell-schedule"
	"github.com/tilecast/tilecast/plugins/bell-schedule/server"
)

const schoolBody = `{"name":"High School","enabled":true,"targetScope":"all","targetIds":[],"timezone":"America/New_York","closedLabel":"No school",
"dayTypes":[{"name":"Regular","weekdays":[1,2,3,4,5]},{"name":"2-hour delay","weekdays":[]}],
"periods":[{"dayType":"Regular","name":"1st Period","kind":"class","start":"08:00","end":"08:50"},
{"dayType":"Regular","name":"2nd Period","kind":"class","start":"08:55","end":"09:45"},
{"dayType":"2-hour delay","name":"1st Period","kind":"class","start":"10:00","end":"10:30"}],
"rotation":[],"rotationDays":[1,2,3,4,5],"calendar":[]}`

type record struct {
	ID     string         `json:"id"`
	Values map[string]any `json:"values"`
}

func published(t *testing.T, h *pluginharness.Harness) []record {
	t.Helper()
	datasets := h.FeedDatasets()
	if len(datasets) != 1 {
		t.Fatalf("datasets = %+v", datasets)
	}
	var payload struct {
		Datasets []struct {
			Records []record `json:"records"`
		} `json:"datasets"`
	}
	if err := json.Unmarshal(h.DataSourcePayload(datasets[0].ID), &payload); err != nil {
		t.Fatal(err)
	}
	records := payload.Datasets[0].Records
	sort.Slice(records, func(i, j int) bool { return records[i].ID < records[j].ID })
	return records
}

func harness(t *testing.T, at time.Time) (*pluginharness.Harness, *pluginharness.SteppedClock, string) {
	t.Helper()
	clock := pluginharness.NewClock(at)
	plugin := bellschedule.New().(*server.Plugin)
	plugin.Now = clock.Now
	h := pluginharness.New(t, plugin, pluginharness.Clock(clock))
	h.Install()
	created := h.Serve("owner", http.MethodPost, "/plugins/bell-schedule/schools", schoolBody)
	if created.Status != http.StatusCreated {
		t.Fatalf("create = %d %v", created.Status, created.Body)
	}
	clock.Advance(3 * time.Second)
	h.RunTimers()
	return h, clock, created.Data()["id"].(string)
}

func TestScheduleReachesTheFeedAndMovesWithTheDate(t *testing.T) {
	// Wednesday, 09:00 in New York.
	h, clock, _ := harness(t, time.Date(2026, 12, 16, 14, 0, 0, 0, time.UTC))
	records := published(t, h)
	// Six school days of two periods and one weekend.
	if len(records) != 14 || records[0].ID != "2026-12-16-01" || records[0].Values["start"] != "2026-12-16T13:00:00Z" {
		t.Fatalf("records = %d %+v", len(records), records[0])
	}
	clock.Advance(24 * time.Hour)
	h.RunTimers()
	if first := published(t, h)[0]; first.ID != "2026-12-17-01" {
		t.Fatalf("after a day the feed starts at %s", first.ID)
	}
}

func TestStaffChangeADay(t *testing.T) {
	h, clock, id := harness(t, time.Date(2026, 12, 16, 11, 0, 0, 0, time.UTC))
	path := "/plugins/bell-schedule/schools/" + id + "/days/2026-12-16"
	clerk := []string{"plugins.use", "plugin.bell_schedule.change_day"}

	if denied := h.ServeWithCapabilities(uuid.New(), []string{"plugins.use"}, http.MethodPut, path, `{"dayType":"2-hour delay"}`); denied.Status != http.StatusForbidden {
		t.Fatalf("without the capability = %d", denied.Status)
	}
	changed := h.ServeWithCapabilities(h.OwnerID, clerk, http.MethodPut, path, `{"dayType":"2-hour delay","label":"Ice"}`)
	if changed.Status != http.StatusOK {
		t.Fatalf("change = %d %v", changed.Status, changed.Body)
	}
	today := changed.Data()["days"].([]any)[0].(map[string]any)
	if today["dayType"] != "2-hour delay" || today["source"] != "change" || today["label"] != "Ice" {
		t.Fatalf("today = %v", today)
	}
	// The change is on screens without waiting for a tick.
	if first := published(t, h)[0]; first.Values["start"] != "2026-12-16T15:00:00Z" || first.Values["dayType"] != "Ice" {
		t.Fatalf("first period = %+v", first)
	}
	if h.AuditCount("bell_schedule.day_changed", id) != 1 {
		t.Error("the change is not in the audit log")
	}

	if closed := h.ServeWithCapabilities(h.OwnerID, clerk, http.MethodPut, path, `{"closed":true,"label":"Snow day"}`); closed.Status != http.StatusOK {
		t.Fatalf("close = %d %v", closed.Status, closed.Body)
	}
	if first := published(t, h)[0]; first.Values["kind"] != "closed" || first.Values["name"] != "Snow day" {
		t.Fatalf("closed day = %+v", first)
	}
	if restored := h.ServeWithCapabilities(h.OwnerID, clerk, http.MethodDelete, path, ""); restored.Status != http.StatusOK {
		t.Fatalf("restore = %d %v", restored.Status, restored.Body)
	}
	if first := published(t, h)[0]; first.Values["name"] != "1st Period" || first.Values["dayType"] != "Regular" {
		t.Fatalf("restored day = %+v", first)
	}

	for body, date := range map[string]string{
		`{"dayType":"Nope"}`: "2026-12-16", `{}`: "2026-12-16", `{"closed":true,"dayType":"Regular"}`: "2026-12-16",
		`{"closed":true}`: "2026-12-15", `{"closed":true,"label":""}`: "2027-12-16",
	} {
		if refused := h.ServeWithCapabilities(h.OwnerID, clerk, http.MethodPut, "/plugins/bell-schedule/schools/"+id+"/days/"+date, body); refused.Status < 400 || refused.Status >= 500 {
			t.Errorf("%s on %s = %d", body, date, refused.Status)
		}
	}
	if missing := h.ServeWithCapabilities(h.OwnerID, clerk, http.MethodPut, "/plugins/bell-schedule/schools/"+uuid.NewString()+"/days/2026-12-16", `{"closed":true}`); missing.Status != http.StatusNotFound {
		t.Errorf("unknown schedule = %d", missing.Status)
	}

	// Yesterday's change is dropped with the next one, and a deleted
	// schedule leaves nothing behind.
	h.ServeWithCapabilities(h.OwnerID, clerk, http.MethodPut, path, `{"closed":true}`)
	clock.Advance(24 * time.Hour)
	h.ServeWithCapabilities(h.OwnerID, clerk, http.MethodPut, "/plugins/bell-schedule/schools/"+id+"/days/2026-12-18", `{"closed":true}`)
	if stored := string(h.KV("changes:" + id)); stored != `{"2026-12-18":{"dayType":""}}` {
		t.Errorf("stored changes = %s", stored)
	}
	if deleted := h.Serve("owner", http.MethodDelete, "/plugins/bell-schedule/schools/"+id, ""); deleted.Status >= 300 {
		t.Fatalf("delete = %d %v", deleted.Status, deleted.Body)
	}
	h.RunTimers()
	if stored := h.KV("changes:" + id); stored != nil {
		t.Errorf("a deleted schedule kept %s", stored)
	}
}

func TestOverviewAndValidation(t *testing.T) {
	h, _, id := harness(t, time.Date(2026, 12, 16, 11, 0, 0, 0, time.UTC))
	overview := h.Serve("viewer", http.MethodGet, "/plugins/bell-schedule/overview", "")
	if overview.Status != http.StatusOK {
		t.Fatalf("overview = %d %v", overview.Status, overview.Body)
	}
	item := overview.Data()["items"].([]any)[0].(map[string]any)
	if item["id"] != id || len(item["days"].([]any)) != 7 {
		t.Fatalf("item = %v", item)
	}
	broken := h.Serve("owner", http.MethodPost, "/plugins/bell-schedule/schools",
		`{"name":"Broken","enabled":true,"timezone":"America/New_York","dayTypes":[{"name":"Regular","weekdays":[1]}],"periods":[{"dayType":"Other","name":"1","kind":"class","start":"08:00","end":"09:00"}],"rotation":[],"rotationDays":[],"calendar":[]}`)
	if broken.Status < 400 || broken.Status >= 500 {
		t.Fatalf("a period without its day type = %d", broken.Status)
	}
}

func TestTheBarFollowsAStaffChange(t *testing.T) {
	// Wednesday, 07:00 in New York.
	h, _, id := harness(t, time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC))
	hall, office := h.Screen("Hall"), h.Screen("Office")
	if states := h.PlayerState(hall); len(states) != 0 {
		t.Fatalf("a schedule without a bar projects %+v", states)
	}
	body := strings.Replace(schoolBody, `"targetScope":"all","targetIds":[]`, `"targetScope":"screens","targetIds":["`+hall.String()+`"],"barEnabled":true,"expectedRevision":1`, 1)
	if saved := h.Serve("owner", http.MethodPut, "/plugins/bell-schedule/schools/"+id, body); saved.Status != http.StatusOK {
		t.Fatalf("save = %d %v", saved.Status, saved.Body)
	}
	firstBell := func() (string, int64, int) {
		t.Helper()
		states := h.PlayerState(hall)
		if len(states) != 1 || states[0].StateType != server.BarState {
			t.Fatalf("states = %+v", states)
		}
		encoded, err := json.Marshal(states[0].State)
		if err != nil {
			t.Fatal(err)
		}
		var bar struct {
			EndsText string    `json:"endsText"`
			Days     [][][]any `json:"days"`
		}
		if err := json.Unmarshal(encoded, &bar); err != nil {
			t.Fatal(err)
		}
		if bar.EndsText != "ends in" {
			t.Fatalf("the bar lost its defaults: %s", encoded)
		}
		return bar.Days[0][0][0].(string), int64(bar.Days[0][0][1].(float64)), len(bar.Days)
	}
	name, start, days := firstBell()
	if name != "1st Period" || start != time.Date(2026, 12, 16, 13, 0, 0, 0, time.UTC).Unix() || days != 6 {
		t.Fatalf("bar = %s %d with %d days", name, start, days)
	}
	if states := h.PlayerState(office); len(states) != 0 {
		t.Fatalf("the bar reached a screen nobody chose: %+v", states)
	}
	hallBefore, officeBefore := h.ManifestVersion(hall), h.ManifestVersion(office)
	path := "/plugins/bell-schedule/schools/" + id + "/days/2026-12-16"
	if changed := h.Serve("owner", http.MethodPut, path, `{"dayType":"2-hour delay"}`); changed.Status != http.StatusOK {
		t.Fatalf("change = %d %v", changed.Status, changed.Body)
	}
	if _, start, _ := firstBell(); start != time.Date(2026, 12, 16, 15, 0, 0, 0, time.UTC).Unix() {
		t.Fatalf("after a delay the first bell is %d", start)
	}
	if h.ManifestVersion(hall) <= hallBefore || h.ManifestVersion(office) != officeBefore {
		t.Fatal("a staff change must refresh the screens of the bar and no others")
	}
}

func TestStaffChangeOnlyTheSchoolsTheyReach(t *testing.T) {
	h, _, id := harness(t, time.Date(2026, 12, 16, 11, 0, 0, 0, time.UTC))
	mine, theirs := h.Screen("Mine"), h.Screen("Theirs")
	clerk := uuid.New()
	for _, statement := range []struct {
		query string
		args  []any
	}{
		{`INSERT INTO users(id,name,username,password_hash,role,active) VALUES($1,'Clerk','clerk','unused','viewer',TRUE)`, []any{clerk}},
		{`INSERT INTO user_screen_access(user_id,mode) VALUES($1,'restricted')`, []any{clerk}},
		{`INSERT INTO user_screen_scopes(user_id,scope_type,scope_id) VALUES($1,'group',$2)`, []any{clerk, h.SyncGroup("Mine", mine)}},
	} {
		if _, err := h.Pool.Exec(h.Ctx, statement.query, statement.args...); err != nil {
			t.Fatal(err)
		}
	}
	change := func() pluginharness.Response {
		t.Helper()
		return h.ServeWithCapabilities(clerk, []string{"plugins.use", "plugin.bell_schedule.change_day"}, http.MethodPut,
			"/plugins/bell-schedule/schools/"+id+"/days/2026-12-16", `{"closed":true}`)
	}
	target := func(screen uuid.UUID, revision string) {
		t.Helper()
		body := strings.Replace(schoolBody, `"targetScope":"all","targetIds":[]`,
			`"targetScope":"screens","targetIds":["`+screen.String()+`"],"expectedRevision":`+revision, 1)
		if saved := h.Serve("owner", http.MethodPut, "/plugins/bell-schedule/schools/"+id, body); saved.Status != http.StatusOK {
			t.Fatalf("save = %d %v", saved.Status, saved.Body)
		}
	}

	// A schedule for every screen, then one for a screen out of reach.
	if refused := change(); refused.Status != http.StatusForbidden || refused.ErrorCode() != "out_of_scope" {
		t.Fatalf("an all-screens school = %d %v", refused.Status, refused.Body)
	}
	target(theirs, "1")
	if refused := change(); refused.Status != http.StatusForbidden {
		t.Fatalf("another school = %d %v", refused.Status, refused.Body)
	}
	if stored := h.KV("changes:" + id); stored != nil {
		t.Fatalf("a refused change was stored: %s", stored)
	}
	// Their own school, without any right to assign screens.
	target(mine, "2")
	if changed := change(); changed.Status != http.StatusOK {
		t.Fatalf("their school = %d %v", changed.Status, changed.Body)
	}
}
