package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/audit"
	"github.com/tilecast/tilecast/apps/server/internal/managed"
	"github.com/tilecast/tilecast/apps/server/internal/managed/managedtest"
	"github.com/tilecast/tilecast/apps/server/internal/oauth"
	"github.com/tilecast/tilecast/apps/server/internal/settings"
)

func managedEnvironment(t *testing.T, run func(env *rbacEnvironment, fake *managedtest.Supervisor)) {
	withRBACEnvironment(t, func(env *rbacEnvironment) {
		prepareSystemServer(t, env)
		fake := managedtest.New(t)
		env.server.managedLink = managed.NewLink(fake.Socket, managedtest.Token, "0.28.0", env.server.logger)
		run(env, fake)
	})
}

// prepareSystemServer completes the test router for the system views. The
// test machine may have no FFmpeg, which the media check would report, so
// the media service is left out of these views.
func prepareSystemServer(t *testing.T, env *rbacEnvironment) {
	env.server.storage = &storageCache{}
	env.server.storageRoots = StorageRoots{Media: t.TempDir(), Backups: t.TempDir()}
	env.server.startedAt = time.Now()
	env.server.media = nil
}

func TestContainerInstallationKeepsItsBehavior(t *testing.T) {
	withRBACEnvironment(t, func(env *rbacEnvironment) {
		prepareSystemServer(t, env)
		status := env.must("installation", env.owner.get("/api/v1/system/installation"), http.StatusOK).data()
		if status["method"] != "container" || status["health"] != "healthy" || status["connection"] != nil {
			t.Fatalf("installation = %v", status)
		}
		release := status["release"].(map[string]any)
		if release["verification"] != "not_applicable" {
			t.Fatalf("release = %v", release)
		}
		for _, path := range []string{"/api/v1/system/managed/jobs", "/api/v1/system/managed/email", "/api/v1/system/managed/tuning", "/api/v1/system/managed/diagnostics"} {
			if response := env.owner.get(path); response.status != http.StatusConflict || response.code() != "not_managed" {
				t.Fatalf("%s = %d %s", path, response.status, response.raw)
			}
		}
		if response := env.owner.post("/api/v1/system/managed/repair", map[string]any{"confirm": true}); response.code() != "not_managed" {
			t.Fatalf("repair = %d %s", response.status, response.raw)
		}
		configuration := env.must("configuration", env.owner.get("/api/v1/system/configuration"), http.StatusOK).data()
		if configuration["method"] != "container" {
			t.Fatalf("configuration = %v", configuration)
		}
		env.must("storage", env.owner.get("/api/v1/system/storage"), http.StatusOK)
		env.must("resources", env.owner.get("/api/v1/system/resources"), http.StatusOK)
		// The existing system status is unchanged.
		env.must("system status", env.owner.get("/api/v1/system/status"), http.StatusOK)
		// A Container installation has no setup code to check.
		if response := env.owner.post("/api/v1/auth/setup/code", map[string]any{"setupCode": "AAAA-BBBB-CCCC"}); response.code() != "setup_code_not_used" {
			t.Fatalf("setup code check = %d %s", response.status, response.raw)
		}
	})
}

func TestOnboardingSettingsPreserveOrganizationOverrides(t *testing.T) {
	withRBACEnvironment(t, func(env *rbacEnvironment) {
		const path = "/api/v1/settings"
		current := env.must("settings", env.owner.get(path), http.StatusOK).data()
		patch := func(revision any, values map[string]any) rbacResponse {
			return env.owner.patch(path, map[string]any{"revision": revision, "values": values})
		}
		current = env.must("existing settings", patch(current["revision"], map[string]any{
			"organization.locale":               "fr-FR",
			"player.playback.default_volume":    0.5,
			"onboarding.state":                  "pending",
			"takeover.default_duration_minutes": 40,
			"takeover.maximum_duration_minutes": 60,
		}), http.StatusOK).data()
		stale := current["revision"]
		current = env.must("setup timezone", patch(stale, map[string]any{
			"organization.timezone": "America/New_York",
		}), http.StatusOK).data()
		env.must("stale completion", patch(stale, map[string]any{"onboarding.state": "completed"}), http.StatusConflict)
		env.must("invalid partial update", patch(current["revision"], map[string]any{
			"takeover.maximum_duration_minutes": 20,
		}), http.StatusUnprocessableEntity)

		for _, state := range []string{"completed", "dismissed"} {
			current = env.must("save onboarding "+state, patch(current["revision"], map[string]any{
				"onboarding.state": state,
			}), http.StatusOK).data()
			values := current["values"].(map[string]any)
			if values["onboarding.state"] != state || values["organization.timezone"] != "America/New_York" ||
				values["organization.locale"] != "fr-FR" || values["player.playback.default_volume"] != 0.5 {
				t.Fatalf("settings after %s = %v", state, values)
			}
		}
		var timezone string
		if err := env.pool.QueryRow(context.Background(), `SELECT default_timezone FROM organization_settings WHERE singleton`).Scan(&timezone); err != nil || timezone != "America/New_York" {
			t.Fatalf("schedule timezone = %q, error = %v", timezone, err)
		}
		// The patch must not materialize inherited registry defaults.
		var defaultStored bool
		if err := env.pool.QueryRow(context.Background(), `SELECT settings ? 'media.upload.max_bytes' FROM organization_runtime_settings`).Scan(&defaultStored); err != nil || defaultStored {
			t.Fatalf("untouched default stored = %v, error = %v", defaultStored, err)
		}
	})
}

