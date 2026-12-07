package server_test

import (
	"context"
	"crypto/md5"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/pluginharness"
	emergencyalerts "github.com/tilecast/tilecast/plugins/emergency-alerts"
	"github.com/tilecast/tilecast/plugins/emergency-alerts/server"
)

// The last schema of Emergency Alerts on Plugin API 1.
const legacySchema = 156

type legacyInstallation struct {
	lobby, gym, group, playlist, managed uuid.UUID
	mixed, ticker, builtin               uuid.UUID
	activationExpires                    time.Time
}

// seedLegacy writes what an installation running Emergency Alerts on
// Plugin API 1 holds: a polling monitor, rules of each kind, a rule that
// targets a screen and a group, and a live ticker alert.
func seedLegacy(t *testing.T, seeded *legacyInstallation) func(context.Context, *pgxpool.Pool) (uuid.UUID, uuid.UUID) {
	return func(ctx context.Context, pool *pgxpool.Pool) (uuid.UUID, uuid.UUID) {
		exec := func(query string, args ...any) {
			t.Helper()
			if _, err := pool.Exec(ctx, query, args...); err != nil {
				t.Fatalf("%s: %v", strings.Join(strings.Fields(query)[0:3], " "), err)
			}
		}
		org, owner := uuid.New(), uuid.New()
		exec(`TRUNCATE organization_settings,users,plugin_installations CASCADE`)
		exec(`INSERT INTO organization_settings(singleton,organization_name,id) VALUES(TRUE,'Upgraded',$1)`, org)
		exec(`INSERT INTO users(id,name,username,password_hash,role,active) VALUES($1,'Owner','upgrade-owner','unused','owner',TRUE)`, owner)
		exec(`INSERT INTO user_content_access(user_id,library_mode,tag_mode) VALUES($1,'all','all')`, owner)
		exec(`INSERT INTO user_screen_access(user_id,mode) VALUES($1,'all')`, owner)
		exec(`INSERT INTO plugin_installations(organization_id,plugin_id,installed_by) VALUES($1,'emergency_alerts',$2)`, org, owner)
		screen := func(name string) uuid.UUID {
			id := uuid.New()
			exec(`INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,
				android_version,player_version,screen_width,screen_height,density,locale,timezone)
				VALUES($1,$2,$3,$4,'linux','Test','Display','Test','1',1920,1080,1,'en-US','UTC')`, id, org, uuid.NewString(), name)
			exec(`INSERT INTO screen_manifest_state(screen_id) VALUES($1)`, id)
			return id
		}
		seeded.lobby, seeded.gym = screen("Lobby"), screen("Gym")
		seeded.group = uuid.New()
		exec(`INSERT INTO screen_groups(id,organization_id,name,created_by) VALUES($1,$2,'Upstairs',$3)`, seeded.group, org, owner)
		exec(`INSERT INTO screen_group_memberships(screen_group_id,screen_id,added_by) VALUES($1,$2,$3)`, seeded.group, seeded.gym, owner)

		asset := uuid.New()
		exec(`INSERT INTO assets(id,organization_id,name,type,original_filename,detected_mime_type,sha256,original_size,width,height,processing_status,created_by)
			VALUES($1,$2,'Alert image','image','alert.png','image/png',$3,100,1920,1080,'ready',$4)`, asset, org, make([]byte, 32), owner)
		exec(`INSERT INTO asset_variants(id,asset_id,kind,storage_provider,storage_key,mime_type,file_size,sha256,width,height,player_compatible)
			VALUES($1,$2,'original','local','originals/alert','image/png',100,$3,1920,1080,TRUE)`, uuid.New(), asset, make([]byte, 32))
		seeded.playlist, seeded.managed = uuid.New(), uuid.New()
		exec(`INSERT INTO playlists(id,organization_id,name,created_by) VALUES($1,$2,'Alert playlist',$3)`, seeded.playlist, org, owner)
		exec(`INSERT INTO playlist_items(id,playlist_id,asset_id,position,duration_ms) VALUES($1,$2,$3,0,10000)`, uuid.New(), seeded.playlist, asset)
		exec(`INSERT INTO playlists(id,organization_id,name,created_by,system_managed) VALUES($1,$2,'NWS emergency presentation',$3,TRUE)`, seeded.managed, org, owner)

		exec(`INSERT INTO alert_monitor(singleton,enabled,areas,zones,poll_interval_seconds,updated_by)
			VALUES(TRUE,TRUE,'{OH}','{OHC049}',300,$1)
			ON CONFLICT(singleton) DO UPDATE SET enabled=TRUE,areas='{OH}',zones='{OHC049}',poll_interval_seconds=300,updated_by=$1`, owner)
		seeded.mixed, seeded.ticker, seeded.builtin = uuid.New(), uuid.New(), uuid.New()
		exec(`INSERT INTO alert_rules(id,organization_id,name,enabled,position,event_names,minimum_severity,minimum_urgency,response_mode,
			presentation_mode,playlist_id,maximum_duration_minutes,created_by)
			VALUES($1,$2,'Mixed',TRUE,0,'{Tornado Warning}','Severe','Expected','takeover','playlist',$3,240,$4)`, seeded.mixed, org, seeded.playlist, owner)
		exec(`INSERT INTO alert_rule_targets(rule_id,target_type,screen_id) VALUES($1,'screen',$2)`, seeded.mixed, seeded.lobby)
		exec(`INSERT INTO alert_rule_targets(rule_id,target_type,screen_group_id) VALUES($1,'group',$2)`, seeded.mixed, seeded.group)
		exec(`INSERT INTO alert_rules(id,organization_id,name,enabled,position,event_names,minimum_severity,minimum_urgency,response_mode,
			maximum_duration_minutes,ticker_display_mode,ticker_height_px,ticker_speed,created_by)
			VALUES($1,$2,'Watch ticker',TRUE,1,'{}','Moderate','Future','ticker',360,'overlay',140,'slow',$3)`, seeded.ticker, org, owner)
		exec(`INSERT INTO alert_rule_targets(rule_id,target_type,screen_id) VALUES($1,'screen',$2)`, seeded.ticker, seeded.gym)
		exec(`INSERT INTO alert_rules(id,organization_id,name,enabled,position,event_names,minimum_severity,minimum_urgency,response_mode,
			presentation_mode,playlist_id,managed_playlist_id,maximum_duration_minutes,created_by)
			VALUES($1,$2,'Built-in',FALSE,2,'{Flood Warning}','Severe','Expected','takeover','builtin',$3,$3,360,$4)`, seeded.builtin, org, seeded.managed, owner)
		exec(`INSERT INTO alert_rule_targets(rule_id,target_type,screen_id) VALUES($1,'screen',$2)`, seeded.builtin, seeded.lobby)

		seeded.activationExpires = time.Now().UTC().Add(2 * time.Hour).Truncate(time.Second)
		exec(`INSERT INTO alert_activations(alert_id,rule_id,event,headline,severity,urgency,area_description,expires_at,response_mode)
			VALUES('alert-old',$1,'Wind Advisory','Gusts to 50 mph','Moderate','Expected','Franklin County',$2,'ticker')`, seeded.ticker, seeded.activationExpires)
		return org, owner
	}
}

