package mosaic

import (
	"context"
	"crypto/ed25519"
	"crypto/mldsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/audit"
	"github.com/tilecast/tilecast/apps/server/internal/database"
	"github.com/tilecast/tilecast/apps/server/internal/testdb"
)

func TestMain(m *testing.M) { os.Exit(testdb.Run(m, database.Migrate)) }

// bg carries the calling surface every audited Studio request has.
var bg = audit.WithSurface(context.Background(), audit.SurfaceStudio)

// Strings seeded into the database that must never appear in a report.
var privateStrings = []string{
	"Springfield Elementary", "Lobby Secret Screen", "principal@example.org", "school-server.internal",
	"Board Meeting Layout", "Private Plugin Corp", "corp.private.plugin", "Main Hall", "10.20.30.40",
	"secret-ssid", "Picture Day Video",
}

type collectorRequest struct {
	Path      string
	Body      []byte
	Key       string
	Installed string
}

// fakeCollector verifies every signature the way the Worker does and
// answers with a configurable status.
type fakeCollector struct {
	t        *testing.T
	mu       sync.Mutex
	requests []collectorRequest
	status   int
	code     string
	after    string
	interval int
	server   *httptest.Server
}

func newFakeCollector(t *testing.T) *fakeCollector {
	collector := &fakeCollector{t: t, status: http.StatusAccepted}
	collector.server = httptest.NewServer(http.HandlerFunc(collector.serve))
	t.Cleanup(collector.server.Close)
	return collector
}

func (f *fakeCollector) serve(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	key, err := base64.RawURLEncoding.DecodeString(r.Header.Get(HeaderKey))
	signature, sigErr := base64.RawURLEncoding.DecodeString(r.Header.Get(HeaderSignature))
	timestamp, tsErr := strconv.ParseInt(r.Header.Get(HeaderTimestamp), 10, 64)
	valid := false
	if err == nil && sigErr == nil && tsErr == nil {
		if r.URL.Path == rotatePath && len(key) == ed25519.PublicKeySize {
			valid = ed25519.Verify(key, signingMessage(r.Method, r.URL.Path, timestamp, body), signature)
		} else if r.Header.Get(HeaderAlgorithm) == pqAlgorithm {
			public, err := mldsa.NewPublicKey(mldsa.MLDSA65(), key)
			message := signingMessageWithPrefix("mosaic-v2\n"+r.Header.Get(HeaderInstallation), r.Method, r.URL.Path, timestamp, body)
			valid = err == nil && mldsa.Verify(public, message, signature, nil) == nil
		}
	}
	if !valid {
		f.t.Errorf("collector received a request with an invalid signature")
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	f.mu.Lock()
	f.requests = append(f.requests, collectorRequest{Path: r.URL.Path, Body: body, Key: r.Header.Get(HeaderKey), Installed: r.Header.Get(HeaderInstallation)})
	status, code, after, interval := f.status, f.code, f.after, f.interval
	f.mu.Unlock()
	if after != "" {
		w.Header().Set("Retry-After", after)
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if status >= 400 {
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": code, "message": "x"}})
		return
	}
	_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"status": "accepted", "intervalHours": interval}})
}

func (f *fakeCollector) set(status int, code, after string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.status, f.code, f.after = status, code, after
}

func (f *fakeCollector) received() []collectorRequest {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]collectorRequest(nil), f.requests...)
}

func testPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	pool, err := pgxpool.New(bg, url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(bg, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	// Every test starts from the state a migration leaves behind.
	exec(`DELETE FROM mosaic_state`)
	exec(`INSERT INTO mosaic_state (report_offset_minutes) VALUES (90)`)
	return pool
}

func newTestService(t *testing.T, pool *pgxpool.Pool, endpoint string, mutate ...func(*Config)) *Service {
	t.Helper()
	config := Config{Endpoint: endpoint, Version: "0.27.0", Channel: "stable", Started: time.Now().Add(-2 * time.Hour)}
	for _, change := range mutate {
		change(&config)
	}
	service := NewService(pool, config, slog.New(slog.NewTextHandler(io.Discard, nil)))
	service.jitter = func(time.Duration) time.Duration { return 0 }
	return service
}

func mustStatus(t *testing.T, service *Service) Status {
	t.Helper()
	status, err := service.Status(bg)
	if err != nil {
		t.Fatal(err)
	}
	return status
}

func makeDue(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	if _, err := pool.Exec(bg, `UPDATE mosaic_state SET next_report_at=now()-interval '1 minute', lease_expires_at=NULL`); err != nil {
		t.Fatal(err)
	}
}

func share(t *testing.T, service *Service, choice Categories) Status {
	t.Helper()
	status := mustStatus(t, service)
	next, err := service.SetPreferences(bg, nil, status.Revision, DecisionShare, choice, &status.CurrentPolicyVersion)
	if err != nil {
		t.Fatal(err)
	}
	return next
}

var seedOnce sync.Map

// seed creates an installation with private names everywhere a careless
// exporter might pick them up.
func seed(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	ctx := bg
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, query, args...); err != nil {
			t.Fatalf("%s: %v", query, err)
		}
	}
	if _, loaded := seedOnce.LoadOrStore(os.Getenv("TEST_DATABASE_URL"), true); loaded {
		return
	}
	org := uuid.New()
	exec(`INSERT INTO organization_settings(singleton,organization_name,id,created_at) VALUES(TRUE,'Springfield Elementary',$1,now()-interval '100 days')`, org)
	exec(`INSERT INTO users(id,name,username,password_hash,role,active) VALUES($1,'Principal','principal@example.org','x','owner',true)`, uuid.New())
	yesterday := time.Now().UTC().Truncate(24 * time.Hour).Add(-24 * time.Hour)
	screens := []struct {
		name, platform, version, family, arch string
	}{
		{"Lobby Secret Screen", "linux", "0.27.0", "edge", "aarch64"},
		{"Main Hall", "android-tv", "0.26.1", "android", ""},
		{"Gym", "linux", "1.4.2", "", ""},
		{"Office", "macos", "0.1.0-dev", "", ""},
	}
	for i, screen := range screens {
		id := uuid.New()
		exec(`INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone,last_heartbeat_at,last_known_ip)
			VALUES($1,$2,$3,$4,$5,'Acme','school-server.internal','14',$6,3840,2160,1,'en-US','UTC',now()-interval '1 hour','10.20.30.40')`,
			id, org, uuid.NewString(), screen.name, screen.platform, screen.version)
		exec(`INSERT INTO screen_player_status(screen_id,player_family,player_architecture,android_sdk,player_capabilities,renderer_restart_count,safe_mode_reason,last_renderer_failure)
			VALUES($1,NULLIF($2,''),NULLIF($3,''),$4,$5,$6,$7,$8)`, id, screen.family, screen.arch,
			map[bool]any{true: 33, false: nil}[screen.family == "android"],
			map[bool]any{true: `{"display.power":{"version":1,"provider":"cec"},"vendor.secret":{"version":1}}`, false: nil}[i == 0],
			map[bool]any{true: 3, false: nil}[screen.family == "edge"],
			map[bool]any{true: "Board Meeting Layout crashed", false: nil}[screen.family == "edge"],
			map[bool]any{true: "gpu_reset", false: nil}[screen.family == "edge"])
		exec(`INSERT INTO screen_telemetry_snapshots(screen_id,network_link_type,video_decoder_path,display_refresh_hz,last_shutdown_reason,startup_first_frame_ms,frame_fingerprint)
			VALUES($1,'wifi','hardware',60,'power_loss',2500,'secret-fingerprint')`, id)
		for bucket := 0; bucket < 3; bucket++ {
			exec(`INSERT INTO screen_telemetry_rollups(screen_id,bucket_start,samples,connected_seconds,disconnected_seconds,healthy_playback_seconds,stalled_playback_seconds,black_output_seconds,dropped_frames,jank_frame_count,cache_hits,cache_misses,downloaded_bytes,average_round_trip_ms,dns_resolve_p95_ms,sync_drift_max_ms,thermal_distribution,http_request_count,unexpected_reboot_count)
				VALUES($1,$2,10,280,20,270,20,10,5,2,7,1,1048576,42.5,30,-15,'{"nominal":300,"bogus":5}',12,1)`,
				id, yesterday.Add(10*time.Hour+time.Duration(bucket)*5*time.Minute))
		}
		exec(`INSERT INTO player_activity_events(id,screen_id,event_type,category,severity,occurred_at,player_timezone,result,failure_message,content_id,failure_code,metadata)
			VALUES($1,$2,'renderer.failure','playback','error',$3,'UTC','failed','Picture Day Video failed','Board Meeting Layout','renderer_failure','{"stallReason":"private-zone-name"}')`, uuid.New(), id, yesterday.Add(11*time.Hour))
		exec(`INSERT INTO player_activity_events(id,screen_id,event_type,category,severity,occurred_at,player_timezone,result,failure_code,metadata)
			VALUES($1,$2,'self_heal.attempted','reliability','warning',$3,'UTC','failed','restart_renderer_process','{"stallReason":"renderer_not_responding","itemId":"private-item-id"}')`, uuid.New(), id, yesterday.Add(11*time.Hour))
		exec(`INSERT INTO player_activity_events(id,screen_id,event_type,category,severity,occurred_at,player_timezone,result)
			VALUES($1,$2,'custom.secret_event','playback','error',$3,'UTC','failed')`, uuid.New(), id, yesterday.Add(11*time.Hour))
	}
	exec(`INSERT INTO installed_packages(organization_id,package_id,package_version,digest,source_kind,source_reference,registry_reference,signer_identity,trust_state,manifest,execution_epoch,storage_epoch)
		VALUES($1,'corp.private.plugin','1.0.0','sha256:`+strings.Repeat("a", 64)+`','custom','https://github.com/private/x','ghcr.io/private/x','Private Plugin Corp','verified','{}',gen_random_uuid(),gen_random_uuid())`, org)
	exec(`INSERT INTO installed_packages(organization_id,package_id,package_version,digest,source_kind,source_reference,registry_reference,signer_identity,trust_state,manifest,execution_epoch,storage_epoch)
		VALUES($1,'org.tilecast.public','2.1.0','sha256:`+strings.Repeat("b", 64)+`','marketplace','x','y','Tilecast','verified','{}',gen_random_uuid(),gen_random_uuid())`, org)
	exec(`INSERT INTO locations(id,organization_id,name,address_line_1,city,latitude,longitude) VALUES($1,$2,'Main Hall','1 Secret Rd','Springfield',1.5,2.5)`, uuid.New(), org)
	exec(`INSERT INTO presentation_networks(id,organization_id,name,ssid,security,secret_ciphertext,secret_envelope_version,auth_metadata) VALUES($1,$2,'Hall network','secret-ssid','wpa_psk',NULL,NULL,'{}')`, uuid.New(), org)
}

