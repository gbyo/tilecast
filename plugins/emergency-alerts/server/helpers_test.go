package server_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/pluginharness"
	emergencyalerts "github.com/tilecast/tilecast/plugins/emergency-alerts"
	"github.com/tilecast/tilecast/plugins/emergency-alerts/server"
)

// The tests host the real plugin on the harness. The NWS is a fake on the
// harness's fake network, reached through the plugin's "nws" connection and
// http.fetch@1, so nothing here reaches api.weather.gov. Polls run the way
// they run in production: as the plugin's durable poll timer, on a clock
// the test moves.

const (
	rulesPath    = "/alerts/nws/rules"
	settingsPath = "/alerts/nws/settings/organization"
)

// fakeNWS answers alert polls and zone lookups and records each request.
type fakeNWS struct {
	mu       sync.Mutex
	alerts   string
	county   string
	forecast string
	status   int
	requests []*http.Request
	entered  chan struct{}
	release  chan struct{}
}

func (f *fakeNWS) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.requests = append(f.requests, r.Clone(r.Context()))
	body := f.alerts
	switch r.URL.Path {
	case "/zones/county":
		body = f.county
	case "/zones/forecast":
		body = f.forecast
	case "/alerts/active":
		if f.entered != nil {
			close(f.entered)
			select {
			case <-f.release:
			case <-r.Context().Done():
				return
			}
			f.entered = nil
		}
		if f.status != 0 {
			http.Error(w, "upstream unavailable", f.status)
			return
		}
	default:
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "application/geo+json")
	_, _ = w.Write([]byte(body))
}

// set replaces the active alerts.
func (f *fakeNWS) set(features ...string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.alerts = `{"features":[` + strings.Join(features, ",") + `]}`
}

// fail makes alert polls answer status; 0 restores them.
func (f *fakeNWS) fail(status int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.status = status
}

func (f *fakeNWS) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.requests)
}

func (f *fakeNWS) last() *http.Request {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.requests) == 0 {
		return nil
	}
	return f.requests[len(f.requests)-1]
}

// feature renders one active NWS alert whose `ends` is end.
func feature(id, event, severity, headline string, end time.Time) string {
	encoded, _ := json.Marshal(map[string]any{"id": id, "properties": map[string]any{
		"id": id, "event": event, "headline": headline, "severity": severity, "urgency": "Immediate",
		"areaDesc": "Franklin County", "instruction": "Move to an interior room.", "senderName": "NWS Wilmington OH",
		"expires": end.UTC().Format(time.RFC3339), "ends": end.UTC().Format(time.RFC3339),
	}})
	return string(encoded)
}

type env struct {
	t          *testing.T
	h          *pluginharness.Harness
	plugin     *server.Plugin
	nws        *fakeNWS
	clock      *pluginharness.SteppedClock
	connection uuid.UUID
}

func newEnv(t *testing.T, opts ...pluginharness.Option) *env {
	t.Helper()
	nws := &fakeNWS{alerts: `{"features":[]}`, county: `{"features":[]}`, forecast: `{"features":[]}`}
	network := pluginharness.NewFakeNetwork(t, "api.weather.gov")
	network.Serve("api.weather.gov", nws)
	clock := pluginharness.NewClock(time.Now().UTC().Truncate(time.Second))
	p, ok := emergencyalerts.New().(*server.Plugin)
	if !ok {
		t.Fatal("Emergency Alerts is not a *server.Plugin")
	}
	p.Now = clock.Now
	h := pluginharness.New(t, p, append([]pluginharness.Option{pluginharness.Network(network), pluginharness.Clock(clock)}, opts...)...)
	return &env{t: t, h: h, plugin: p, nws: nws, clock: clock}
}

// install installs the plugin and makes the NWS connection, as an
// operator does.
func (e *env) install() {
	e.t.Helper()
	e.h.Install()
	e.connection = e.h.CreateConnection("nws", "National Weather Service", "", "")
}

// settingsRevision reads the current revision of the monitor settings.
func (e *env) settingsRevision() int64 {
	e.t.Helper()
	r := e.h.Serve("viewer", http.MethodGet, settingsPath, "")
	if r.Status != http.StatusOK {
		e.t.Fatalf("read settings = %d %v", r.Status, r.Body)
	}
	revision, _ := r.Data()["revision"].(float64)
	return int64(revision)
}

// putSettings writes the monitor settings at the current revision.
func (e *env) putSettings(values map[string]any) pluginharness.Response {
	e.t.Helper()
	encoded, _ := json.Marshal(map[string]any{"values": values, "expectedRevision": e.settingsRevision()})
	return e.h.Serve("owner", http.MethodPut, settingsPath, string(encoded))
}

// monitor turns monitoring on for areas, or off with none.
func (e *env) monitor(areas ...string) {
	e.t.Helper()
	values := map[string]any{"enabled": len(areas) > 0, "areas": areas, "zones": []string{}, "pollIntervalSeconds": 120}
	if e.connection != uuid.Nil {
		values["connection"] = e.connection.String()
	}
	if r := e.putSettings(values); r.Status != http.StatusOK {
		e.t.Fatalf("monitor settings = %d %v", r.Status, r.Body)
	}
}

