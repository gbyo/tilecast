package httpapi

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/tilecast/tilecast/apps/server/internal/backup"
	"github.com/tilecast/tilecast/apps/server/internal/managed/managedtest"
)

func TestManagedUpdateRoutes(t *testing.T) {
	managedEnvironment(t, func(env *rbacEnvironment, fake *managedtest.Supervisor) {
		env.must("create administrator", env.owner.post("/api/v1/users", map[string]any{"name": "Admin", "username": "administrator", "password": env.password, "role": "administrator"}), http.StatusCreated)
		administrator := env.login("administrator")

		view := env.must("updates", administrator.get("/api/v1/system/managed/updates"), http.StatusOK).data()
		if view["installed"].(map[string]any)["version"] != "0.28.0" {
			t.Fatalf("updates = %v", view)
		}
		for _, probe := range []struct {
			method, path string
			body         any
		}{
			{http.MethodPost, "/api/v1/system/managed/updates/check", map[string]any{}},
			{http.MethodPost, "/api/v1/system/managed/updates/plan", map[string]any{"version": "0.29.0"}},
			{http.MethodPost, "/api/v1/system/managed/updates/install", map[string]any{"version": "0.29.0", "password": env.password}},
			{http.MethodPut, "/api/v1/system/managed/updates/policy", map[string]any{"channel": "beta", "automaticChecks": true}},
			{http.MethodPost, "/api/v1/system/managed/updates/recover", map[string]any{"password": env.password}},
			{http.MethodPost, "/api/v1/system/managed/supervisor-update", map[string]any{"version": "0.29.0", "password": env.password}},
		} {
			if response := administrator.do(probe.method, probe.path, probe.body, nil); response.status != http.StatusForbidden || response.code() != "owner_required" {
				t.Errorf("administrator %s %s = %d %s", probe.method, probe.path, response.status, response.raw)
			}
		}
		withoutCSRF := &rbacClient{env: env, token: env.owner.token}
		if response := withoutCSRF.do(http.MethodPost, "/api/v1/system/managed/updates/install", map[string]any{"version": "0.29.0", "password": env.password}, map[string]string{"X-CSRF-Token": "wrong"}); response.status != http.StatusForbidden {
			t.Fatalf("install without CSRF = %d", response.status)
		}

		env.must("check", env.owner.post("/api/v1/system/managed/updates/check", map[string]any{}), http.StatusOK)
		plan := env.must("plan", env.owner.post("/api/v1/system/managed/updates/plan", map[string]any{"version": "0.29.0"}), http.StatusOK).data()
		if plan["installable"] != true {
			t.Fatalf("plan = %v", plan)
		}
		if response := env.owner.post("/api/v1/system/managed/updates/install", map[string]any{"version": "0.29.0"}); response.code() != "reauthentication_required" {
			t.Fatalf("install without the password = %d %s", response.status, response.raw)
		}
		if response := env.owner.post("/api/v1/system/managed/updates/install", map[string]any{"version": "0.29.0", "password": "not the password"}); response.code() != "reauthentication_required" {
			t.Fatalf("install with a wrong password = %d %s", response.status, response.raw)
		}
		// A caller names only a version: an image or a package URL is an
		// unknown field.
		for _, injected := range []map[string]any{
			{"version": "0.29.0", "password": env.password, "image": "ghcr.io/evil/server@sha256:" + strings.Repeat("a", 64)},
			{"version": "0.29.0", "password": env.password, "packageUrl": "https://evil.example/tilecast.deb"},
		} {
			if response := env.owner.post("/api/v1/system/managed/updates/install", injected); response.status != http.StatusBadRequest {
				t.Fatalf("injected field = %d", response.status)
			}
		}
		if response := env.owner.post("/api/v1/system/managed/updates/install", map[string]any{"version": "latest", "password": env.password}); response.code() != "invalid_setting" {
			t.Fatalf("a tag as version = %d %s", response.status, response.raw)
		}
		job := env.must("install", env.owner.post("/api/v1/system/managed/updates/install", map[string]any{"version": "0.29.0", "password": env.password}), http.StatusAccepted).data()
		if job["kind"] != "server-update" {
			t.Fatalf("job = %v", job)
		}
		env.must("policy", env.owner.put("/api/v1/system/managed/updates/policy", map[string]any{"channel": "beta", "automaticChecks": true}), http.StatusOK)
		if response := env.owner.put("/api/v1/system/managed/updates/policy", map[string]any{"channel": "nightly", "automaticChecks": true}); response.code() != "invalid_setting" {
			t.Fatalf("unknown channel = %d", response.status)
		}

		fake.RespondError("POST /v1/updates/install", http.StatusConflict, "update_pending", "An update is in progress or needs recovery.")
		if response := env.owner.post("/api/v1/system/managed/updates/install", map[string]any{"version": "0.29.0", "password": env.password}); response.code() != "update_pending" {
			t.Fatalf("pending update = %d %s", response.status, response.raw)
		}

		for _, request := range fake.Requests() {
			if request.Path != "/v1/updates/install" {
				continue
			}
			for key := range request.Body {
				if key != "version" && key != "actor" {
					t.Fatalf("the Server forwarded %q to the Supervisor", key)
				}
			}
		}
		var leaked int
		if err := env.pool.QueryRow(context.Background(), `SELECT count(*) FROM audit_logs WHERE metadata::text LIKE '%' || $1 || '%'`, env.password).Scan(&leaked); err != nil || leaked != 0 {
			t.Fatalf("audit rows with the password = %d, %v", leaked, err)
		}
	})
}