func TestFreshInstallationIsPendingAndNeverReports(t *testing.T) {
	pool := testPool(t)
	collector := newFakeCollector(t)
	service := newTestService(t, pool, collector.server.URL)
	status := mustStatus(t, service)
	if status.Consent != "pending" || !status.PromptPending || status.Categories != (Categories{}) || status.Recommended != (Categories{true, true, true}) {
		t.Fatalf("fresh status = %+v", status)
	}
	makeDue(t, pool)
	service.Tick(bg)
	if _, err := service.SendNow(bg, nil); !errors.Is(err, ErrNotEnabled) {
		t.Fatalf("manual send before consent: %v", err)
	}
	if len(collector.received()) != 0 {
		t.Fatal("a pending installation contacted the collector")
	}
	if _, err := service.Preview(bg, nil); err != nil {
		t.Fatalf("preview: %v", err)
	}
	if len(collector.received()) != 0 {
		t.Fatal("a preview contacted the collector")
	}
}

func TestPromptIsClaimedOnce(t *testing.T) {
	pool := testPool(t)
	service := newTestService(t, pool, "")
	var wg sync.WaitGroup
	var mu sync.Mutex
	claimed := 0
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			ok, err := service.ClaimPrompt(bg)
			if err != nil {
				t.Error(err)
			}
			if ok {
				mu.Lock()
				claimed++
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if claimed != 1 {
		t.Fatalf("prompt claimed %d times", claimed)
	}
	// Closing the dialog leaves Mosaic pending and inactive.
	if status := mustStatus(t, service); status.Consent != "pending" || status.PromptPending {
		t.Fatalf("after dismissal: %+v", status)
	}
}

func TestPreferenceRulesAreEnforcedByTheServer(t *testing.T) {
	pool := testPool(t)
	service := newTestService(t, pool, "")
	ctx := bg
	status := mustStatus(t, service)
	if _, err := service.SetPreferences(ctx, nil, status.Revision, DecisionShare, Categories{Installation: true}, nil); !errors.Is(err, ErrPolicyReviewRequired) {
		t.Fatalf("initial sharing without review: %v", err)
	}
	if _, err := service.SetPreferences(ctx, nil, status.Revision, DecisionShare, Categories{Reliability: true}, nil); !errors.Is(err, ErrInvalidPreferences) {
		t.Fatalf("dependent without parent: %v", err)
	}
	status = share(t, service, Categories{Installation: true, Reliability: true, Features: true})
	if status.Consent != "enabled" || status.Categories != (Categories{true, true, true}) || !status.IdentityAssigned {
		t.Fatalf("after share: %+v", status)
	}
	// A stale revision cannot overwrite a newer decision.
	if _, err := service.SetPreferences(ctx, nil, status.Revision-1, DecisionDecline, Categories{}, nil); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale revision: %v", err)
	}
	status = share(t, service, Categories{Installation: true, Features: true})
	status = share(t, service, Categories{})
	if status.Consent != "declined" || status.Categories != (Categories{}) {
		t.Fatalf("disabling the parent: %+v", status)
	}
	if _, err := service.SetPreferences(ctx, nil, status.Revision, DecisionShare, Categories{Installation: true}, nil); !errors.Is(err, ErrPolicyReviewRequired) {
		t.Fatalf("re-enabling without review: %v", err)
	}
	// Re-enabling the parent does not bring back what was turned off.
	status = share(t, service, Categories{Installation: true})
	if status.Categories != (Categories{Installation: true}) {
		t.Fatalf("re-enabled parent revived dependents: %+v", status.Categories)
	}
	// The database refuses the forbidden combination too.
	if _, err := pool.Exec(ctx, `UPDATE mosaic_state SET installation_enabled=false, consent='declined', reliability_enabled=true`); err == nil {
		t.Fatal("database accepted a dependent category without its parent")
	}
}

