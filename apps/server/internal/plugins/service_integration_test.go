package plugins

import (
	"context"
	bundled "github.com/tilecast/tilecast/plugins"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/database"
	emergency "github.com/tilecast/tilecast/plugins/emergency-alerts/server"
)

func TestCatalogAndAlertTickerProjection(t *testing.T) {
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	lockPool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer lockPool.Close()
	lock, err := lockPool.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Release()
	if _, err = lock.Exec(ctx, `SELECT pg_advisory_lock(7421999)`); err != nil {
		t.Fatal(err)
	}
	defer lock.Exec(ctx, `SELECT pg_advisory_unlock(7421999)`) //nolint:errcheck
	if err = database.Migrate(ctx, databaseURL); err != nil {
		t.Fatal(err)
	}
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err = pool.Exec(ctx, `TRUNCATE organization_settings,users CASCADE`); err != nil {
		t.Fatal(err)
	}
	organizationID, userID, locationID, groupID := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	targetedScreen, otherScreen := uuid.New(), uuid.New()
	if _, err = pool.Exec(ctx, `INSERT INTO organization_settings(singleton,organization_name,id) VALUES(TRUE,'Plugin Test',$1)`, organizationID); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, `INSERT INTO users(id,name,username,password_hash,role,active) VALUES($1,'Owner','plugin-owner','unused','owner',TRUE)`, userID); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, `INSERT INTO locations(id,organization_id,name) VALUES($1,$2,'Cafeteria')`, locationID, organizationID); err != nil {
		t.Fatal(err)
	}
	for _, record := range []struct {
		id       uuid.UUID
		location *uuid.UUID
		name     string
	}{{targetedScreen, &locationID, "Cafeteria"}, {otherScreen, nil, "Lobby"}} {
		if _, err = pool.Exec(ctx, `INSERT INTO screens(id,organization_id,player_installation_id,name,location_id,platform,
			device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone)
			VALUES($1,$2,$3,$4,$5,'linux','Test','Display','Linux','1',1920,1080,1,'en-US','UTC')`,
			record.id, organizationID, uuid.NewString(), record.name, record.location); err != nil {
			t.Fatal(err)
		}
		if _, err = pool.Exec(ctx, `INSERT INTO screen_manifest_state(screen_id) VALUES($1)`, record.id); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = pool.Exec(ctx, `INSERT INTO screen_groups(id,organization_id,name,created_by) VALUES($1,$2,'Lunch screens',$3)`, groupID, organizationID, userID); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, `INSERT INTO screen_group_memberships(screen_group_id,screen_id,added_by) VALUES($1,$2,$3)`, groupID, targetedScreen, userID); err != nil {
		t.Fatal(err)
	}

	service := NewService(pool, nil)
	installPluginsForTest(t, pool, "emergency_alerts")

	// The catalog is the list of what Tilecast can do. Emergency Alerts belongs
	// in it whether or not this installation has configured any of it, which is
	// what moving it out of Settings and into Plugins means.
	catalog, err := service.Catalog(ctx)
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]CatalogPlugin{}
	for _, item := range catalog.Items {
		byID[item.ID] = item
	}
	if len(catalog.Items) != len(bundled.Bundled()) || byID["bell_schedule"].Name == "" || byID["countdown_bar"].Name == "" || byID["emergency_alerts"].Name == "" || byID["now_serving"].Name == "" || byID["planning_center"].Name == "" ||
		byID["forms"].Name == "" || byID["room_sign"].Name == "" || byID["menu_board"].Name == "" {
		t.Fatalf("catalog = %+v, want Bell Schedule, Countdown Bar, Emergency Alerts, Forms, Now Serving, Planning Center, Room Sign, and Square Menu Board", catalog.Items)
	}
	if _, listed := byID["dependency_graph"]; listed {
		t.Fatal("Dependency Graph is a system tool, not an installable plugin")
	}
	if alerts := byID["emergency_alerts"]; !alerts.Installed || alerts.Active || alerts.Configured || alerts.InstanceCount != 0 {
		t.Fatalf("unconfigured Emergency Alerts = %+v, want installed, inactive, with no rules", alerts)
	}
	if forms := byID["forms"]; forms.Installed || forms.Active || forms.InstanceCount != 0 {
		t.Fatalf("uninstalled Forms = %+v, want not installed with no forms", forms)
	}
	graph, err := service.DependencyGraph(ctx, []uuid.UUID{targetedScreen, otherScreen})
	if err != nil {
		t.Fatal(err)
	}
	var groupContainsScreen bool
	for _, edge := range graph.Edges {
		if edge.FromType == "screen_group" && edge.FromID == groupID &&
			edge.ToType == "screen" && edge.ToID == targetedScreen &&
			edge.Relationship == "contains" {
			groupContainsScreen = true
			break
		}
	}
	if !groupContainsScreen {
		t.Fatalf("dependency graph omitted sync group membership: %+v", graph.Edges)
	}
	// The migration seeds the singleton row, but this test truncates users, and
	// TRUNCATE ... CASCADE reaches every table referencing it.
	if _, err = pool.Exec(ctx, `INSERT INTO alert_monitor(singleton,enabled,monitoring,enabled_rules) VALUES(TRUE,TRUE,TRUE,1)
		ON CONFLICT(singleton) DO UPDATE SET enabled=TRUE,monitoring=TRUE,enabled_rules=1`); err != nil {
		t.Fatal(err)
	}
	// Alert rules are Plugin Manifest API 3 instances of the kind "rule".
	alertRuleID := uuid.New()
	if _, err = pool.Exec(ctx, `INSERT INTO plugin_instances(id,organization_id,plugin_id,kind,name,enabled,priority,target_scope,configuration,created_by,updated_by)
		VALUES($1,$2,'emergency_alerts','rule','Tornado Warning',TRUE,0,'screens',$3,$4,$4)`,
		alertRuleID, organizationID, `{"eventNames":["Tornado Warning"],"minimumSeverity":"Severe","minimumUrgency":"Expected","responseMode":"ticker","presentationMode":"builtin","maximumDurationMinutes":360,"tickerDisplayMode":"push","tickerHeightPx":120,"tickerSpeed":"fast"}`,
		userID); err != nil {
		t.Fatal(err)
	}
	catalog, err = service.Catalog(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range catalog.Items {
		if item.ID != "emergency_alerts" {
			continue
		}
		// Monitoring is what "active" means here; the rules are the instances.
		if !item.Active || !item.Configured || item.InstanceCount != 1 {
			t.Fatalf("configured Emergency Alerts = %+v, want active with one rule", item)
		}
	}
	// The Plugins page reads the store, which must report the same status.
	entry, err := service.StoreEntry(ctx, "emergency_alerts")
	if err != nil {
		t.Fatal(err)
	}
	store, err := service.Store(ctx)
	if err != nil {
		t.Fatal(err)
	}
	listed := []StoreEntry{entry}
	for _, item := range store.Items {
		if item.PackageID == "emergency_alerts" {
			listed = append(listed, item)
		}
	}
	if len(listed) != 2 {
		t.Fatalf("Emergency Alerts store entries = %d, want 2", len(listed))
	}
	for _, item := range listed {
		if item.Plugin == nil || !item.Plugin.Active || !item.Plugin.Configured || item.Plugin.InstanceCount != 1 {
			t.Fatalf("store Emergency Alerts = %+v, want active with one rule", item.Plugin)
		}
	}

	// A live alert answered with a bar reaches the screen through the same plugin
	// array as a Countdown Bar, with its message composed from the alert itself.
	if _, err = pool.Exec(ctx, `INSERT INTO plugin_instance_targets(instance_id,target_type,target_id) VALUES($1,'screens',$2)`,
		alertRuleID, targetedScreen); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, `INSERT INTO alert_activations(alert_id,rule_id,event,headline,area_description,instruction,severity,urgency,response_mode,expires_at)
		VALUES('alert-1',$1,'Tornado Warning','Tornado observed','Franklin County','Move to an interior room.','Extreme','Immediate','ticker',now()+interval '30 minutes')`,
		alertRuleID); err != nil {
		t.Fatal(err)
	}
	withTicker, err := service.ManifestForScreen(ctx, targetedScreen)
	if err != nil {
		t.Fatal(err)
	}
	var ticker *emergency.TickerState
	for _, plugin := range withTicker {
		if config, ok := plugin.Config.(emergency.TickerState); ok && plugin.Type == "alert_ticker" {
			if plugin.ID != alertRuleID {
				t.Fatalf("ticker plugin id = %s, want the rule that raised it", plugin.ID)
			}
			ticker = &config
		}
	}
	if ticker == nil {
		t.Fatalf("no alert ticker in manifest: %#v", withTicker)
	}
	if ticker.Message != "Tornado Warning — Tornado observed — Franklin County — Move to an interior room." ||
		ticker.Severity != "Extreme" || ticker.DisplayMode != "push" ||
		ticker.HeightPX != 120 || ticker.Speed != "fast" || ticker.Priority != 1000 {
		t.Fatalf("alert ticker config = %#v", *ticker)
	}
	// A Server-first upgrade must also carry the legacy ticker to Players
	// reporting plugin.host@2, with no duplicate v2 ticker state.
	hosted, err := service.ManifestForPluginHost(ctx, targetedScreen)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, entry := range hosted {
		if entry.Type == "alert_ticker" && entry.ID == alertRuleID {
			found = true
		}
	}
	if !found {
		t.Fatal("a plugin.host@2 Player lost its emergency ticker")
	}
	states, err := service.PlayerStateForScreen(ctx, targetedScreen, map[string]int{"player.clock": 1, "player.surface": 1})
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range states {
		if entry.StateType == "alert_ticker" {
			t.Fatal("duplicate emergency ticker in plugin_state")
		}
	}
	// An untargeted screen is not carrying someone else's emergency.
	untargeted, err := service.ManifestForScreen(ctx, otherScreen)
	if err != nil {
		t.Fatal(err)
	}
	for _, plugin := range untargeted {
		if plugin.Type == "alert_ticker" {
			t.Fatalf("alert ticker leaked to an untargeted screen: %#v", plugin)
		}
	}
	// A cleared activation takes the bar out of the manifest, which is the only
	// way an offline-capable player learns the alert is over.
	if _, err = pool.Exec(ctx, `UPDATE alert_activations SET cleared_at=now(),clear_reason='no_longer_active' WHERE rule_id=$1`, alertRuleID); err != nil {
		t.Fatal(err)
	}
	cleared, err := service.ManifestForScreen(ctx, targetedScreen)
	if err != nil {
		t.Fatal(err)
	}
	for _, plugin := range cleared {
		if plugin.Type == "alert_ticker" {
			t.Fatalf("cleared alert still in manifest: %#v", plugin)
		}
	}
}

// The manifest carries one plugin array for every plugin type, so a test that
// wants a Countdown Bar's configuration has to say which type it expects.
func firstConfig(items []ManifestPlugin) any {
	if len(items) == 0 {
		return nil
	}
	return items[0].Config
}