// An installation that ran Emergency Alerts on Plugin API 1 keeps its
// rules, their IDs and targets, its monitor, its live alert, and its
// polling after the upgrade, with no operator step.
func TestUpgradeFromPluginAPI1(t *testing.T) {
	var seeded legacyInstallation
	nws := &fakeNWS{alerts: `{"features":[]}`, county: `{"features":[]}`, forecast: `{"features":[]}`}
	network := pluginharness.NewFakeNetwork(t, "api.weather.gov")
	network.Serve("api.weather.gov", nws)
	clock := pluginharness.NewClock(time.Now().UTC().Truncate(time.Second))
	p := emergencyalerts.New().(*server.Plugin)
	p.Now = clock.Now
	h := pluginharness.New(t, p, pluginharness.Network(network), pluginharness.Clock(clock),
		pluginharness.UpgradeFrom(legacySchema, seedLegacy(t, &seeded)))
	e := &env{t: t, h: h, plugin: p, nws: nws, clock: clock}

	// The rules keep their IDs. The mixed rule keeps its screen and a new
	// rule takes its group.
	groups := uuid.UUID(md5.Sum([]byte(seeded.mixed.String() + ":groups")))
	listed := h.Serve("viewer", http.MethodGet, rulesPath, "")
	if listed.Status != http.StatusOK {
		t.Fatalf("rules = %d %v", listed.Status, listed.Body)
	}
	ids := []string{}
	for _, item := range listed.Data()["items"].([]any) {
		ids = append(ids, item.(map[string]any)["id"].(string))
	}
	for _, id := range []uuid.UUID{seeded.mixed, groups, seeded.ticker, seeded.builtin} {
		if !slices.Contains(ids, id.String()) {
			t.Fatalf("rule %s is missing after the upgrade: %v", id, ids)
		}
	}
	read := func(id uuid.UUID) map[string]any {
		t.Helper()
		r := h.Serve("viewer", http.MethodGet, rulesPath+"/"+id.String(), "")
		if r.Status != http.StatusOK {
			t.Fatalf("rule %s = %d %v", id, r.Status, r.Body)
		}
		return r.Data()
	}
	mixed := read(seeded.mixed)
	if mixed["targetScope"] != "screens" || fmt.Sprint(mixed["targetIds"]) != fmt.Sprint([]any{seeded.lobby.String()}) ||
		mixed["presentationMode"] != "playlist" || mixed["playlistId"] != seeded.playlist.String() || mixed["maximumDurationMinutes"] != float64(240) {
		t.Fatalf("mixed rule = %v", mixed)
	}
	split := read(groups)
	if split["name"] != "Mixed (groups)" || split["targetScope"] != "sync_groups" || fmt.Sprint(split["targetIds"]) != fmt.Sprint([]any{seeded.group.String()}) ||
		split["playlistId"] != seeded.playlist.String() {
		t.Fatalf("group rule = %v", split)
	}
	ticker := read(seeded.ticker)
	if ticker["responseMode"] != "ticker" || ticker["tickerDisplayMode"] != "overlay" || ticker["tickerHeightPx"] != float64(140) ||
		ticker["tickerSpeed"] != "slow" || ticker["minimumUrgency"] != "Future" || ticker["presentationMode"] != "builtin" {
		t.Fatalf("ticker rule = %v", ticker)
	}
	if builtin := read(seeded.builtin); builtin["enabled"] != false || builtin["playlistId"] != nil {
		t.Fatalf("built-in rule = %v", builtin)
	}
	if n := e.queryInt(`SELECT count(*) FROM alert_rule_presentations WHERE rule_id=$1 AND playlist_id=$2`, seeded.builtin, seeded.managed); n != 1 {
		t.Fatal("the built-in presentation did not stay with its rule")
	}

	// The monitor became settings with a connection.
	settings := h.Serve("viewer", http.MethodGet, settingsPath, "")
	values, _ := settings.Data()["values"].(map[string]any)
	if values["enabled"] != true || fmt.Sprint(values["areas"]) != "[OH]" || fmt.Sprint(values["zones"]) != "[OHC049]" ||
		values["pollIntervalSeconds"] != float64(300) || values["connection"] == nil {
		t.Fatalf("settings = %v", settings.Data())
	}
	if n := e.queryInt(`SELECT count(*) FROM plugin_connections WHERE id=$1 AND definition_id='nws'`, values["connection"]); n != 1 {
		t.Fatal("the settings do not choose the NWS connection")
	}

	// The live alert is still on its screen.
	if bar := e.ticker(seeded.gym); bar == nil || bar.Event != "Wind Advisory" || bar.DisplayMode != "overlay" || !bar.ExpiresAt.Equal(seeded.activationExpires) {
		t.Fatalf("gym bar after the upgrade = %+v", bar)
	}

	// Polling resumes on its own.
	nws.set(feature("alert-old", "Wind Advisory", "Moderate", "Gusts to 50 mph", seeded.activationExpires),
		feature("alert-new", "Tornado Warning", "Extreme", "Take shelter now", clock.Now().Add(time.Hour)))
	if n := e.queryInt(`SELECT count(*) FROM plugin_deliveries WHERE plugin_id='emergency_alerts' AND kind='timer' AND source='poll' AND state='pending'`); n != 1 {
		t.Fatalf("pending poll timers after the upgrade = %d", n)
	}
	// The migration made the timer due when it ran, after this clock was
	// set.
	clock.Advance(time.Minute)
	h.RunTimers()
	if nws.count() == 0 {
		t.Fatal("the upgraded monitor did not poll")
	}
	if request := nws.last(); request.URL.Query().Get("zone") != "OHC049" && request.URL.Query().Get("area") != "OH" {
		t.Fatalf("poll query = %s", request.URL.RawQuery)
	}
	if n := e.queryInt(`SELECT count(*) FROM alert_activations WHERE alert_id='alert-old' AND rule_id=$1 AND cleared_at IS NULL`, seeded.ticker); n != 1 {
		t.Fatal("the live alert was not carried through the first poll")
	}
	for _, rule := range []uuid.UUID{seeded.mixed, groups} {
		e.takeover("alert-new", rule)
	}
	if h.ShownTakeover(seeded.lobby) == uuid.Nil || h.ShownTakeover(seeded.gym) == uuid.Nil {
		t.Fatal("the upgraded rules did not take over their screens")
	}
	if health := e.queryString(`SELECT monitoring::text||'/'||enabled_rules FROM alert_monitor`); health != "true/3" {
		t.Fatalf("health = %s", health)
	}
}