func TestDeclineIsKeptAcrossUpgrades(t *testing.T) {
	pool := testPool(t)
	collector := newFakeCollector(t)
	service := newTestService(t, pool, collector.server.URL)
	status := mustStatus(t, service)
	status, err := service.SetPreferences(bg, nil, status.Revision, DecisionDecline, Categories{Installation: true, Reliability: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if status.Consent != "declined" || status.Categories != (Categories{}) || status.PromptPending {
		t.Fatalf("decline: %+v", status)
	}
	// Running migrations again, as an upgrade does, changes nothing.
	if err := database.Migrate(bg, os.Getenv("TEST_DATABASE_URL")); err != nil {
		t.Fatal(err)
	}
	upgraded := newTestService(t, pool, collector.server.URL)
	if status := mustStatus(t, upgraded); status.Consent != "declined" || status.PromptPending {
		t.Fatalf("after upgrade: %+v", status)
	}
	makeDue(t, pool)
	upgraded.Tick(bg)
	if len(collector.received()) != 0 {
		t.Fatal("a declined installation reported")
	}
}

func decodeReport(t *testing.T, body []byte) map[string]any {
	t.Helper()
	var document map[string]any
	if err := json.Unmarshal(body, &document); err != nil {
		t.Fatal(err)
	}
	if err := DefaultRegistry().Validate(document); err != nil {
		t.Fatalf("sent report is invalid: %v", err)
	}
	for _, private := range privateStrings {
		if strings.Contains(string(body), private) {
			t.Fatalf("report contains %q: %s", private, body)
		}
	}
	return document
}

func TestReportIsSentOnceSignedAndSanitized(t *testing.T) {
	pool := testPool(t)
	seed(t, pool)
	if _, err := pool.Exec(bg, `UPDATE screens SET last_heartbeat_at=now(), player_version='0.28.0'`); err != nil {
		t.Fatal(err)
	}
	collector := newFakeCollector(t)
	service := newTestService(t, pool, collector.server.URL, func(config *Config) {
		config.Settings = func(context.Context) (map[string]any, error) {
			return map[string]any{
				"security.mfa_required_scope": "administrators",
				"backups.schedule_enabled":    true,
				"snapshots.enabled":           true,
			}, nil
		}
	})
	share(t, service, Categories{Installation: true, Reliability: true, Features: true})
	// Consent covers the whole of yesterday for this test.
	if _, err := pool.Exec(bg, `UPDATE mosaic_state SET reliability_enabled_at=now()-interval '3 days', features_enabled_at=now()-interval '3 days'`); err != nil {
		t.Fatal(err)
	}
	makeDue(t, pool)
	service.Tick(bg)
	requests := collector.received()
	if len(requests) != 1 || requests[0].Path != reportsPath {
		t.Fatalf("requests = %d", len(requests))
	}
	document := decodeReport(t, requests[0].Body)
	management := document["features"].(map[string]any)["management"].(map[string]any)
	for _, key := range []string{"mfaScope", "scheduledBackups"} {
		if _, ok := management[key]; ok {
			t.Fatalf("report contains security configuration %s", key)
		}
	}
	if management["snapshots"] != true {
		t.Fatal("unrelated feature setting was not reported")
	}
	if document["installationId"] != requests[0].Installed {
		t.Fatal("signed identity does not match the report")
	}
	installation := document["installation"].(map[string]any)
	screenCounts := installation["screens"].(map[string]any)
	for _, key := range []string{"active1d", "active7d", "active30d"} {
		if screenCounts[key] != float64(4) {
			t.Fatalf("snapshot screen count %s = %v, want 4", key, screenCounts[key])
		}
	}
	families := installation["players"].(map[string]any)["families"].(map[string]any)
	if families["edge"] != float64(1) || families["android"] != float64(1) || families["electron-linux"] != float64(1) || families["unknown"] != float64(1) {
		t.Fatalf("families = %v", families)
	}
	capabilities := installation["players"].(map[string]any)["capabilities"].(map[string]any)
	if len(capabilities) != 1 || capabilities["display.power"] != float64(1) {
		t.Fatalf("unregistered capabilities leaked: %v", capabilities)
	}
	reliability := document["reliability"].(map[string]any)
	if reliability["coverage"].(map[string]any)["screens"] != float64(4) {
		t.Fatalf("coverage = %v", reliability["coverage"])
	}
	var observed float64
	for _, raw := range reliability["playback"].([]any) {
		item := raw.(map[string]any)
		if item["version"] != OtherValue {
			t.Fatalf("historical observation was attributed to current release: %v", item)
		}
		observed += item["observed"].(float64)
		events := item["events"].(map[string]any)
		if _, leaked := events["custom.secret_event"]; leaked || events["renderer.failure"] != float64(1) {
			t.Fatalf("events = %v", events)
		}
	}
	if observed != 4*3*300 {
		t.Fatalf("observed seconds = %v, want %v", observed, 4*3*300)
	}
	for _, raw := range reliability["failureDiagnostics"].([]any) {
		item := raw.(map[string]any)
		if item["version"] != OtherValue {
			t.Fatalf("failure diagnostics attributed to current version: %v", item)
		}
		codes := item["failureCodes"].(map[string]any)
		reasons := item["stallReasons"].(map[string]any)
		if codes["renderer_failure"] != float64(1) || codes["restart_renderer_process"] != float64(1) ||
			reasons["renderer_not_responding"] != float64(1) || reasons["other"] != float64(1) || len(reasons) != 2 {
			t.Fatalf("failure diagnostics = %v", item)
		}
	}
	if strings.Contains(string(requests[0].Body), "private-zone-name") || strings.Contains(string(requests[0].Body), "private-item-id") {
		t.Fatal("private Activity metadata leaked")
	}
	connectivity := reliability["connectivity"].(map[string]any)
	if connectivity["requests"] != float64(4*3*12) {
		t.Fatalf("connectivity = %v", connectivity)
	}
	features := document["features"].(map[string]any)
	plugins := features["plugins"].(map[string]any)
	if plugins["private"] != float64(2) || len(plugins["marketplace"].([]any)) != 0 {
		t.Fatalf("without a catalog no package may be named: %v", plugins)
	}

	status := mustStatus(t, service)
	if status.Reporting.Status != StatusSent || status.Reporting.LastSuccessAt == nil || status.Reporting.NextReportAt == nil || !status.Reporting.NextReportAt.After(time.Now()) {
		t.Fatalf("after send: %+v", status.Reporting)
	}
	// The window is done; a second pass does not send it again.
	service.Tick(bg)
	if len(collector.received()) != 1 {
		t.Fatal("the same window was sent twice")
	}
}

func TestMarketplacePackagesAreNamedOnlyWhenListed(t *testing.T) {
	pool := testPool(t)
	seed(t, pool)
	service := newTestService(t, pool, "", func(c *Config) {
		c.Listed = func(_ context.Context, id string) bool { return id == "org.tilecast.public" }
	})
	share(t, service, Categories{Installation: true, Features: true})
	body, err := service.Preview(bg, nil)
	if err != nil {
		t.Fatal(err)
	}
	document := decodeReport(t, body)
	plugins := document["features"].(map[string]any)["plugins"].(map[string]any)
	marketplace := plugins["marketplace"].([]any)
	if len(marketplace) != 1 || marketplace[0].(map[string]any)["id"] != "org.tilecast.public" || plugins["private"] != float64(1) {
		t.Fatalf("plugins = %v", plugins)
	}
}

func TestPreviewMatchesTransmission(t *testing.T) {
	pool := testPool(t)
	seed(t, pool)
	collector := newFakeCollector(t)
	service := newTestService(t, pool, collector.server.URL)
	share(t, service, Categories{Installation: true, Features: true})
	// Put a pending report in place so preview and send share the report ID.
	collector.set(http.StatusServiceUnavailable, "", "")
	makeDue(t, pool)
	service.Tick(bg)
	// The retry must retain its original window even after midnight passes.
	later := time.Now().UTC().Truncate(24 * time.Hour).Add(25 * time.Hour)
	service.now = func() time.Time { return later }
	preview, err := service.Preview(bg, nil)
	if err != nil {
		t.Fatal(err)
	}
	collector.set(http.StatusAccepted, "", "")
	if _, err := service.SendNow(bg, nil); err != nil {
		t.Fatal(err)
	}
	requests := collector.received()
	sent := requests[len(requests)-1].Body
	var previewDoc, sentDoc map[string]any
	_ = json.Unmarshal(preview, &previewDoc)
	_ = json.Unmarshal(sent, &sentDoc)
	// Uptime and recent counters may move between the two calls; the shape,
	// identity, window and categories must be identical.
	for _, key := range []string{"installationId", "reportId", "window", "categories", "schema", "policy"} {
		a, _ := json.Marshal(previewDoc[key])
		b, _ := json.Marshal(sentDoc[key])
		if string(a) != string(b) {
			t.Fatalf("%s differs: preview %s, sent %s", key, a, b)
		}
	}
	if (previewDoc["reliability"] == nil) != (sentDoc["reliability"] == nil) || sentDoc["reliability"] != nil {
		t.Fatal("preview and transmission disagree on categories")
	}
}

func TestDisablingACategoryInvalidatesThePendingReport(t *testing.T) {
	pool := testPool(t)
	seed(t, pool)
	collector := newFakeCollector(t)
	service := newTestService(t, pool, collector.server.URL)
	share(t, service, Categories{Installation: true, Reliability: true, Features: true})
	if _, err := pool.Exec(bg, `UPDATE mosaic_state SET reliability_enabled_at=now()-interval '3 days'`); err != nil {
		t.Fatal(err)
	}
	collector.set(http.StatusBadGateway, "", "")
	makeDue(t, pool)
	service.Tick(bg)
	var pending *string
	_ = pool.QueryRow(bg, `SELECT pending_report_id FROM mosaic_state`).Scan(&pending)
	if pending == nil {
		t.Fatal("a failed report should stay pending")
	}
	share(t, service, Categories{Installation: true})
	_ = pool.QueryRow(bg, `SELECT pending_report_id FROM mosaic_state`).Scan(&pending)
	if pending != nil {
		t.Fatal("turning off a category kept a pending report that contains it")
	}
	collector.set(http.StatusAccepted, "", "")
	makeDue(t, pool)
	service.Tick(bg)
	requests := collector.received()
	last := decodeReport(t, requests[len(requests)-1].Body)
	if last["reliability"] != nil || last["features"] != nil {
		t.Fatal("a disabled category was transmitted")
	}
}

func TestCollectorOutageBacksOffWithoutAffectingTheServer(t *testing.T) {
	pool := testPool(t)
	collector := newFakeCollector(t)
	url := collector.server.URL
	collector.server.Close()
	service := newTestService(t, pool, url)
	share(t, service, Categories{Installation: true})
	makeDue(t, pool)
	start := time.Now()
	service.Tick(bg)
	if time.Since(start) > requestTimeout+5*time.Second {
		t.Fatal("an unreachable collector blocked the reporter")
	}
	status := mustStatus(t, service)
	if status.Reporting.Status != StatusUnavailable || status.Reporting.NextReportAt == nil || status.Reporting.NextReportAt.Before(time.Now().Add(59*time.Second)) {
		t.Fatalf("after outage: %+v", status.Reporting)
	}
	var failures int
	_ = pool.QueryRow(bg, `SELECT failure_count FROM mosaic_state`).Scan(&failures)
	if failures != 1 {
		t.Fatalf("failures = %d", failures)
	}
	// Not due yet: no tight loop.
	service.Tick(bg)
	_ = pool.QueryRow(bg, `SELECT failure_count FROM mosaic_state`).Scan(&failures)
	if failures != 1 {
		t.Fatal("the reporter retried before its backoff")
	}
}

func TestRetryAfterAndRejectionsAreRespected(t *testing.T) {
	pool := testPool(t)
	collector := newFakeCollector(t)
	service := newTestService(t, pool, collector.server.URL)
	share(t, service, Categories{Installation: true})

	collector.set(http.StatusTooManyRequests, "rate_limited", "7200")
	makeDue(t, pool)
	service.Tick(bg)
	status := mustStatus(t, service)
	if status.Reporting.Status != StatusRateLimited || status.Reporting.NextReportAt.Before(time.Now().Add(2*time.Hour-time.Minute)) {
		t.Fatalf("Retry-After ignored: %+v", status.Reporting)
	}

	collector.set(http.StatusServiceUnavailable, "ingestion_paused", "86400")
	makeDue(t, pool)
	service.Tick(bg)
	if status := mustStatus(t, service); status.Reporting.Status != StatusPaused || status.Reporting.NextReportAt.Before(time.Now().Add(23*time.Hour)) {
		t.Fatalf("kill switch ignored: %+v", status.Reporting)
	}

	collector.set(http.StatusBadRequest, "invalid_report", "")
	makeDue(t, pool)
	service.Tick(bg)
	status = mustStatus(t, service)
	if status.Reporting.Status != StatusRejected || status.Reporting.NextReportAt.Before(time.Now().Add(time.Hour)) {
		t.Fatalf("a rejected report is retried too soon: %+v", status.Reporting)
	}
	var pending *string
	_ = pool.QueryRow(bg, `SELECT pending_report_id FROM mosaic_state`).Scan(&pending)
	if pending != nil {
		t.Fatal("a rejected report stayed pending")
	}
}

func TestCollectorCanOnlyAdjustTheIntervalWithinBounds(t *testing.T) {
	pool := testPool(t)
	collector := newFakeCollector(t)
	collector.interval = 100000
	service := newTestService(t, pool, collector.server.URL)
	share(t, service, Categories{Installation: true})
	makeDue(t, pool)
	service.Tick(bg)
	if status := mustStatus(t, service); status.Reporting.IntervalHours != MaxIntervalHours {
		t.Fatalf("interval = %d", status.Reporting.IntervalHours)
	}
	collector.interval = 1
	makeDue(t, pool)
	if _, err := pool.Exec(bg, `UPDATE mosaic_state SET last_window_end=NULL`); err != nil {
		t.Fatal(err)
	}
	service.Tick(bg)
	if status := mustStatus(t, service); status.Reporting.IntervalHours != MinIntervalHours {
		t.Fatalf("interval = %d", status.Reporting.IntervalHours)
	}
}

func TestOnlyOneReplicaReports(t *testing.T) {
	pool := testPool(t)
	collector := newFakeCollector(t)
	first := newTestService(t, pool, collector.server.URL)
	second := newTestService(t, pool, collector.server.URL)
	share(t, first, Categories{Installation: true})
	makeDue(t, pool)
	var wg sync.WaitGroup
	for _, service := range []*Service{first, second, first, second} {
		wg.Add(1)
		go func(service *Service) {
			defer wg.Done()
			service.Tick(bg)
		}(service)
	}
	wg.Wait()
	if got := len(collector.received()); got != 1 {
		t.Fatalf("replicas sent %d reports", got)
	}
}

func TestDeploymentOverrideAndDevelopmentBuildsNeverReport(t *testing.T) {
	pool := testPool(t)
	collector := newFakeCollector(t)
	enabled := newTestService(t, pool, collector.server.URL)
	share(t, enabled, Categories{Installation: true})

	disabled := newTestService(t, pool, collector.server.URL, func(c *Config) { c.Disabled = true })
	if disabled.Availability() != AvailabilityDisabled {
		t.Fatal("override not applied")
	}
	status := mustStatus(t, disabled)
	if _, err := disabled.SetPreferences(bg, nil, status.Revision, DecisionShare, Categories{Installation: true, Reliability: true}, nil); !errors.Is(err, ErrDisabledByPolicy) {
		t.Fatalf("Studio overrode the deployment policy: %v", err)
	}
	if ok, _ := disabled.ClaimPrompt(bg); ok {
		t.Fatal("the prompt was offered while disabled by deployment")
	}
	development := newTestService(t, pool, "")
	demo := newTestService(t, pool, collector.server.URL, func(c *Config) { c.Demo = true })
	for _, service := range []*Service{disabled, development, demo} {
		makeDue(t, pool)
		service.Tick(bg)
		if _, err := service.SendNow(bg, nil); err == nil {
			t.Fatal("a manual report was allowed")
		}
	}
	if development.Availability() != AvailabilityDevelopmentBuild || demo.Availability() != AvailabilityDemo {
		t.Fatal("unexpected availability")
	}
	if len(collector.received()) != 0 {
		t.Fatal("a disabled, development or demo server contacted the collector")
	}
}

func TestManualReportIsRateLimited(t *testing.T) {
	pool := testPool(t)
	collector := newFakeCollector(t)
	service := newTestService(t, pool, collector.server.URL)
	share(t, service, Categories{Installation: true})
	var scheduled, after time.Time
	_ = pool.QueryRow(bg, `SELECT next_report_at FROM mosaic_state`).Scan(&scheduled)
	if _, err := service.SendNow(bg, nil); err != nil {
		t.Fatal(err)
	}
	_ = pool.QueryRow(bg, `SELECT next_report_at FROM mosaic_state`).Scan(&after)
	if !after.Equal(scheduled) {
		t.Fatalf("a manual report moved the schedule from %v to %v", scheduled, after)
	}
	if _, err := service.SendNow(bg, nil); !errors.Is(err, ErrManualRateLimited) {
		t.Fatalf("second manual report: %v", err)
	}
	if len(collector.received()) != 1 {
		t.Fatalf("requests = %d", len(collector.received()))
	}
}

func TestDeletionRetiresTheIdentity(t *testing.T) {
	pool := testPool(t)
	collector := newFakeCollector(t)
	service := newTestService(t, pool, collector.server.URL)
	ctx := bg
	if _, err := service.RequestDeletion(ctx, nil); !errors.Is(err, ErrNothingToDelete) {
		t.Fatalf("deletion with nothing sent: %v", err)
	}
	share(t, service, Categories{Installation: true})
	makeDue(t, pool)
	service.Tick(ctx)
	sent := collector.received()[0]

	collector.set(http.StatusBadGateway, "", "")
	status, err := service.RequestDeletion(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	if status.Deletion.Status != "pending" || status.IdentityAssigned {
		t.Fatalf("after a failed deletion: %+v", status.Deletion)
	}
	if _, err := service.RequestDeletion(ctx, nil); !errors.Is(err, ErrDeletionPending) {
		t.Fatalf("second deletion: %v", err)
	}
	collector.set(http.StatusOK, "", "")
	if _, err := pool.Exec(ctx, `UPDATE mosaic_state SET deletion_next_attempt_at=now()-interval '1 minute', next_report_at=now()+interval '1 day'`); err != nil {
		t.Fatal(err)
	}
	service.Tick(ctx)
	requests := collector.received()
	deletion := requests[len(requests)-1]
	if deletion.Path != deletePath || deletion.Installed != sent.Installed || deletion.Key != sent.Key {
		t.Fatalf("deletion request = %+v", deletion)
	}
	if status := mustStatus(t, service); status.Deletion.Status != "completed" {
		t.Fatalf("deletion = %+v", status.Deletion)
	}
	// Reporting stays on, under a new identity with no link to the old one.
	makeDue(t, pool)
	service.Tick(ctx)
	requests = collector.received()
	next := requests[len(requests)-1]
	if next.Path != reportsPath || next.Installed == sent.Installed || next.Key == sent.Key {
		t.Fatal("reporting after deletion reused the deleted identity")
	}
}

func TestIdentityConflictStartsANewIdentity(t *testing.T) {
	pool := testPool(t)
	collector := newFakeCollector(t)
	service := newTestService(t, pool, collector.server.URL)
	share(t, service, Categories{Installation: true})
	collector.set(http.StatusConflict, "identity_conflict", "")
	makeDue(t, pool)
	service.Tick(bg)
	first := collector.received()[0].Installed
	collector.set(http.StatusAccepted, "", "")
	makeDue(t, pool)
	service.Tick(bg)
	requests := collector.received()
	if requests[len(requests)-1].Installed == first {
		t.Fatal("the conflicting identity was reused")
	}
	if status := mustStatus(t, service); status.Reporting.Status != StatusSent {
		t.Fatalf("status = %s", status.Reporting.Status)
	}
}

func TestCountersNeverIncludeTimeBeforeConsent(t *testing.T) {
	pool := testPool(t)
	seed(t, pool)
	service := newTestService(t, pool, "")
	share(t, service, Categories{Installation: true, Reliability: true, Features: true})
	// Consent was given just now: yesterday's rollups and commands predate it.
	body, err := service.Preview(bg, &Categories{Installation: true, Reliability: true, Features: true})
	if err != nil {
		t.Fatal(err)
	}
	_ = body
	collector := newFakeCollector(t)
	sender := newTestService(t, pool, collector.server.URL)
	makeDue(t, pool)
	sender.Tick(bg)
	document := decodeReport(t, collector.received()[0].Body)
	if document["reliability"] != nil {
		t.Fatal("reliability counters from before consent were sent")
	}
	if usage := document["features"].(map[string]any)["usage"]; usage != nil {
		t.Fatalf("feature usage counters from before consent were sent: %v", usage)
	}
}

func TestPlaybackReleaseBreakdownPreservesLegacyRemainder(t *testing.T) {
	pool := testPool(t)
	seed(t, pool)
	yesterday := time.Now().UTC().Truncate(24 * time.Hour).Add(-24 * time.Hour)
	bucket := yesterday.Add(10 * time.Hour)
	var screenID string
	if err := pool.QueryRow(bg, `SELECT id::text FROM screens WHERE name='Lobby Secret Screen'`).Scan(&screenID); err != nil {
		t.Fatal(err)
	}
	// Two releases in one bucket, plus unversioned historical observations.
	for _, version := range []string{"1.5.0", "1.6.0"} {
		if _, err := pool.Exec(bg, `INSERT INTO screen_telemetry_playback_releases
			(screen_id,bucket_start,player_family,player_version,samples,healthy_playback_seconds,stalled_playback_seconds,black_output_seconds,dropped_frames,jank_frame_count)
			VALUES($1,$2,'edge',$3,2,54,4,2,1,1)`, screenID, bucket, version); err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(bg, `DELETE FROM screen_telemetry_playback_releases WHERE screen_id=$1 AND bucket_start=$2`, screenID, bucket)
	})
	registry := DefaultRegistry()
	c := collector{db: pool, registry: registry}
	window := Window{Start: bucket, End: bucket.Add(2 * time.Hour)}
	report := newReport(registry, registry.Policy, "AAAAAAAAAAAAAAAAAAAAAA", "BBBBBBBBBBBBBBBBBBBBBB", window,
		[]string{CategoryInstallation, CategoryReliability})
	if err := c.reliability(bg, report, window, false); err != nil {
		t.Fatal(err)
	}
	items := map[string]map[string]any{}
	for _, raw := range report.Document()["reliability"].(map[string]any)["playback"].([]any) {
		item := raw.(map[string]any)
		items[item["family"].(string)+"/"+item["version"].(string)] = item
	}
	for key, seconds := range map[string]int64{"edge/1.5.0": 60, "edge/1.6.0": 60, "edge/other": 780} {
		if items[key] == nil || items[key]["observed"] != seconds || items[key]["screens"] != int64(1) {
			t.Fatalf("breakdown %s = %+v; want %d seconds and one screen", key, items[key], seconds)
		}
	}
	for _, version := range []string{"1.5.0", "1.6.0"} {
		if _, ok := items["edge/"+version]["events"]; ok {
			t.Fatalf("unversioned Activity events attributed to release %s", version)
		}
	}
	if items["edge/other"]["events"].(map[string]any)["renderer.failure"] != int64(1) {
		t.Fatal("unversioned Activity event was lost")
	}
	// The producing release is independent of the current screen and rollup.
	var activityIDs []uuid.UUID
	t.Cleanup(func() {
		for _, id := range activityIDs {
			if _, err := pool.Exec(bg, `DELETE FROM player_activity_events WHERE id=$1`, id); err != nil {
				t.Errorf("clean up Activity fixture: %v", err)
			}
		}
	})
	for _, version := range []string{"1.5.0", "1.6.0", "private-build-secret"} {
		eventID := uuid.New()
		activityIDs = append(activityIDs, eventID)
		if _, err := pool.Exec(bg, `INSERT INTO player_activity_events(id,screen_id,event_type,category,severity,occurred_at,player_timezone,result,failure_code,metadata)
			VALUES($1,$2,'renderer.failure','playback','error',$3,'UTC','failed','renderer_failure',jsonb_build_object('observedPlayerFamily','edge','observedPlayerVersion',$4::text))`, eventID, screenID, bucket.Add(time.Hour), version); err != nil {
			t.Fatal(err)
		}
	}
	updated := newReport(registry, registry.Policy, "AAAAAAAAAAAAAAAAAAAAAA", "BBBBBBBBBBBBBBBBBBBBBB", window, []string{CategoryInstallation, CategoryReliability})
	if err := c.reliability(bg, updated, window, false); err != nil {
		t.Fatal(err)
	}
	for _, metric := range []string{"playback", "failureDiagnostics"} {
		found := map[string]int64{}
		for _, raw := range updated.Document()["reliability"].(map[string]any)[metric].([]any) {
			item := raw.(map[string]any)
			if item["family"] != "edge" {
				continue
			}
			if events, ok := item["events"].(map[string]any); ok {
				if count, ok := events["renderer.failure"].(int64); ok {
					found[item["version"].(string)] = count
				}
			}
		}
		if found["1.5.0"] != 1 || found["1.6.0"] != 1 || found["other"] != 2 || len(found) != 3 {
			t.Fatalf("%s release counts: %v", metric, found)
		}
	}
	// Upgraded Servers must continue to report under the previously accepted
	// policy without linking Activity codes or counts to a release.
	legacy := newReport(registry, 2, "AAAAAAAAAAAAAAAAAAAAAA", "BBBBBBBBBBBBBBBBBBBBBB", window, []string{CategoryInstallation, CategoryReliability})
	if err := c.reliability(bg, legacy, window, false); err != nil {
		t.Fatal(err)
	}
	for _, metric := range []string{"playback", "failureDiagnostics"} {
		var failures int64
		for _, raw := range legacy.Document()["reliability"].(map[string]any)[metric].([]any) {
			item := raw.(map[string]any)
			if item["family"] != "edge" {
				continue
			}
			if events, ok := item["events"].(map[string]any); ok {
				if item["version"] != OtherValue {
					t.Fatalf("policy 2 %s leaked a named Activity release: %v", metric, item)
				}
				if count, ok := events["renderer.failure"].(int64); ok {
					failures += count
				}
			}
		}
		if failures != 4 {
			t.Fatalf("policy 2 %s lost family-only failures: %d", metric, failures)
		}
	}
	if _, err := legacy.Encode(); err != nil {
		t.Fatal(err)
	}
	if _, err := updated.Encode(); err != nil {
		t.Fatal(err)
	}
	if _, err := report.Encode(); err != nil {
		t.Fatal(err)
	}

}

func TestReleaseLinkedDiagnosticsRequirePolicyReview(t *testing.T) {
	pool := testPool(t)
	service := newTestService(t, pool, "")
	choice := Categories{Installation: true, Reliability: true}
	share(t, service, choice)
	if _, err := pool.Exec(bg, `UPDATE mosaic_state SET policy_version=2, reliability_enabled_at=now()-interval '3 days'`); err != nil {
		t.Fatal(err)
	}
	upgraded := newTestService(t, pool, "")
	now := time.Now().UTC().Truncate(time.Second)
	upgraded.now = func() time.Time { return now }
	status := mustStatus(t, upgraded)
	if !status.ReviewRequired || status.PolicyVersion != 2 || status.CurrentPolicyVersion != 3 || status.Consent != "enabled" {
		t.Fatalf("upgrade did not request review: %+v", status)
	}
	// Saving unrelated preferences must neither accept the new policy nor
	// discard observations already covered by policy 2.
	var originalEnabledAt time.Time
	if err := pool.QueryRow(bg, `SELECT reliability_enabled_at FROM mosaic_state WHERE singleton`).Scan(&originalEnabledAt); err != nil {
		t.Fatal(err)
	}
	choice.Features = true
	saved, err := upgraded.SetPreferences(bg, nil, status.Revision, DecisionShare, choice, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !saved.ReviewRequired || saved.PolicyVersion != 2 || saved.Categories != choice {
		t.Fatalf("ordinary save accepted the expanded policy: %+v", saved)
	}
	var savedEnabledAt time.Time
	if err := pool.QueryRow(bg, `SELECT reliability_enabled_at FROM mosaic_state WHERE singleton`).Scan(&savedEnabledAt); err != nil {
		t.Fatal(err)
	}
	if !savedEnabledAt.Equal(originalEnabledAt) {
		t.Fatalf("ordinary save restarted the consented window: %v", savedEnabledAt)
	}
	preview, err := upgraded.Preview(bg, nil)
	if err != nil {
		t.Fatal(err)
	}
	var document map[string]any
	if err := json.Unmarshal(preview, &document); err != nil || document["policy"] != float64(2) {
		t.Fatalf("ordinary save changed the report policy: %s (%v)", preview, err)
	}
	stale := 2
	if _, err := upgraded.SetPreferences(bg, nil, saved.Revision, DecisionShare, choice, &stale); !errors.Is(err, ErrPolicyReviewRequired) {
		t.Fatalf("accepted a stale reviewed policy: %v", err)
	}
	if unchanged := mustStatus(t, upgraded); unchanged.Revision != saved.Revision || unchanged.PolicyVersion != 2 {
		t.Fatalf("stale review changed the decision: %+v", unchanged)
	}
	status = share(t, upgraded, choice)
	if status.ReviewRequired || status.PolicyVersion != 3 {
		t.Fatalf("policy review not accepted: %+v", status)
	}
	var enabledAt time.Time
	if err := pool.QueryRow(bg, `SELECT reliability_enabled_at FROM mosaic_state WHERE singleton`).Scan(&enabledAt); err != nil {
		t.Fatal(err)
	}
	if !enabledAt.Equal(now) {
		t.Fatalf("newly eligible observations predate consent: %v, want %v", enabledAt, now)
	}
}
