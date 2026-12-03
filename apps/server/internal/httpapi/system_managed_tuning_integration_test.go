package httpapi

import (
	"net/http"
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/managed/managedtest"
)

func TestManagedTuningSettings(t *testing.T) {
	managedEnvironment(t, func(env *rbacEnvironment, fake *managedtest.Supervisor) {
		const path = "/api/v1/system/managed/tuning"
		values := map[string]any{"mediaWorkers": 4, "maxUploadBytes": 10 << 30, "mediaReservedBytes": 1 << 30, "updateRetentionDays": 90, "videoMaxWidth": 1920, "videoMaxHeight": 1080, "videoMaxFrameRate": 60, "logLevel": "info", "fontCatalog": "enabled", "maxSchedules": 1000, "maxScheduleTargets": 250, "prefetchDays": 14}
		change := map[string]any{"revision": 3, "settings": values}
		fake.Respond("GET /v1/settings/tuning", http.StatusOK, change)
		fake.Respond("PUT /v1/settings/tuning", http.StatusAccepted, managedtest.Job("0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a7e", "tuning-settings", "queued"))
		view := env.must("tuning", env.owner.get(path), http.StatusOK).data()
		if view["revision"] != float64(3) || view["settings"].(map[string]any)["mediaWorkers"] != float64(4) {
			t.Fatalf("tuning = %v", view)
		}
		withoutCSRF := &rbacClient{env: env, token: env.owner.token}
		if response := withoutCSRF.put(path, change); response.status != http.StatusForbidden {
			t.Fatalf("tuning without CSRF = %d %s", response.status, response.raw)
		}
		values["mediaWorkers"] = 33
		if response := env.owner.put(path, change); response.status != http.StatusUnprocessableEntity {
			t.Fatalf("invalid tuning = %d %s", response.status, response.raw)
		}
		values["mediaWorkers"] = 4
		values["TILECAST_DATABASE_URL"] = "bad"
		if response := env.owner.put(path, change); response.status != http.StatusBadRequest {
			t.Fatalf("unknown setting = %d %s", response.status, response.raw)
		}
		delete(values, "TILECAST_DATABASE_URL")
		for _, request := range fake.Requests() {
			if request.Method == http.MethodPut {
				t.Fatal("refused tuning reached the Supervisor")
			}
		}
		job := env.must("change", env.owner.put(path, change), http.StatusAccepted).data()
		if job["kind"] != "tuning-settings" {
			t.Fatalf("job = %v", job)
		}
		fake.RespondError("PUT /v1/settings/tuning", http.StatusConflict, "revision_conflict", "changed")
		if response := env.owner.put(path, change); response.status != http.StatusConflict || response.code() != "configuration_changed" {
			t.Fatalf("stale tuning = %d %s", response.status, response.raw)
		}
	})
}
