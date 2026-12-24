package server_test

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/tilecast/tilecast/apps/server/pluginharness"
	planningcenter "github.com/tilecast/tilecast/plugins/planning-center"
	"github.com/tilecast/tilecast/plugins/planning-center/server"
)

// Planning Center end to end against a mock on the harness's fake network.
// Nothing here reaches Planning Center.

const (
	host        = "api.planningcenteronline.com"
	accessToken = "pco-mock-access-41ad"
)

type mock struct {
	mu         sync.Mutex
	challenge  string
	down       bool
	requests   []url.Values
	versions   map[string]string
	secondPage string
}

const firstPage = `{"data":[
 {"type":"EventInstance","id":"1","attributes":{"name":"Youth night","starts_at":"2026-11-25T23:00:00Z","ends_at":"2026-11-26T03:00:00Z","published_starts_at":"2026-11-26T00:00:00Z","published_ends_at":"2026-11-26T02:00:00Z","location":"Student Center","church_center_url":"https://example.churchcenter.com/calendar/event/1"},
  "relationships":{"event":{"data":{"type":"Event","id":"e1"}},"tags":{"data":[{"type":"Tag","id":"t1"}]}}},
 {"type":"EventInstance","id":"2","attributes":{"name":"Staff meeting","starts_at":"2026-11-24T15:00:00Z","ends_at":"2026-11-24T16:00:00Z"},
  "relationships":{"event":{"data":{"type":"Event","id":"e2"}},"tags":{"data":[]}}},
 {"type":"EventInstance","id":"3","attributes":{"name":"Hall rental","starts_at":"2026-11-24T18:00:00Z","ends_at":"2026-11-24T20:00:00Z"},
  "relationships":{"event":{"data":{"type":"Event","id":"e3"}}}}],
 "included":[
 {"type":"Event","id":"e1","attributes":{"name":"Youth night","summary":"Grades 6 to 12.","approval_status":"A","visible_in_church_center":true}},
 {"type":"Event","id":"e2","attributes":{"name":"Staff meeting","approval_status":"A","visible_in_church_center":false}},
 {"type":"Event","id":"e3","attributes":{"name":"Hall rental","approval_status":"P","visible_in_church_center":true}},
 {"type":"Tag","id":"t1","attributes":{"name":"Youth"}}],
 "meta":{"next":{"offset":100}}}`

const worship = `{"data":[{"type":"EventInstance","id":"4","attributes":{"name":"Worship","starts_at":"2026-11-29T15:00:00Z","ends_at":"2026-11-29T16:00:00Z"},
 "relationships":{"event":{"data":{"type":"Event","id":"e4"}}}}],
 "included":[{"type":"Event","id":"e4","attributes":{"name":"Worship","approval_status":"A","visible_in_church_center":true}}],"meta":{}}`