func TestManagedOffsiteRoutes(t *testing.T) {
	managedEnvironment(t, func(env *rbacEnvironment, fake *managedtest.Supervisor) {
		env.must("create administrator", env.owner.post("/api/v1/users", map[string]any{"name": "Admin", "username": "administrator", "password": env.password, "role": "administrator"}), http.StatusCreated)
		administrator := env.login("administrator")
		if response := administrator.get("/api/v1/system/managed/backups/offsite"); response.status != http.StatusForbidden {
			t.Fatalf("administrator reads the off-site destination = %d", response.status)
		}
		view := env.must("offsite", env.owner.get("/api/v1/system/managed/backups/offsite"), http.StatusOK).data()
		if view["configured"] != false {
			t.Fatalf("offsite = %v", view)
		}
		destination := map[string]any{
			"destination":     map[string]any{"type": "s3", "s3": map[string]any{"endpoint": "https://s3.example.org", "bucket": "signage"}},
			"retention":       map[string]any{"keepDaily": 7, "keepWeekly": 4, "keepMonthly": 12},
			"automaticCopies": true, "create": true,
			"password":        map[string]any{"action": "replace", "value": "a-long-repository-password"},
			"s3Key":           map[string]any{"action": "replace", "accessKeyId": "AKIDEXAMPLE", "secretAccessKey": "s3-secret-value"},
		}
		if response := env.owner.put("/api/v1/system/managed/backups/offsite", destination); response.code() != "reauthentication_required" {
			t.Fatalf("configure without the password = %d %s", response.status, response.raw)
		}
		destination["currentPassword"] = env.password
		env.must("configure", env.owner.put("/api/v1/system/managed/backups/offsite", destination), http.StatusAccepted)
		destination["destination"] = map[string]any{"type": "s3", "s3": map[string]any{"endpoint": "https://s3.example.org", "bucket": "signage"}, "executable": "/bin/sh"}
		if response := env.owner.put("/api/v1/system/managed/backups/offsite", destination); response.status != http.StatusBadRequest {
			t.Fatalf("an unknown destination field = %d", response.status)
		}

		// A copy names a catalog ID; the Server forwards the file name of
		// its own catalog.
		service, err := backup.NewService(env.pool, t.TempDir(), backup.NewGuard())
		if err != nil {
			t.Fatal(err)
		}
		env.server.backups = service
		archiveID := uuid.New()
		if _, err := env.pool.Exec(context.Background(), `INSERT INTO backup_archives (id, file_name, kind, status, size_bytes, verification, created_at) VALUES ($1, 'tilecast-backup-20261201T120000Z.tar', 'manual', 'complete', 10, 'verified', now())`, archiveID); err != nil {
			t.Fatal(err)
		}
		env.must("copy", env.owner.post("/api/v1/system/managed/backups/offsite/copy", map[string]any{"archiveId": archiveID}), http.StatusAccepted)
		if response := env.owner.post("/api/v1/system/managed/backups/offsite/copy", map[string]any{"archiveId": uuid.New()}); response.status != http.StatusNotFound {
			t.Fatalf("an unknown archive = %d", response.status)
		}
		if response := env.owner.post("/api/v1/system/managed/backups/offsite/copy", map[string]any{"archive": "../../etc/shadow"}); response.status != http.StatusBadRequest {
			t.Fatalf("a path = %d", response.status)
		}
		if response := env.owner.post("/api/v1/system/managed/backups/offsite/snapshots/..%2F..%2Fx/stage", map[string]any{}); response.status != http.StatusNotFound {
			t.Fatalf("an invalid snapshot = %d", response.status)
		}
		var forwardedArchive string
		for _, request := range fake.Requests() {
			if request.Path == "/v1/backups/offsite/copy" {
				forwardedArchive, _ = request.Body["archive"].(string)
			}
		}
		if forwardedArchive != "tilecast-backup-20261201T120000Z.tar" {
			t.Fatalf("forwarded archive = %q", forwardedArchive)
		}
		for _, secret := range []string{"a-long-repository-password", "s3-secret-value"} {
			var leaked int
			if err := env.pool.QueryRow(context.Background(), `SELECT count(*) FROM audit_logs WHERE metadata::text LIKE '%' || $1 || '%'`, secret).Scan(&leaked); err != nil || leaked != 0 {
				t.Fatalf("audit rows with a credential = %d, %v", leaked, err)
			}
		}
	})
}