func TestSettingsPatchTakeoverDeploymentLimit(t *testing.T) {
	withRBACEnvironment(t, func(env *rbacEnvironment) {
		const path = "/api/v1/settings"
		env.server.settings = settings.NewService(env.pool, nil, settings.HardLimits{MaxTakeoverMinutes: 720})
		current := env.must("settings", env.owner.get(path), http.StatusOK).data()
		patch := func(values map[string]any) rbacResponse {
			return env.owner.patch(path, map[string]any{"revision": current["revision"], "values": values})
		}
		current = env.must("valid inherited maximum", patch(map[string]any{
			"takeover.default_duration_minutes": 30,
		}), http.StatusOK).data()
		env.must("default exceeds deployment cap", patch(map[string]any{
			"takeover.default_duration_minutes": 721,
		}), http.StatusUnprocessableEntity)
		env.must("explicit maximum exceeds deployment cap", patch(map[string]any{
			"takeover.maximum_duration_minutes": 721,
		}), http.StatusUnprocessableEntity)

		// The effective deployment limit must not become an override.
		var stored bool
		if err := env.pool.QueryRow(context.Background(), `SELECT settings ? 'takeover.maximum_duration_minutes' FROM organization_runtime_settings`).Scan(&stored); err != nil || stored {
			t.Fatalf("inherited maximum stored = %v, error = %v", stored, err)
		}

		current = env.must("valid explicit maximum", patch(map[string]any{
			"takeover.maximum_duration_minutes": 60,
		}), http.StatusOK).data()
		env.must("default exceeds explicit maximum", patch(map[string]any{
			"takeover.default_duration_minutes": 61,
		}), http.StatusUnprocessableEntity)
		env.must("maximum below current default", patch(map[string]any{
			"takeover.maximum_duration_minutes": 29,
		}), http.StatusUnprocessableEntity)

		// A deployment cap can be lowered after a higher override was saved.
		env.server.settings = settings.NewService(env.pool, nil, settings.HardLimits{MaxTakeoverMinutes: 30})
		current = env.must("update under lowered cap", patch(map[string]any{
			"takeover.default_duration_minutes": 20,
		}), http.StatusOK).data()
		env.must("default exceeds lowered cap", patch(map[string]any{
			"takeover.default_duration_minutes": 31,
		}), http.StatusUnprocessableEntity)
		if got := current["values"].(map[string]any)["takeover.maximum_duration_minutes"]; got != float64(60) {
			t.Fatalf("stored maximum changed to %v", got)
		}
	})
}

func TestSettingsExportUnderLowerUploadCeiling(t *testing.T) {
	withRBACEnvironment(t, func(env *rbacEnvironment) {
		env.server.settings = settings.NewService(env.pool, nil, settings.HardLimits{MaxUploadBytes: 5 << 30})
		const exportPath = "/api/v1/system/settings/export"
		const previewPath = "/api/v1/system/settings/import/preview"
		const applyPath = "/api/v1/system/settings/import/apply"
		current := env.must("settings", env.owner.get("/api/v1/settings"), http.StatusOK).data()
		env.must("set locale", env.owner.patch("/api/v1/settings", map[string]any{
			"revision": current["revision"], "values": map[string]any{"organization.locale": "fr-FR"},
		}), http.StatusOK)
		export := env.must("export", env.owner.get(exportPath), http.StatusOK).data()
		values := export["organization"].(map[string]any)["values"].(map[string]any)
		if _, exists := values["media.upload.max_bytes"]; exists || values["organization.locale"] != "fr-FR" {
			t.Fatalf("export values = %v", values)
		}
		env.must("preview inherited upload limit", env.owner.post(previewPath, export), http.StatusOK)
		env.must("apply inherited upload limit", env.owner.post(applyPath, export), http.StatusOK)
		var stored bool
		if err := env.pool.QueryRow(context.Background(), `SELECT settings ? 'media.upload.max_bytes' FROM organization_runtime_settings`).Scan(&stored); err != nil || stored {
			t.Fatalf("inherited upload limit stored = %v, error = %v", stored, err)
		}
		// Even a value equal to the registry default is an explicit override
		// if it is present in an import.
		values["media.upload.max_bytes"] = 10 << 30
		for _, path := range []string{previewPath, applyPath} {
			response := env.owner.post(path, export)
			if response.status != http.StatusUnprocessableEntity || response.code() != "setting_exceeds_hard_limit" {
				t.Fatalf("%s = %d %s", path, response.status, response.raw)
			}
		}
	})
}