// A disabled legacy monitor may still have a live activation. Migration
// must schedule expiry cleanup without requiring another settings save.
func TestUpgradeDisabledMonitorClearsExpiredAlert(t *testing.T) {
	var seeded legacyInstallation
	nws := &fakeNWS{alerts: `{"features":[]}`}
	network := pluginharness.NewFakeNetwork(t, "api.weather.gov")
	network.Serve("api.weather.gov", nws)
	clock := pluginharness.NewClock(time.Now().UTC().Truncate(time.Second))
	p := emergencyalerts.New().(*server.Plugin)
	p.Now = clock.Now
	seed := func(ctx context.Context, pool *pgxpool.Pool) (uuid.UUID, uuid.UUID) {
		org, owner := seedLegacy(t, &seeded)(ctx, pool)
		if _, err := pool.Exec(ctx, `UPDATE alert_monitor SET enabled=FALSE WHERE singleton`); err != nil {
			t.Fatal(err)
		}
		return org, owner
	}
	h := pluginharness.New(t, p, pluginharness.Network(network), pluginharness.Clock(clock),
		pluginharness.UpgradeFrom(legacySchema, seed))
	e := &env{t: t, h: h, plugin: p, nws: nws, clock: clock}
	if n := e.queryInt(`SELECT count(*) FROM plugin_deliveries WHERE plugin_id='emergency_alerts' AND kind='timer' AND source='poll' AND state='pending'`); n != 1 {
		t.Fatalf("pending expiry cleanup timers = %d", n)
	}
	clock.Advance(3 * time.Hour)
	h.RunTimers()
	if n := e.queryInt(`SELECT count(*) FROM alert_activations WHERE alert_id='alert-old' AND cleared_at IS NULL`); n != 0 {
		t.Fatal("expired activation remained active")
	}
	if nws.count() != 0 {
		t.Fatal("disabled monitor contacted NWS")
	}
}
