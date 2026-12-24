package server_test

import (
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/tilecast/tilecast/apps/server/pluginharness"
	roomsign "github.com/tilecast/tilecast/plugins/room-sign"
	"github.com/tilecast/tilecast/plugins/room-sign/server"
)

// A Microsoft 365 room end to end against mock Microsoft sign-in and Graph
// servers on the harness's fake network. Nothing here reaches Microsoft.

type mockGraph struct {
	mu        sync.Mutex
	challenge string
	down      bool
	queries   []url.Values
}

func (m *mockGraph) token(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	form, _ := url.ParseQuery(string(body))
	m.mu.Lock()
	defer m.mu.Unlock()
	sum := sha256.Sum256([]byte(form.Get("code_verifier")))
	if r.URL.Path != "/organizations/oauth2/v2.0/token" || form.Get("client_secret") != "entra-secret" || base64.RawURLEncoding.EncodeToString(sum[:]) != m.challenge {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	fmt.Fprintf(w, `{"access_token":%q,"refresh_token":%q,"expires_in":3599,"token_type":"Bearer"}`, accessToken, refreshToken)
}

func (m *mockGraph) calendar(w http.ResponseWriter, r *http.Request) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.down || r.Header.Get("Authorization") != "Bearer "+accessToken || r.Header.Get("Prefer") != `outlook.timezone="UTC"` ||
		r.URL.Path != "/v1.0/users/board@example.org/calendar/calendarView" {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	m.queries = append(m.queries, r.URL.Query())
	entry := func(id, subject, showAs, sensitivity, start, end string, allDay, cancelled bool) string {
		return fmt.Sprintf(`{"id":%q,"subject":%q,"showAs":%q,"sensitivity":%q,"isAllDay":%t,"isCancelled":%t,"start":{"dateTime":"2026-11-%s.0000000","timeZone":"UTC"},"end":{"dateTime":"2026-11-%s.0000000","timeZone":"UTC"}}`,
			id, subject, showAs, sensitivity, allDay, cancelled, start, end)
	}
	w.Header().Set("Content-Type", "application/json")
	if r.URL.Query().Get("$skiptoken") == "" {
		fmt.Fprintf(w, `{"value":[%s],"@odata.nextLink":"https://graph.microsoft.com/v1.0/users/board@example.org/calendar/calendarView?$skiptoken=page2"}`, strings.Join([]string{
			entry("now", "Planning", "busy", "normal", "23T08:30:00", "23T09:30:00", false, false),
			entry("free", "Hold", "free", "normal", "23T10:00:00", "23T11:00:00", false, false),
			entry("off", "Cancelled: Retro", "busy", "normal", "23T12:00:00", "23T13:00:00", false, true),
		}, ","))
		return
	}
	fmt.Fprintf(w, `{"value":[%s]}`, strings.Join([]string{
		entry("private", "Performance review", "tentative", "private", "23T14:00:00", "23T15:00:00", false, false),
		entry("day", "Training day", "busy", "normal", "24T00:00:00", "25T00:00:00", true, false),
	}, ","))
}

func TestMicrosoftRoom(t *testing.T) {
	graph := &mockGraph{}
	network := pluginharness.NewFakeNetwork(t, "login.microsoftonline.com", "graph.microsoft.com")
	network.Serve("login.microsoftonline.com", http.HandlerFunc(graph.token))
	network.Serve("graph.microsoft.com", http.HandlerFunc(graph.calendar))
	clock := pluginharness.NewClock(time.Date(2026, 11, 23, 9, 0, 0, 0, time.UTC))
	plugin := roomsign.New().(*server.Plugin)
	plugin.Now = clock.Now
	h := pluginharness.New(t, plugin, pluginharness.Network(network), pluginharness.Clock(clock))
	h.Install()
	connection := h.CreateConnection("microsoft", "Facilities 365", "entra-client", "entra-secret")
	if err := h.ConnectOAuth(connection, func(authorization *url.URL) string {
		query := authorization.Query()
		if authorization.Host != "login.microsoftonline.com" || query.Get("scope") != "offline_access https://graph.microsoft.com/Calendars.Read.Shared" {
			t.Fatalf("authorization = %s", authorization)
		}
		graph.mu.Lock()
		defer graph.mu.Unlock()
		graph.challenge = query.Get("code_challenge")
		return "code"
	}); err != nil {
		t.Fatal(err)
	}
	// The connection of the other service is not enough.
	body := `{"name":"Board Room","enabled":true,"provider":"microsoft",%s"calendarId":"board@example.org","timezone":"America/New_York","lookAheadDays":2,"showTitles":true,"sample":false}`
	if refused := h.Serve("owner", http.MethodPost, "/plugins/room-sign/rooms", fmt.Sprintf(body, "")); refused.Status != http.StatusBadRequest {
		t.Fatalf("a Microsoft room without a connection = %d", refused.Status)
	}
	created := h.Serve("owner", http.MethodPost, "/plugins/room-sign/rooms", fmt.Sprintf(body, fmt.Sprintf(`"microsoftConnection":%q,`, connection)))
	if created.Status != http.StatusCreated {
		t.Fatalf("create = %d %v", created.Status, created.Body)
	}
	clock.Advance(3 * time.Second)
	h.RunTimers()
	h.RunTimers()
	records := feedRecords(t, h)
	want := map[string]meeting{
		"now": {"Planning", "2026-11-23T08:30:00Z"},
		// A private meeting keeps its subject to itself.
		"private": {"Busy", "2026-11-23T14:00:00Z"},
		// An all-day meeting starts at midnight where the room is.
		"day": {"Training day", "2026-11-24T05:00:00Z"},
	}
	if len(records) != len(want) {
		t.Fatalf("records = %+v", records)
	}
	for id, expected := range want {
		if records[id] != expected {
			t.Errorf("%s = %+v, want %+v", id, records[id], expected)
		}
	}
	graph.mu.Lock()
	first := graph.queries[0]
	graph.down = true
	graph.mu.Unlock()
	if !strings.Contains(first.Get("$select"), "subject") || first.Get("startDateTime") != "2026-11-22T09:00:03Z" {
		t.Fatalf("query = %v", first)
	}
	if state := string(h.KV("room:" + created.Data()["id"].(string))); strings.Contains(state, "Performance") {
		t.Fatalf("a private subject was stored: %s", state)
	}
	// While Microsoft does not answer, the last meetings stay.
	clock.Advance(5 * time.Minute)
	h.RunTimers()
	h.RunTimers()
	if records := feedRecords(t, h); len(records) != 3 {
		t.Fatalf("records while away = %+v", records)
	}
}