func TestSettingsExportOmitsInactivePolicies(t *testing.T) {
	withRBACEnvironment(t, func(env *rbacEnvironment) {
		ctx := context.Background()
		keep, err := env.server.scheduling.CreateGroup(ctx, env.ownerID, "Keep", "")
		if err != nil {
			t.Fatal(err)
		}
		remove, err := env.server.scheduling.CreateGroup(ctx, env.ownerID, "Remove", "")
		if err != nil {
			t.Fatal(err)
		}
		for _, id := range []uuid.UUID{keep.ID, remove.ID} {
			env.must("save group policy", env.owner.put("/api/v1/screen-groups/"+id.String()+"/policy", map[string]any{
				"revision": 0, "priority": 10, "values": map[string]any{"player.playback.default_volume": 0.5},
			}), http.StatusOK)
		}
		env.must("delete group", env.owner.delete("/api/v1/screen-groups/"+remove.ID.String()), http.StatusNoContent)
		activeScreen, archivedScreen := uuid.New(), uuid.New()
		for _, id := range []uuid.UUID{activeScreen, archivedScreen} {
			if _, err := env.pool.Exec(ctx, `INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone)
				SELECT $1,id,$2,'Lobby','android-tv','Google','ADT','14','0.8',1920,1080,2,'en-US','UTC' FROM organization_settings`, id, uuid.NewString()); err != nil {
				t.Fatal(err)
			}
			if _, err := env.server.settings.PutScreenPolicy(ctx, env.ownerID, id, 0, map[string]any{}); err != nil {
				t.Fatal(err)
			}
		}
		// Simulate a retained policy from an older archived screen.
		if _, err := env.pool.Exec(ctx, `UPDATE screens SET archived_at=now(),enabled=FALSE WHERE id=$1`, archivedScreen); err != nil {
			t.Fatal(err)
		}
		export := env.must("export active policies", env.owner.get("/api/v1/system/settings/export"), http.StatusOK).data()
		policies := export["groupPolicies"].([]any)
		if len(policies) != 1 || policies[0].(map[string]any)["screenGroupId"] != keep.ID.String() {
			t.Fatalf("exported group policies = %v", policies)
		}
		screenPolicies := export["screenPolicies"].([]any)
		if len(screenPolicies) != 1 || screenPolicies[0].(map[string]any)["screenId"] != activeScreen.String() {
			t.Fatalf("exported screen policies = %v", screenPolicies)
		}
		env.must("preview fresh export", env.owner.post("/api/v1/system/settings/import/preview", export), http.StatusOK)
		env.must("apply fresh export", env.owner.post("/api/v1/system/settings/import/apply", export), http.StatusOK)
		var actor uuid.UUID
		var surface string
		if err := env.pool.QueryRow(ctx, `SELECT user_id,calling_surface FROM audit_logs WHERE action='settings.imported'`).Scan(&actor, &surface); err != nil || actor != env.ownerID || surface != "studio" {
			t.Fatalf("import audit actor=%v surface=%q err=%v", actor, surface, err)
		}
		// Previously exported policies for a now-deleted group remain invalid.
		export["groupPolicies"] = append(policies, map[string]any{
			"screenGroupId": remove.ID.String(), "priority": 10, "values": map[string]any{},
		})
		env.must("reject deleted target preview", env.owner.post("/api/v1/system/settings/import/preview", export), http.StatusUnprocessableEntity)
		env.must("reject deleted target apply", env.owner.post("/api/v1/system/settings/import/apply", export), http.StatusUnprocessableEntity)
	})
}

