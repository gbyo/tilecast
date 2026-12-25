package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor/supervisortest"
)

type linkHarness struct {
	fixture *supervisortest.Fixture
	socket  string
	token   string
	http    *http.Client
}

func serveLink(t *testing.T, allowUIDs []int) *linkHarness {
	t.Helper()
	fixture := supervisortest.New(t)
	if _, err := fixture.Secrets.Ensure(secrets.ServerCredential, 32); err != nil {
		t.Fatal(err)
	}
	token, err := fixture.Secrets.Read(secrets.ServerCredential)
	if err != nil {
		t.Fatal(err)
	}
	socket := shortSocket(t)
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	credential := func() ([]byte, error) { return fixture.Secrets.Read(secrets.ServerCredential) }
	server := NewLinkServer(fixture.Supervisor, credential, allowUIDs, slog.New(slog.NewTextHandler(io.Discard, nil)))
	done := make(chan struct{})
	go func() { _ = server.Serve(ctx, listener); close(done) }()
	t.Cleanup(func() { cancel(); <-done })
	return &linkHarness{fixture: fixture, socket: socket, token: string(token), http: NewClient(socket).http}
}

type linkCall struct {
	method, path string
	body         any
	rawBody      []byte
	token        *string
	protocol     *string
	contentType  string
}

func (h *linkHarness) call(t *testing.T, c linkCall) (*http.Response, map[string]any, []byte) {
	t.Helper()
	return h.callWith(t, c, nil)
}

func (h *linkHarness) callWith(t *testing.T, c linkCall, headers map[string]string) (*http.Response, map[string]any, []byte) {
	t.Helper()
	var body io.Reader
	switch {
	case c.rawBody != nil:
		body = bytes.NewReader(c.rawBody)
	case c.body != nil:
		encoded, _ := json.Marshal(c.body)
		body = bytes.NewReader(encoded)
	}
	request, err := http.NewRequest(c.method, "http://supervisor"+c.path, body)
	if err != nil {
		t.Fatal(err)
	}
	token := h.token
	if c.token != nil {
		token = *c.token
	}
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	protocol := "1"
	if c.protocol != nil {
		protocol = *c.protocol
	}
	if protocol != "" {
		request.Header.Set(ProtocolHeader, protocol)
	}
	if body != nil {
		contentType := "application/json"
		if c.contentType != "" {
			contentType = c.contentType
		}
		request.Header.Set("Content-Type", contentType)
	}
	for name, value := range headers {
		request.Header.Set(name, value)
	}
	response, err := h.http.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	raw, _ := io.ReadAll(response.Body)
	var decoded map[string]any
	_ = json.Unmarshal(raw, &decoded)
	return response, decoded, raw
}

func errorCode(decoded map[string]any) string {
	if e, ok := decoded["error"].(map[string]any); ok {
		code, _ := e["code"].(string)
		return code
	}
	return ""
}

func ptr(value string) *string { return &value }

func self() []int { return []int{os.Getuid()} }

func TestLinkRefusesOtherPeers(t *testing.T) {
	h := serveLink(t, []int{os.Getuid() + 1})
	response, decoded, _ := h.call(t, linkCall{method: http.MethodGet, path: "/v1/status"})
	if response.StatusCode != http.StatusForbidden || errorCode(decoded) != "forbidden" {
		t.Fatalf("status = %d %v", response.StatusCode, decoded)
	}
}

func TestLinkRequiresTheCurrentCredential(t *testing.T) {
	h := serveLink(t, self())
	for name, token := range map[string]string{
		"missing":   "",
		"invalid":   strings.Repeat("0", 64),
		"truncated": h.token[:32],
		"suffixed":  h.token + "00",
	} {
		response, decoded, _ := h.call(t, linkCall{method: http.MethodGet, path: "/v1/status", token: ptr(token)})
		if response.StatusCode != http.StatusUnauthorized || errorCode(decoded) != "invalid_credential" {
			t.Errorf("%s credential: %d %v", name, response.StatusCode, decoded)
		}
	}
	if response, _, _ := h.call(t, linkCall{method: http.MethodGet, path: "/v1/status"}); response.StatusCode != http.StatusOK {
		t.Fatalf("valid credential: %d", response.StatusCode)
	}

	// Rotation takes effect on the next request.
	old := h.token
	if err := h.fixture.Secrets.Replace(secrets.ServerCredential, []byte(strings.Repeat("ab", 32))); err != nil {
		t.Fatal(err)
	}
	if response, _, _ := h.call(t, linkCall{method: http.MethodGet, path: "/v1/status", token: ptr(old)}); response.StatusCode != http.StatusUnauthorized {
		t.Fatalf("rotated-out credential: %d", response.StatusCode)
	}
	if response, _, _ := h.call(t, linkCall{method: http.MethodGet, path: "/v1/status", token: ptr(strings.Repeat("ab", 32))}); response.StatusCode != http.StatusOK {
		t.Fatalf("new credential: %d", response.StatusCode)
	}
	if h.fixture.Supervisor.LastServerContact().IsZero() {
		t.Fatal("authenticated contact was not recorded")
	}
}