func (m *mock) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	m.mu.Lock()
	defer m.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	if r.URL.Path == "/oauth/token" {
		body, _ := io.ReadAll(r.Body)
		form, _ := url.ParseQuery(string(body))
		sum := sha256.Sum256([]byte(form.Get("code_verifier")))
		if form.Get("client_secret") != "church-secret" || base64.RawURLEncoding.EncodeToString(sum[:]) != m.challenge {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		fmt.Fprintf(w, `{"access_token":%q,"token_type":"bearer","expires_in":7200,"refresh_token":"pco-mock-refresh"}`, accessToken)
		return
	}
	if m.down || r.Header.Get("Authorization") != "Bearer "+accessToken || r.Method != http.MethodGet || !strings.HasPrefix(r.UserAgent(), "Tilecast") {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	query := r.URL.Query()
	m.versions[r.URL.Path] = r.Header.Get("X-PCO-API-Version")
	switch r.URL.Path {
	case "/calendar/v2/event_instances":
		m.requests = append(m.requests, query)
		if query.Get("offset") == "100" {
			_, _ = io.WriteString(w, m.secondPage)
			return
		}
		_, _ = io.WriteString(w, firstPage)
	case "/services/v2/service_types":
		_, _ = io.WriteString(w, `{"data":[{"type":"ServiceType","id":"10","attributes":{"name":"Sunday Morning"}},
		 {"type":"ServiceType","id":"11","attributes":{"name":"Rehearsal band"}},
		 {"type":"ServiceType","id":"12","attributes":{"name":"Sunday morning","archived_at":"2020-01-01T00:00:00Z"}}]}`)
	case "/services/v2/service_types/10/plans":
		_, _ = io.WriteString(w, `{"data":[{"type":"Plan","id":"p1","attributes":{"title":null,"series_title":"Hope"},
		  "relationships":{"plan_times":{"data":[{"type":"PlanTime","id":"r"},{"type":"PlanTime","id":"late"},{"type":"PlanTime","id":"early"}]}}}],
		 "included":[{"type":"PlanTime","id":"r","attributes":{"time_type":"rehearsal","starts_at":"2026-11-28T01:00:00Z","ends_at":"2026-11-28T03:00:00Z"}},
		  {"type":"PlanTime","id":"late","attributes":{"time_type":"service","name":"Second","starts_at":"2026-11-29T17:00:00Z","ends_at":"2026-11-29T18:00:00Z"}},
		  {"type":"PlanTime","id":"early","attributes":{"time_type":"service","name":"First","starts_at":"2026-11-29T15:00:00Z","ends_at":"2026-11-29T16:00:00Z"}}]}`)
	default:
		http.NotFound(w, r)
	}
}

func setup(t *testing.T) (*pluginharness.Harness, *pluginharness.SteppedClock, *mock, string) {
	t.Helper()
	planning := &mock{versions: map[string]string{}, secondPage: worship}
	network := pluginharness.NewFakeNetwork(t, host)
	network.Serve(host, planning)
	clock := pluginharness.NewClock(time.Date(2026, 11, 23, 12, 0, 0, 0, time.UTC))
	plugin := planningcenter.New().(*server.Plugin)
	plugin.Now = clock.Now
	h := pluginharness.New(t, plugin, pluginharness.Network(network), pluginharness.Clock(clock))
	h.Install()
	connection := h.CreateConnection("planning_center", "Our church", "church-client", "church-secret")
	if err := h.ConnectOAuth(connection, func(authorization *url.URL) string {
		if authorization.Host != host || authorization.Query().Get("scope") != "calendar services" {
			t.Fatalf("authorization = %s", authorization)
		}
		planning.mu.Lock()
		defer planning.mu.Unlock()
		planning.challenge = authorization.Query().Get("code_challenge")
		return "code"
	}); err != nil {
		t.Fatal(err)
	}
	return h, clock, planning, connection.String()
}

func create(t *testing.T, h *pluginharness.Harness, path, body string) {
	t.Helper()
	if created := h.Serve("owner", http.MethodPost, "/plugins/planning-center/"+path, body); created.Status != http.StatusCreated {
		t.Fatalf("create = %d %v", created.Status, created.Body)
	}
}

func run(h *pluginharness.Harness, clock *pluginharness.SteppedClock, wait time.Duration) {
	clock.Advance(wait)
	h.RunTimers()
	clock.Advance(4 * time.Second)
	h.RunTimers()
}

func ids(t *testing.T, h *pluginharness.Harness, provider string) []string {
	t.Helper()
	for _, dataset := range h.FeedDatasets() {
		if dataset.Provider == provider {
			out := []string{}
			for id := range h.FeedRecords(dataset.ID) {
				out = append(out, id)
			}
			slices.Sort(out)
			return out
		}
	}
	t.Fatalf("no %s dataset", provider)
	return nil
}

func TestEvents(t *testing.T) {
	h, clock, planning, connection := setup(t)
	create(t, h, "calendars", fmt.Sprintf(`{"name":"Lobby","enabled":true,"connection":%q,"daysAhead":30,"publicOnly":true,"sample":false}`, connection))
	run(h, clock, 3*time.Second)
	// The staff meeting is hidden on Church Center, and the rental is not
	// approved. Neither reaches a screen.
	if got := ids(t, h, "planning_center.events"); strings.Join(got, ",") != "1,4" {
		t.Fatalf("events = %v", got)
	}
	dataset := h.FeedDatasets()[0].ID
	youth := h.FeedRecords(dataset)["1"].Effective
	for key, want := range map[string]string{"title": "Youth night", "start": "2026-11-26T00:00:00Z", "category": "Youth",
		"description": "Grades 6 to 12.", "location": "Student Center", "link": "https://example.churchcenter.com/calendar/event/1"} {
		if youth[key] != want {
			t.Errorf("%s = %q, want %q", key, youth[key], want)
		}
	}
	planning.mu.Lock()
	first := planning.requests[0]
	version := planning.versions["/calendar/v2/event_instances"]
	planning.mu.Unlock()
	if first.Get("where[ends_at][gte]") != "2026-11-23T12:00:07Z" || first.Get("filter") != "not_canceled" || first.Get("order") != "starts_at" || version != server.CalendarVersion {
		t.Fatalf("request = %v, version %s", first, version)
	}
	// While Planning Center is away, the last list stays.
	planning.mu.Lock()
	planning.down = true
	planning.mu.Unlock()
	run(h, clock, 11*time.Minute)
	if got := ids(t, h, "planning_center.events"); len(got) != 2 {
		t.Fatalf("events while away = %v", got)
	}
	for _, dump := range []any{h.Manifest(h.Screen("Lobby")), string(h.DataSourcePayload(dataset))} {
		if encoded, _ := json.Marshal(dump); strings.Contains(string(encoded), accessToken) {
			t.Fatal("the token reached a screen")
		}
	}
}

func TestEventsByTagAndInternal(t *testing.T) {
	h, clock, _, connection := setup(t)
	create(t, h, "calendars", fmt.Sprintf(`{"name":"Youth","enabled":true,"connection":%q,"daysAhead":30,"publicOnly":true,"tags":["youth "],"sample":false}`, connection))
	run(h, clock, 3*time.Second)
	if got := ids(t, h, "planning_center.events"); strings.Join(got, ",") != "1" {
		t.Fatalf("tagged events = %v", got)
	}
	create(t, h, "calendars", fmt.Sprintf(`{"name":"Staff room","enabled":true,"connection":%q,"daysAhead":30,"publicOnly":false,"sample":false}`, connection))
	run(h, clock, 11*time.Minute)
	total := 0
	for _, dataset := range h.FeedDatasets() {
		total += dataset.Records
	}
	if total != 4 {
		t.Fatalf("records of both lists = %d, want 1 and 3", total)
	}
}

func TestServices(t *testing.T) {
	h, clock, _, connection := setup(t)
	create(t, h, "services", fmt.Sprintf(`{"name":"Sunday","enabled":true,"connection":%q,"daysAhead":14,"serviceTypes":["sunday morning"],"sample":false}`, connection))
	run(h, clock, 3*time.Second)
	if got := ids(t, h, "planning_center.services"); strings.Join(got, ",") != "early,late" {
		t.Fatalf("services = %v", got)
	}
	early := h.FeedRecords(h.FeedDatasets()[0].ID)["early"].Effective
	if early["title"] != "Hope" || early["name"] != "First" || early["serviceType"] != "Sunday Morning" {
		t.Fatalf("service = %v", early)
	}
}

func TestSampleNeedsNoConnection(t *testing.T) {
	h, clock, planning, _ := setup(t)
	if refused := h.Serve("owner", http.MethodPost, "/plugins/planning-center/calendars", `{"name":"x","enabled":true,"daysAhead":30,"publicOnly":true,"sample":false}`); refused.Status < 400 {
		t.Fatalf("a list without a connection = %d", refused.Status)
	}
	create(t, h, "calendars", `{"name":"Sample","enabled":true,"daysAhead":30,"publicOnly":true,"sample":true}`)
	run(h, clock, 3*time.Second)
	if got := ids(t, h, "planning_center.events"); len(got) != 6 {
		t.Fatalf("sample = %v", got)
	}
	planning.mu.Lock()
	defer planning.mu.Unlock()
	if len(planning.requests) != 0 {
		t.Fatal("the sample read Planning Center")
	}
}

func TestAListThatIsTurnedOffClears(t *testing.T) {
	h, clock, _, connection := setup(t)
	body := fmt.Sprintf(`{"name":"Lobby","enabled":true,"connection":%q,"daysAhead":30,"publicOnly":true,"sample":false}`, connection)
	created := h.Serve("owner", http.MethodPost, "/plugins/planning-center/calendars", body)
	if created.Status != http.StatusCreated {
		t.Fatalf("create = %d %v", created.Status, created.Body)
	}
	run(h, clock, 3*time.Second)
	if got := ids(t, h, "planning_center.events"); len(got) != 2 {
		t.Fatalf("events = %v", got)
	}
	off := strings.Replace(body, `"enabled":true`, `"enabled":false,"expectedRevision":1`, 1)
	if saved := h.Serve("owner", http.MethodPut, "/plugins/planning-center/calendars/"+created.Data()["id"].(string), off); saved.Status != http.StatusOK {
		t.Fatalf("turn off = %d %v", saved.Status, saved.Body)
	}
	run(h, clock, 3*time.Second)
	if got := ids(t, h, "planning_center.events"); len(got) != 0 {
		t.Fatalf("events of a list that is off = %v", got)
	}
}