// Wait for a real PostgreSQL lock dependency instead of relying on sleeps to
// schedule concurrent transactions in a particular order.
func waitForSettingsWriter(t *testing.T, ctx context.Context, env *rbacEnvironment, blocker uint32, advisory bool) uint32 {
	t.Helper()
	for ctx.Err() == nil {
		var pid int32
		err := env.pool.QueryRow(ctx, `
			SELECT COALESCE((SELECT l.pid FROM pg_locks l
			WHERE NOT l.granted AND $1::int = ANY(pg_blocking_pids(l.pid))
			AND (NOT $2::boolean OR l.locktype='advisory') LIMIT 1), 0)`, int32(blocker), advisory).Scan(&pid)
		if err != nil {
			t.Fatal(err)
		}
		if pid != 0 {
			return uint32(pid)
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("expected settings writer to wait for the preceding transaction")
	return 0
}

func TestSettingsImportSerializesPolicyAndGroupWrites(t *testing.T) {
	for _, kind := range []string{"group policy", "screen policy", "group deletion"} {
		t.Run(kind, func(t *testing.T) {
			withRBACEnvironment(t, func(env *rbacEnvironment) {
				ctx, cancel := context.WithTimeout(audit.WithSurface(context.Background(), audit.SurfaceStudio), 15*time.Second)
				defer cancel()
				group, err := env.server.scheduling.CreateGroup(ctx, env.ownerID, "Lobby", "")
				if err != nil {
					t.Fatal(err)
				}
				screen := uuid.New()
				if _, err := env.pool.Exec(ctx, `INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone)
					SELECT $1,id,$2,'Lobby','android-tv','Google','ADT','14','0.8',1920,1080,2,'en-US','UTC' FROM organization_settings`, screen, uuid.NewString()); err != nil {
					t.Fatal(err)
				}
				if err := env.server.scheduling.AddScreen(ctx, group.ID, screen, env.ownerID); err != nil {
					t.Fatal(err)
				}
				service := env.server.settings
				current, err := service.Organization(ctx)
				if err != nil {
					t.Fatal(err)
				}
				values := map[string]any{"player.playback.default_volume": 0.5}
				if _, err := service.PutGroupPolicy(ctx, env.ownerID, group.ID, 0, 1, values); err != nil {
					t.Fatal(err)
				}
				if _, err := service.PutScreenPolicy(ctx, env.ownerID, screen, 0, values); err != nil {
					t.Fatal(err)
				}
				blocker, err := env.pool.Begin(ctx)
				if err != nil {
					t.Fatal(err)
				}
				defer blocker.Rollback(context.Background())
				query := `SELECT screen_id FROM screen_config_state WHERE screen_id=$1 FOR UPDATE`
				if kind == "group deletion" {
					query = `SELECT screen_id FROM screen_manifest_state WHERE screen_id=$1 FOR UPDATE`
				}
				var locked uuid.UUID
				if err := blocker.QueryRow(ctx, query, screen).Scan(&locked); err != nil {
					t.Fatal(err)
				}
				writeDone := make(chan error, 1)
				go func() {
					switch kind {
					case "group policy":
						_, err := service.PutGroupPolicy(ctx, env.ownerID, group.ID, 1, 2, values)
						writeDone <- err
					case "screen policy":
						_, err := service.PutScreenPolicy(ctx, env.ownerID, screen, 1, values)
						writeDone <- err
					default:
						writeDone <- env.server.scheduling.DeleteGroup(ctx, group.ID, env.ownerID)
					}
				}()
				writerPID := waitForSettingsWriter(t, ctx, env, blocker.Conn().PgConn().PID(), false)
				importDone := make(chan error, 1)
				go func() {
					_, err := service.Import(ctx, env.ownerID, current.Revision, map[string]any{"organization.timezone": "America/New_York"},
						[]settings.ImportPolicy{{ID: group.ID, Priority: 3, Values: values}},
						[]settings.ImportPolicy{{ID: screen, Values: values}})
					importDone <- err
				}()
				waitForSettingsWriter(t, ctx, env, writerPID, true)
				if err := blocker.Commit(ctx); err != nil {
					t.Fatal(err)
				}
				if err := <-writeDone; err != nil {
					t.Fatalf("concurrent %s: %v", kind, err)
				}
				importErr := <-importDone
				after, err := service.Organization(ctx)
				if err != nil {
					t.Fatal(err)
				}
				if kind == "group deletion" {
					if importErr == nil || !strings.Contains(importErr.Error(), "not found") || after.Revision != current.Revision {
						t.Fatalf("import after deletion: err=%v revision=%d", importErr, after.Revision)
					}
				} else if importErr != nil || after.Revision != current.Revision+1 {
					t.Fatalf("serialized import: err=%v revision=%d", importErr, after.Revision)
				}
			})
		})
	}
}

func TestSettingsImportPreviewResetsAndTimezone(t *testing.T) {
	withRBACEnvironment(t, func(env *rbacEnvironment) {
		env.server.settings = settings.NewService(env.pool, nil, settings.HardLimits{MaxUploadBytes: 5 << 30})
		const path = "/api/v1/settings"
		const previewPath = "/api/v1/system/settings/import/preview"
		const applyPath = "/api/v1/system/settings/import/apply"
		export := env.must("export inherited settings", env.owner.get("/api/v1/system/settings/export"), http.StatusOK).data()
		current := env.must("settings", env.owner.get(path), http.StatusOK).data()
		patch := func(values map[string]any) {
			current = env.must("patch", env.owner.patch(path, map[string]any{"revision": current["revision"], "values": values}), http.StatusOK).data()
		}
		patch(map[string]any{"organization.timezone": "America/New_York", "media.upload.max_bytes": float64(2 << 30)})
		patch(map[string]any{"organization.locale": "fr-FR"})
		var timezone string
		readTimezone := func(want string) {
			t.Helper()
			if err := env.pool.QueryRow(context.Background(), `SELECT default_timezone FROM organization_settings`).Scan(&timezone); err != nil || timezone != want {
				t.Fatalf("scheduling timezone = %q, want %q, error = %v", timezone, want, err)
			}
		}
		readTimezone("America/New_York")
		preview := env.must("preview", env.owner.post(previewPath, export), http.StatusOK).data()
		var reset []string
		for _, key := range preview["resetKeys"].([]any) {
			reset = append(reset, key.(string))
		}
		if !slices.Equal(reset, []string{"media.upload.max_bytes", "organization.locale", "organization.timezone"}) {
			t.Fatalf("reset keys = %v", reset)
		}
		match := func(p map[string]any) map[string]string {
			return map[string]string{"If-Match": fmt.Sprintf("\"%.0f\"", p["organizationRevision"].(float64))}
		}
		patch(map[string]any{"organization.short_name": "Other session"})
		env.must("stale preview", env.owner.do(http.MethodPost, applyPath, export, match(preview)), http.StatusConflict)
		readTimezone("America/New_York")
		preview = env.must("fresh preview", env.owner.post(previewPath, export), http.StatusOK).data()
		applied := env.must("apply", env.owner.do(http.MethodPost, applyPath, export, match(preview)), http.StatusOK).data()
		if got := applied["values"].(map[string]any)["organization.timezone"]; got != "UTC" {
			t.Fatalf("organization timezone = %v", got)
		}
		readTimezone("UTC")
	})
}

func TestImportResetKeys(t *testing.T) {
	got := importResetKeys(map[string]any{"organization.name": "Tilecast", "organization.timezone": "America/New_York", "media.upload.max_bytes": 1, "organization.locale": "en"}, map[string]any{"organization.locale": "fr"})
	if !slices.Equal(got, []string{"media.upload.max_bytes", "organization.timezone"}) {
		t.Fatalf("reset keys = %v", got)
	}
	if empty := importResetKeys(nil, nil); empty == nil || len(empty) != 0 {
		t.Fatalf("empty reset keys = %v", empty)
	}
}

func TestSettingsImportAtomicPolicyFailure(t *testing.T) {
	withRBACEnvironment(t, func(env *rbacEnvironment) {
		ctx := context.Background()
		const path = "/api/v1/settings"
		const previewPath = "/api/v1/system/settings/import/preview"
		const applyPath = "/api/v1/system/settings/import/apply"
		export := env.must("export inherited timezone", env.owner.get("/api/v1/system/settings/export"), http.StatusOK).data()
		current := env.must("settings", env.owner.get(path), http.StatusOK).data()
		current = env.must("set timezone", env.owner.patch(path, map[string]any{"revision": current["revision"], "values": map[string]any{"organization.timezone": "America/New_York"}}), http.StatusOK).data()
		assertUnchanged := func() {
			t.Helper()
			after := env.must("settings after rejected import", env.owner.get(path), http.StatusOK).data()
			if after["revision"] != current["revision"] || after["values"].(map[string]any)["organization.timezone"] != "America/New_York" {
				t.Fatalf("organization was changed: %v", after)
			}
			var timezone string
			if err := env.pool.QueryRow(ctx, `SELECT default_timezone FROM organization_settings`).Scan(&timezone); err != nil || timezone != "America/New_York" {
				t.Fatalf("scheduling timezone = %q, error = %v", timezone, err)
			}
			var count int
			if err := env.pool.QueryRow(ctx, `SELECT count(*) FROM screen_group_player_policies`).Scan(&count); err != nil || count != 0 {
				t.Fatalf("partial policies = %d, error = %v", count, err)
			}
		}
		policy := func(id uuid.UUID, priority int) map[string]any {
			return map[string]any{"screenGroupId": id.String(), "priority": priority, "values": map[string]any{}}
		}
		export["groupPolicies"] = []map[string]any{policy(uuid.New(), 1)}
		env.must("missing target preview", env.owner.post(previewPath, export), http.StatusUnprocessableEntity)
		env.must("missing target apply", env.owner.post(applyPath, export), http.StatusUnprocessableEntity)
		assertUnchanged()
		first, second := uuid.New(), uuid.New()
		for _, id := range []uuid.UUID{first, second} {
			if _, err := env.pool.Exec(ctx, `INSERT INTO screen_groups(id,organization_id,name) SELECT $1,id,$2 FROM organization_settings`, id, id.String()); err != nil {
				t.Fatal(err)
			}
		}
		// Simulate a storage failure on the second policy, after the first
		// write and the organization replacement would otherwise commit.
		if _, err := env.pool.Exec(ctx, `ALTER TABLE screen_group_player_policies ADD CONSTRAINT test_import_failure CHECK (priority <> 999)`); err != nil {
			t.Fatal(err)
		}
		defer func() {
			if _, err := env.pool.Exec(ctx, `ALTER TABLE screen_group_player_policies DROP CONSTRAINT test_import_failure`); err != nil {
				t.Error(err)
			}
		}()
		export["groupPolicies"] = []map[string]any{policy(first, 1), policy(second, 999)}
		env.must("valid preview", env.owner.post(previewPath, export), http.StatusOK)
		env.must("second policy write fails", env.owner.post(applyPath, export), http.StatusUnprocessableEntity)
		assertUnchanged()
		export["groupPolicies"] = []map[string]any{policy(first, 1), policy(second, 2)}
		env.must("successful import", env.owner.post(applyPath, export), http.StatusOK)
		var count int
		if err := env.pool.QueryRow(ctx, `SELECT count(*) FROM screen_group_player_policies`).Scan(&count); err != nil || count != 2 {
			t.Fatalf("imported policies = %d, error = %v", count, err)
		}
	})
}

func TestManagedInstallationStatus(t *testing.T) {
	managedEnvironment(t, func(env *rbacEnvironment, fake *managedtest.Supervisor) {
		status := env.must("installation", env.owner.get("/api/v1/system/installation"), http.StatusOK).data()
		if status["method"] != "managed" || status["health"] != "healthy" {
			t.Fatalf("installation = %v", status)
		}
		connection := status["connection"].(map[string]any)
		release := status["release"].(map[string]any)
		if connection["state"] != "connected" || release["verification"] != "verified" || release["channel"] != "stable" {
			t.Fatalf("connection = %v release = %v", connection, release)
		}
		operations := status["operations"].([]any)
		if len(operations) == 0 {
			t.Fatal("no operations offered")
		}

		// A running job and a warning issue become maintenance and attention.
		fake.Respond("GET /v1/status", http.StatusOK, map[string]any{
			"supervisor": map[string]any{"version": "0.28.0", "protocol": 1}, "services": []any{}, "storage": []any{},
			"runningJob": "0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a7f",
			"issues":     []map[string]any{{"key": "release-unverified", "severity": "warning", "title": "This installation runs unverified images", "since": "2026-12-01T10:00:00Z"}},
		})
		env.server.managedLink.ForgetStatus()
		status = env.must("installation", env.owner.get("/api/v1/system/installation"), http.StatusOK).data()
		if status["health"] != "attention" || status["maintenance"] != true || status["runningJob"] == nil {
			t.Fatalf("installation with issue = %v", status)
		}

		// The Supervisor goes away: still Managed, health unknown, and host
		// operations answer that the Supervisor is unavailable.
		fake.Stop()
		env.server.managedLink.ForgetStatus()
		status = env.must("installation while stopped", env.owner.get("/api/v1/system/installation"), http.StatusOK).data()
		connection = status["connection"].(map[string]any)
		if status["method"] != "managed" || status["health"] != "unknown" || connection["state"] != "unavailable" {
			t.Fatalf("installation while stopped = %v", status)
		}
		if response := env.owner.post("/api/v1/system/managed/repair", map[string]any{"confirm": true}); response.status != http.StatusServiceUnavailable || response.code() != "supervisor_unavailable" {
			t.Fatalf("repair while stopped = %d %s", response.status, response.raw)
		}
	})
}

func TestManagedIncompatibleSupervisor(t *testing.T) {
	managedEnvironment(t, func(env *rbacEnvironment, fake *managedtest.Supervisor) {
		fake.SetProtocol(9)
		status := env.must("installation", env.owner.get("/api/v1/system/installation"), http.StatusOK).data()
		if status["method"] != "managed" || status["connection"].(map[string]any)["state"] != "incompatible" {
			t.Fatalf("installation = %v", status)
		}
		if response := env.owner.get("/api/v1/system/managed/jobs"); response.code() != "supervisor_incompatible" {
			t.Fatalf("jobs = %d %s", response.status, response.raw)
		}
	})
}

// Host operations need system.manage, the Owner role, a Studio session, and
// CSRF. Nothing else reaches the Supervisor.
func TestManagedOperationsAuthorization(t *testing.T) {
	managedEnvironment(t, func(env *rbacEnvironment, fake *managedtest.Supervisor) {
		for _, role := range []string{"administrator", "editor"} {
			env.must("create "+role, env.owner.post("/api/v1/users", map[string]any{"name": "User " + role, "username": role, "password": env.password, "role": role}), http.StatusCreated)
		}
		administrator, editor := env.login("administrator"), env.login("editor")

		if response := editor.get("/api/v1/system/installation"); response.status != http.StatusForbidden || response.code() != "insufficient_role" {
			t.Fatalf("editor installation = %d %s", response.status, response.raw)
		}
		env.must("administrator installation", administrator.get("/api/v1/system/installation"), http.StatusOK)
		env.must("administrator jobs", administrator.get("/api/v1/system/managed/jobs"), http.StatusOK)
		for _, probe := range []struct {
			method, path string
			body         any
		}{
			{http.MethodPost, "/api/v1/system/managed/repair", map[string]any{"confirm": true}},
			{http.MethodPost, "/api/v1/system/managed/restart", map[string]any{"service": "server", "confirm": true}},
			{http.MethodPut, "/api/v1/system/managed/email", map[string]any{"revision": 3, "enabled": false, "passwordAction": "keep"}},
			{http.MethodPut, "/api/v1/system/managed/tuning", map[string]any{}},
			{http.MethodGet, "/api/v1/system/managed/logs?service=server", nil},
		} {
			if response := administrator.do(probe.method, probe.path, probe.body, nil); response.status != http.StatusForbidden || response.code() != "owner_required" {
				t.Errorf("administrator %s %s = %d %s", probe.method, probe.path, response.status, response.raw)
			}
		}

		// An Owner's integration token with every scope is still refused.
		token, _, err := oauth.NewService(env.pool).CreatePAT(context.Background(), env.ownerID, "automation", []string{"read", "write", "admin"}, 30)
		if err != nil {
			t.Fatal(err)
		}
		bearer := &rbacClient{env: env, bearer: token}
		for _, probe := range []struct{ method, path string }{
			{http.MethodGet, "/api/v1/system/installation"},
			{http.MethodGet, "/api/v1/system/configuration"},
			{http.MethodPost, "/api/v1/system/managed/repair"},
			{http.MethodPost, "/api/v1/system/managed/restart"},
			{http.MethodGet, "/api/v1/system/managed/tuning"},
			{http.MethodPut, "/api/v1/system/managed/tuning"},
		} {
			if response := bearer.do(probe.method, probe.path, map[string]any{"confirm": true, "service": "all"}, nil); response.status != http.StatusForbidden || response.code() != "studio_session_required" {
				t.Errorf("token %s %s = %d %s", probe.method, probe.path, response.status, response.raw)
			}
		}

		// The Owner's own session without the CSRF token is refused.
		withoutCSRF := &rbacClient{env: env, token: env.owner.token}
		if response := withoutCSRF.do(http.MethodPost, "/api/v1/system/managed/repair", map[string]any{"confirm": true}, map[string]string{"X-CSRF-Token": "wrong"}); response.status != http.StatusForbidden {
			t.Fatalf("repair without CSRF = %d %s", response.status, response.raw)
		}
		for _, request := range fake.Requests() {
			if request.Method != http.MethodGet && request.Path != "/v1/handshake" {
				t.Fatalf("a refused request reached the Supervisor: %+v", request)
			}
		}
	})
}

func TestManagedOperationsReachTheSupervisor(t *testing.T) {
	managedEnvironment(t, func(env *rbacEnvironment, fake *managedtest.Supervisor) {
		if response := env.owner.post("/api/v1/system/managed/repair", map[string]any{"confirm": false}); response.code() != "confirmation_required" {
			t.Fatalf("unconfirmed repair = %d %s", response.status, response.raw)
		}
		if response := env.owner.post("/api/v1/system/managed/repair", map[string]any{"confirm": true, "image": "evil"}); response.status != http.StatusBadRequest {
			t.Fatalf("unknown field = %d %s", response.status, response.raw)
		}
		job := env.must("repair", env.owner.post("/api/v1/system/managed/repair", map[string]any{"confirm": true}), http.StatusAccepted).data()
		if job["kind"] != "reconcile" {
			t.Fatalf("job = %v", job)
		}
		var repair *managedtest.Request
		for _, request := range fake.Requests() {
			if request.Path == "/v1/repair" {
				copied := request
				repair = &copied
			}
		}
		actor, _ := repair.Body["actor"].(map[string]any)
		if repair == nil || actor["id"] != env.ownerID.String() {
			t.Fatalf("repair request = %+v", repair)
		}
		var audited int
		if err := env.pool.QueryRow(context.Background(), `SELECT count(*) FROM audit_logs WHERE action='system.managed.repair_requested' AND user_id=$1`, env.ownerID).Scan(&audited); err != nil || audited != 1 {
			t.Fatalf("audit rows = %d, %v", audited, err)
		}

		fake.RespondError("POST /v1/restart", http.StatusConflict, "operation_in_progress", "busy")
		if response := env.owner.post("/api/v1/system/managed/restart", map[string]any{"service": "all", "confirm": true}); response.status != http.StatusConflict || response.code() != "maintenance_in_progress" {
			t.Fatalf("restart while busy = %d %s", response.status, response.raw)
		}
		fake.RespondError("POST /v1/restart", http.StatusTooManyRequests, "rate_limited", "later")
		if response := env.owner.post("/api/v1/system/managed/restart", map[string]any{"service": "server", "confirm": true}); response.status != http.StatusTooManyRequests || response.code() != "maintenance_rate_limited" {
			t.Fatalf("restart rate limited = %d %s", response.status, response.raw)
		}
		if response := env.owner.post("/api/v1/system/managed/restart", map[string]any{"service": "docker", "confirm": true}); response.status != http.StatusUnprocessableEntity {
			t.Fatalf("restart of another service = %d %s", response.status, response.raw)
		}

		logs := env.must("logs", env.owner.get("/api/v1/system/managed/logs?service=server&tail=50"), http.StatusOK).data()
		if lines := logs["lines"].([]any); len(lines) != 2 {
			t.Fatalf("logs = %v", logs)
		}
		if response := env.owner.get("/api/v1/system/managed/logs?service=docker"); response.status != http.StatusBadRequest {
			t.Fatalf("logs of another service = %d", response.status)
		}
	})
}

func TestManagedEmailSettings(t *testing.T) {
	managedEnvironment(t, func(env *rbacEnvironment, fake *managedtest.Supervisor) {
		view := env.must("email", env.owner.get("/api/v1/system/managed/email"), http.StatusOK).data()
		if view["revision"] != float64(3) {
			t.Fatalf("email = %v", view)
		}
		invalid := map[string]any{"revision": 3, "enabled": true, "host": "smtp.example.org\nTILECAST_ENV=development", "port": 587, "tls": "starttls", "passwordAction": "keep"}
		if response := env.owner.put("/api/v1/system/managed/email", invalid); response.status != http.StatusUnprocessableEntity || response.code() != "invalid_setting" {
			t.Fatalf("invalid change = %d %s", response.status, response.raw)
		}
		for _, request := range fake.Requests() {
			if request.Method == http.MethodPut {
				t.Fatal("an invalid change reached the Supervisor")
			}
		}
		change := map[string]any{"revision": 3, "enabled": true, "host": "smtp.example.org", "port": 587, "username": "signage", "tls": "starttls", "passwordAction": "replace", "password": "mail secret"}
		job := env.must("change", env.owner.put("/api/v1/system/managed/email", change), http.StatusAccepted).data()
		if job["kind"] != "email-settings" {
			t.Fatalf("job = %v", job)
		}
		var sent map[string]any
		for _, request := range fake.Requests() {
			if request.Method == http.MethodPut {
				sent = request.Body
			}
		}
		password, _ := sent["password"].(map[string]any)
		if password["action"] != "replace" || password["value"] != "mail secret" {
			t.Fatalf("sent = %v", sent)
		}
		var leaked int
		if err := env.pool.QueryRow(context.Background(), `SELECT count(*) FROM audit_logs WHERE metadata::text LIKE '%mail secret%'`).Scan(&leaked); err != nil || leaked != 0 {
			t.Fatalf("audit rows with the password = %d, %v", leaked, err)
		}

		fake.RespondError("PUT /v1/settings/email", http.StatusConflict, "revision_conflict", "changed")
		if response := env.owner.put("/api/v1/system/managed/email", change); response.status != http.StatusConflict || response.code() != "configuration_changed" {
			t.Fatalf("stale change = %d %s", response.status, response.raw)
		}
		configuration := env.must("configuration", env.owner.get("/api/v1/system/configuration"), http.StatusOK)
		if strings.Contains(configuration.raw, "mail secret") || configuration.data()["method"] != "managed" {
			t.Fatalf("configuration = %s", configuration.raw)
		}
	})
}