func TestLinkNegotiatesTheProtocol(t *testing.T) {
	h := serveLink(t, self())
	response, decoded, _ := h.call(t, linkCall{method: http.MethodPost, path: "/v1/handshake", body: HandshakeRequest{Protocols: []int{2, 3}, ServerVersion: "0.28.0"}, protocol: ptr("")})
	if response.StatusCode != http.StatusBadRequest || errorCode(decoded) != "protocol_unsupported" {
		t.Fatalf("unsupported handshake = %d %v", response.StatusCode, decoded)
	}
	response, decoded, _ = h.call(t, linkCall{method: http.MethodPost, path: "/v1/handshake", body: HandshakeRequest{Protocols: []int{1, 2}, ServerVersion: "0.28.0"}, protocol: ptr("")})
	if response.StatusCode != http.StatusOK {
		t.Fatalf("handshake = %d %v", response.StatusCode, decoded)
	}
	data := decoded["data"].(map[string]any)
	if data["protocol"] != float64(1) || data["installationId"] == "" {
		t.Fatalf("handshake = %v", data)
	}
	operations, _ := json.Marshal(data["operations"])
	for _, forbidden := range []string{"stop", "start", "setup-code", "server-credential"} {
		if strings.Contains(string(operations), `"`+forbidden+`"`) {
			t.Fatalf("operations %s include %s", operations, forbidden)
		}
	}
	for _, protocol := range []string{"", "2"} {
		response, decoded, _ = h.call(t, linkCall{method: http.MethodGet, path: "/v1/status", protocol: ptr(protocol)})
		if response.StatusCode != http.StatusBadRequest || errorCode(decoded) != "protocol_mismatch" {
			t.Fatalf("protocol %q = %d %v", protocol, response.StatusCode, decoded)
		}
	}
}

// The management operations of tilecast-admin do not exist on the Server
// socket, even with a valid credential.
func TestLinkDoesNotServeManagementOperations(t *testing.T) {
	h := serveLink(t, self())
	for _, call := range []linkCall{
		{method: http.MethodPost, path: "/v1/services/stop", body: map[string]any{}},
		{method: http.MethodPost, path: "/v1/services/start", body: map[string]any{}},
		{method: http.MethodPost, path: "/v1/stop", body: map[string]any{}},
		{method: http.MethodPost, path: "/v1/setup-code", body: map[string]any{}},
		{method: http.MethodPost, path: "/v1/server-credential", body: map[string]any{}},
		{method: http.MethodPost, path: "/v1/reconcile", body: map[string]any{}},
		{method: http.MethodGet, path: "/v1/doctor"},
		{method: http.MethodGet, path: "/v1/issues"},
		{method: http.MethodGet, path: "/v1/logs?service=server&follow=true&tail=5"},
	} {
		response, decoded, _ := h.call(t, call)
		if call.path == "/v1/logs?service=server&follow=true&tail=5" {
			// Logs exist, but follow is not a parameter here: the result is
			// bounded.
			if response.StatusCode != http.StatusOK {
				t.Errorf("%s %s = %d", call.method, call.path, response.StatusCode)
			}
			continue
		}
		if response.StatusCode != http.StatusNotFound && response.StatusCode != http.StatusMethodNotAllowed {
			t.Errorf("%s %s = %d %v", call.method, call.path, response.StatusCode, decoded)
		}
	}
	if calls := h.fixture.Engine.CallList(); len(calls) != 0 {
		t.Fatalf("the engine was called: %v", calls)
	}
}