// ruleDocument is a complete rule as Studio sends it.
func ruleDocument(name, scope string, targets []uuid.UUID, fields map[string]any) string {
	document := map[string]any{
		"name": name, "enabled": true, "targetScope": scope, "targetIds": targets,
		"eventNames": []string{"Tornado Warning"}, "minimumSeverity": "Severe", "minimumUrgency": "Expected",
		"responseMode": "takeover", "presentationMode": "builtin", "maximumDurationMinutes": 360,
		"tickerDisplayMode": "push", "tickerHeightPx": 96, "tickerSpeed": "medium",
	}
	if targets == nil {
		document["targetIds"] = []uuid.UUID{}
	}
	for key, value := range fields {
		document[key] = value
	}
	encoded, _ := json.Marshal(document)
	return string(encoded)
}

// rule creates a rule and returns its ID.
func (e *env) rule(name, scope string, targets []uuid.UUID, fields map[string]any) uuid.UUID {
	e.t.Helper()
	r := e.h.Serve("owner", http.MethodPost, rulesPath, ruleDocument(name, scope, targets, fields))
	if r.Status != http.StatusCreated {
		e.t.Fatalf("create rule %s = %d %v", name, r.Status, r.Body)
	}
	id, err := uuid.Parse(fmt.Sprint(r.Data()["id"]))
	if err != nil {
		e.t.Fatalf("create rule %s: %v", name, err)
	}
	return id
}

// playlistRule is a takeover rule that shows playlist.
func playlistRule(playlist uuid.UUID) map[string]any {
	return map[string]any{"presentationMode": "playlist", "playlistId": playlist.String()}
}

// tickerRule is a ticker rule.
func tickerRule() map[string]any {
	return map[string]any{"responseMode": "ticker", "tickerHeightPx": 120, "tickerSpeed": "fast"}
}

// updateRule replaces a rule at its current revision.
func (e *env) updateRule(id uuid.UUID, name, scope string, targets []uuid.UUID, fields map[string]any) {
	e.t.Helper()
	read := e.h.Serve("viewer", http.MethodGet, rulesPath+"/"+id.String(), "")
	if read.Status != http.StatusOK {
		e.t.Fatalf("read rule = %d %v", read.Status, read.Body)
	}
	if fields == nil {
		fields = map[string]any{}
	}
	fields["expectedRevision"] = read.Data()["revision"]
	if r := e.h.Serve("owner", http.MethodPut, rulesPath+"/"+id.String(), ruleDocument(name, scope, targets, fields)); r.Status != http.StatusOK {
		e.t.Fatalf("update rule = %d %v", r.Status, r.Body)
	}
}

// poll moves the clock past the poll interval and runs what is due: the
// poll timer and any queued event.
func (e *env) poll() {
	e.t.Helper()
	e.clock.Advance(121 * time.Second)
	e.h.RunTimers()
}

// settle runs the work a change queued: events and an early poll.
func (e *env) settle() {
	e.t.Helper()
	e.clock.Advance(3 * time.Second)
	e.h.RunTimers()
}

func (e *env) queryInt(query string, args ...any) int {
	e.t.Helper()
	var count int
	if err := e.h.Pool.QueryRow(e.h.Ctx, query, args...).Scan(&count); err != nil {
		e.t.Fatal(err)
	}
	return count
}

func (e *env) queryString(query string, args ...any) string {
	e.t.Helper()
	var value string
	if err := e.h.Pool.QueryRow(e.h.Ctx, query, args...).Scan(&value); err != nil {
		e.t.Fatal(err)
	}
	return value
}

// takeover returns the live Takeover of one alert and rule.
func (e *env) takeover(alertID string, rule uuid.UUID) uuid.UUID {
	e.t.Helper()
	var id uuid.UUID
	if err := e.h.Pool.QueryRow(e.h.Ctx, `SELECT takeover_id FROM alert_activations WHERE alert_id=$1 AND rule_id=$2 AND cleared_at IS NULL`,
		alertID, rule).Scan(&id); err != nil {
		e.t.Fatalf("live takeover of %s: %v", alertID, err)
	}
	return id
}

// ticker returns the bar a screen shows, or nil.
func (e *env) ticker(screen uuid.UUID) *server.TickerState {
	e.t.Helper()
	for _, entry := range e.h.Manifest(screen) {
		if entry.Type == server.ManifestType {
			state, ok := entry.Config.(server.TickerState)
			if !ok {
				e.t.Fatalf("unexpected ticker config: %T", entry.Config)
			}
			return &state
		}
	}
	return nil
}

// legacyTicker reports whether the Plugin API 1 manifest carries a bar.
func (e *env) legacyTicker(screen uuid.UUID) bool {
	e.t.Helper()
	for _, entry := range e.h.Manifest(screen) {
		if entry.Type == server.ManifestType {
			return true
		}
	}
	return false
}