func TestLinkValidatesRequests(t *testing.T) {
	h := serveLink(t, self())
	cases := []struct {
		name string
		call linkCall
		code string
	}{
		{"unknown field", linkCall{method: http.MethodPost, path: "/v1/repair", rawBody: []byte(`{"image":"evil"}`)}, "invalid_request"},
		{"oversized", linkCall{method: http.MethodPost, path: "/v1/repair", rawBody: []byte(`{"actor":{"id":"` + strings.Repeat("a", 20<<10) + `"}}`)}, "invalid_request"},
		{"media type", linkCall{method: http.MethodPost, path: "/v1/repair", rawBody: []byte(`{}`), contentType: "text/plain"}, "unsupported_media_type"},
		{"service", linkCall{method: http.MethodPost, path: "/v1/restart", body: RestartRequest{Services: []string{"unrelated-app"}}}, "invalid_request"},
		{"actor", linkCall{method: http.MethodPost, path: "/v1/repair", body: RepairRequest{Actor: &ActorRequest{ID: "root"}}}, "invalid_request"},
		{"log service", linkCall{method: http.MethodGet, path: "/v1/logs?service=docker"}, "invalid_request"},
		{"log tail", linkCall{method: http.MethodGet, path: "/v1/logs?service=server&tail=100000"}, "invalid_request"},
		{"job limit", linkCall{method: http.MethodGet, path: "/v1/jobs?limit=500"}, "invalid_request"},
		{"password flag", linkCall{method: http.MethodPut, path: "/v1/settings/email", body: map[string]any{"revision": 1, "email": map[string]any{"host": "mail.example.org", "port": 587, "tls": "starttls", "passwordSet": true}, "password": map[string]any{"action": "keep"}}}, "invalid_request"},
	}
	for _, tc := range cases {
		response, decoded, _ := h.call(t, tc.call)
		if errorCode(decoded) != tc.code {
			t.Errorf("%s: %d %v", tc.name, response.StatusCode, decoded)
		}
	}
	if calls := h.fixture.Engine.CallList(); len(calls) != 0 {
		t.Fatalf("the engine was called: %v", calls)
	}
}

func TestLinkRateLimitsDisruptiveOperations(t *testing.T) {
	h := serveLink(t, self())
	actor := &ActorRequest{ID: "0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a7b", Name: "Ada\u00a0Owner"}
	response, decoded, _ := h.call(t, linkCall{method: http.MethodPost, path: "/v1/repair", body: RepairRequest{Actor: actor}})
	if response.StatusCode != http.StatusAccepted {
		t.Fatalf("repair = %d %v", response.StatusCode, decoded)
	}
	job := decoded["data"].(map[string]any)
	if job["requester"] != "studio" {
		t.Fatalf("requester = %v", job["requester"])
	}
	recorded, _ := h.fixture.Store.Job(job["id"].(string))
	if recorded.Requester != "tilecast-server" || recorded.Actor == nil || recorded.Actor.ID != actor.ID || recorded.Actor.Name != actor.Name || recorded.Actor.AssertedBy != "tilecast-server" {
		t.Fatalf("recorded job = %+v", recorded)
	}
	h.fixture.WaitJob(t, recorded.ID)

	response, decoded, _ = h.call(t, linkCall{method: http.MethodPost, path: "/v1/repair", body: RepairRequest{Actor: actor}})
	if response.StatusCode != http.StatusTooManyRequests || errorCode(decoded) != "rate_limited" || response.Header.Get("Retry-After") == "" {
		t.Fatalf("second repair = %d %v", response.StatusCode, decoded)
	}

	// A restart refused because maintenance is running does not use the
	// cooldown.
	block := make(chan struct{})
	h.fixture.Engine.Block = block
	busy, err := h.fixture.Supervisor.Reconcile(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	response, decoded, _ = h.call(t, linkCall{method: http.MethodPost, path: "/v1/restart", body: RestartRequest{}})
	if response.StatusCode != http.StatusConflict || errorCode(decoded) != "operation_in_progress" {
		t.Fatalf("restart while busy = %d %v", response.StatusCode, decoded)
	}
	close(block)
	h.fixture.WaitJob(t, busy.ID)
	response, decoded, _ = h.call(t, linkCall{method: http.MethodPost, path: "/v1/restart", body: RestartRequest{Services: []string{"server"}}})
	if response.StatusCode != http.StatusAccepted {
		t.Fatalf("restart after busy = %d %v", response.StatusCode, decoded)
	}
}

func TestActorAllowsUnicodeSpaceButNotControls(t *testing.T) {
	request := ActorRequest{ID: "0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a7b", Name: "Ada\u00a0Owner"}
	actor, err := request.actor()
	if err != nil || actor.Name != request.Name {
		t.Fatalf("actor = %+v, error = %v", actor, err)
	}
	for _, name := range []string{"Ada\nOwner", "Ada\u202eOwner", strings.Repeat("x", 121)} {
		request.Name = name
		if _, err := request.actor(); err == nil {
			t.Fatalf("accepted invalid name %q", name)
		}
	}
}

func TestLimiterRefundPreservesOverlappingReservations(t *testing.T) {
	now := time.Now()
	l := newLimiter(func() time.Time { return now })
	take := func(operation string) *reservation {
		t.Helper()
		reserved, wait := l.take(operation)
		if wait != 0 || reserved == nil {
			t.Fatalf("%s reservation refused for %v", operation, wait)
		}
		return reserved
	}

	// Two operations reserve at the same time. The earlier one is refused
	// by the job manager, while the later one is accepted.
	refused := take("repair")
	accepted := take("restart")
	l.refund(refused)
	if len(l.recent) != 1 || l.recent[0] != accepted {
		t.Fatal("refund removed the accepted operation's reservation")
	}
	// A duplicate refund must not remove another reservation.
	l.refund(refused)
	if len(l.recent) != 1 {
		t.Fatal("duplicate refund removed an accepted reservation")
	}
	if _, wait := l.take("restart"); wait != cooldowns["restart"] {
		t.Fatalf("accepted restart cooldown = %v", wait)
	}
	for i := 1; i < linkHourlyLimit; i++ {
		now = now.Add(time.Minute)
		take("repair")
	}
	if _, wait := l.take("email-settings"); wait <= 0 {
		t.Fatal("shared hourly limit did not include the accepted restart")
	}
}

func TestLimiterLateRefundDoesNotClearNewerCooldown(t *testing.T) {
	now := time.Now()
	l := newLimiter(func() time.Time { return now })
	old, _ := l.take("repair")
	now = now.Add(time.Hour)
	current, _ := l.take("repair")
	l.refund(old)
	if len(l.recent) != 1 || l.recent[0] != current {
		t.Fatal("late refund removed the newer reservation")
	}
	if _, wait := l.take("repair"); wait != cooldowns["repair"] {
		t.Fatalf("newer cooldown = %v", wait)
	}
}

func TestLinkJobsHideLocalIdentities(t *testing.T) {
	h := serveLink(t, self())
	local, err := h.fixture.Supervisor.Reconcile(supervisor.Local("local uid 1000 pid 4242"))
	if err != nil {
		t.Fatal(err)
	}
	h.fixture.WaitJob(t, local.ID)
	_, _, raw := h.call(t, linkCall{method: http.MethodGet, path: "/v1/jobs?limit=5"})
	// "4242" alone also matches the digits of a job's timestamps.
	if strings.Contains(string(raw), "pid 4242") || strings.Contains(string(raw), "uid") || !strings.Contains(string(raw), `"local-administrator"`) {
		t.Fatalf("jobs = %s", raw)
	}
	_, _, raw = h.call(t, linkCall{method: http.MethodGet, path: "/v1/status"})
	for _, leak := range []string{h.token, "rootDir", "containerId", "/var/lib"} {
		if strings.Contains(string(raw), leak) {
			t.Fatalf("status contains %q: %s", leak, raw)
		}
	}
}

func TestLinkEmailSettings(t *testing.T) {
	h := serveLink(t, self())
	h.fixture.Engine.Running = true
	_, decoded, _ := h.call(t, linkCall{method: http.MethodGet, path: "/v1/settings/email"})
	view := decoded["data"].(map[string]any)
	revision := view["revision"].(float64)
	if view["email"] != nil {
		t.Fatalf("email = %v", view["email"])
	}
	change := map[string]any{
		"revision": revision,
		"email":    map[string]any{"host": "smtp.example.org", "port": 587, "username": "signage", "tls": "starttls"},
		"password": map[string]any{"action": "replace", "value": "s3cret mail password"},
	}
	response, decoded, _ := h.call(t, linkCall{method: http.MethodPut, path: "/v1/settings/email", body: change})
	if response.StatusCode != http.StatusAccepted {
		t.Fatalf("change = %d %v", response.StatusCode, decoded)
	}
	job := h.fixture.WaitJob(t, decoded["data"].(map[string]any)["id"].(string))
	if job.Status != state.JobSucceeded {
		t.Fatalf("job = %+v", job)
	}
	stored, err := h.fixture.Secrets.Read(secrets.SMTPPassword)
	if err != nil || string(stored) != "s3cret mail password" {
		t.Fatalf("mail password secret = %q, %v", stored, err)
	}
	_, _, raw := h.call(t, linkCall{method: http.MethodGet, path: "/v1/settings/email"})
	if strings.Contains(string(raw), "s3cret") || !strings.Contains(string(raw), `"passwordSet":true`) {
		t.Fatalf("email view = %s", raw)
	}
	// The same revision is now stale. A stale request is refused before
	// the cooldown applies.
	response, decoded, _ = h.call(t, linkCall{method: http.MethodPut, path: "/v1/settings/email", body: change})
	if response.StatusCode != http.StatusConflict || errorCode(decoded) != "revision_conflict" {
		t.Fatalf("stale change = %d %v", response.StatusCode, decoded)
	}
	jobs, _ := h.fixture.Store.Jobs(50)
	for _, job := range jobs {
		encoded, _ := json.Marshal(job)
		if strings.Contains(string(encoded), "s3cret") {
			t.Fatal("a job record contains the mail password")
		}
	}
}

func TestRedactLog(t *testing.T) {
	input := strings.Join([]string{
		`connect postgres://tilecast:hunter2@postgres:5432/tilecast failed`,
		`Authorization: Bearer abcdefghijklmnop`,
		`device tc_device_abc.def123 enrolled`,
		`smtp password=hunter2 token: "zzz999"`,
		`ordinary line with 42 numbers`,
	}, "\n")
	output := string(RedactLog([]byte(input)))
	for _, secret := range []string{"hunter2", "abcdefghijklmnop", "abc.def123", "zzz999"} {
		if strings.Contains(output, secret) {
			t.Fatalf("output contains %q:\n%s", secret, output)
		}
	}
	if !strings.Contains(output, "ordinary line with 42 numbers") {
		t.Fatalf("output lost an ordinary line:\n%s", output)
	}
}

func TestLinkHandlerChecksPeerAndCurrentCredentialForEveryRequest(t *testing.T) {
	fixture := supervisortest.New(t)
	token := strings.Repeat("a", 64)
	if err := fixture.Secrets.Put(secrets.ServerCredential, []byte(token)); err != nil {
		t.Fatal(err)
	}
	credential := func() ([]byte, error) { return fixture.Secrets.Read(secrets.ServerCredential) }
	link := NewLinkServer(fixture.Supervisor, credential, []int{ServerUID}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	handler := link.Handler()
	request := func(uid int, value string) int {
		req := httptest.NewRequest(http.MethodPost, "/v1/handshake", strings.NewReader(`{"protocols":[1],"serverVersion":"test"}`))
		req.Header.Set("Authorization", "Bearer "+value)
		req.Header.Set("Content-Type", "application/json")
		req = req.WithContext(context.WithValue(req.Context(), contextKey{}, peerResult{peer: Peer{UID: uid}}))
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, req)
		return response.Code
	}
	for _, tc := range []struct {
		uid        int
		credential string
		want       int
	}{
		{0, token, http.StatusForbidden},
		{ServerUID, "invalid", http.StatusUnauthorized},
		{ServerUID, token, http.StatusOK},
	} {
		if got := request(tc.uid, tc.credential); got != tc.want {
			t.Fatalf("uid %d: status %d, want %d", tc.uid, got, tc.want)
		}
	}
	newToken := strings.Repeat("b", 64)
	if err := fixture.Secrets.Replace(secrets.ServerCredential, []byte(newToken)); err != nil {
		t.Fatal(err)
	}
	if got := request(ServerUID, token); got != http.StatusUnauthorized {
		t.Fatalf("old credential accepted: %d", got)
	}
	if got := request(ServerUID, newToken); got != http.StatusOK {
		t.Fatalf("new credential refused: %d", got)
	}
}
