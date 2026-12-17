package httpapi

import (
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/tilecast/tilecast/apps/server/internal/settings"
)

func commandActionByType(t *testing.T, items []any, commandType string) map[string]any {
	t.Helper()
	for _, raw := range items {
		item := raw.(map[string]any)
		if item["commandType"] == commandType {
			return item
		}
	}
	return nil
}

func TestScreenDetailCarriesCatalogCommandActions(t *testing.T) {
	withOperationsHarness(t, func(h *iosHarness, bearer string) {
		path := "/api/v1/operations/screens/" + h.env.screenID.String()
		detail := h.do(http.MethodGet, path, nil, withBearer(bearer))
		if detail.status != http.StatusOK {
			t.Fatalf("detail: %d %v", detail.status, detail.body)
		}
		actions, ok := detail.data()["commandActions"].([]any)
		if !ok || len(actions) == 0 {
			t.Fatalf("commandActions = %v", detail.data()["commandActions"])
		}
		sync := commandActionByType(t, actions, "sync_now")
		if sync == nil || sync["kind"] != "command" || sync["id"] != "command.sync_now" || sync["available"] != true || sync["title"] == "" {
			t.Fatalf("sync_now = %v", sync)
		}
		if params := sync["parameters"].([]any); len(params) != 0 {
			t.Fatalf("sync_now parameters = %v", params)
		}
		// The identify duration is bounded by the installation's limit.
		identify := commandActionByType(t, actions, "identify_screen")
		if identify == nil {
			t.Fatal("identify_screen is missing")
		}
		duration := identify["parameters"].([]any)[0].(map[string]any)
		if duration["name"] != "durationSeconds" || duration["max"].(float64) != 120 || duration["min"].(float64) != 10 || duration["unit"] != "seconds" {
			t.Fatalf("identify parameter = %v", duration)
		}
		// A destructive command asks for confirmation.
		clear := commandActionByType(t, actions, "clear_media_cache")
		if clear == nil || clear["role"] != "destructive" || clear["confirmation"] == nil {
			t.Fatalf("clear_media_cache = %v", clear)
		}
		// Commands the Server builds the payload for are never offered.
		for _, hidden := range []string{"install_player_update", "prepare_airplay_session", "provision_presentation_network"} {
			if commandActionByType(t, actions, hidden) != nil {
				t.Fatalf("%s must not be a native command action", hidden)
			}
		}
		// The harness screen reports no display control, so the display_*
		// commands are present and unavailable with a reason.
		for _, raw := range actions {
			action := raw.(map[string]any)
			if commandType, _ := action["commandType"].(string); len(commandType) > 8 && commandType[:8] == "display_" && action["available"] == true {
				t.Fatalf("display command available without display control: %v", action)
			}
		}

		// Labels follow Accept-Language.
		spanish := h.do(http.MethodGet, path, nil, func(r *http.Request) {
			withBearer(bearer)(r)
			r.Header.Set("Accept-Language", "es")
		})
		syncES := commandActionByType(t, spanish.data()["commandActions"].([]any), "sync_now")
		if syncES == nil || syncES["title"] != "Sincronizar ahora" {
			t.Fatalf("Spanish sync_now = %v", syncES)
		}
	})
}

func TestOperationsCommandCatalog(t *testing.T) {
	withOperationsHarness(t, func(h *iosHarness, bearer string) {
		response := h.do(http.MethodGet, "/api/v1/operations/commands", nil, withBearer(bearer))
		if response.status != http.StatusOK {
			t.Fatalf("commands: %d %v", response.status, response.body)
		}
		items := response.data()["items"].([]any)
		volume := commandActionByType(t, items, "display_set_volume")
		if volume == nil || volume["available"] != true {
			t.Fatalf("display_set_volume = %v", volume)
		}
		level := volume["parameters"].([]any)[0].(map[string]any)
		if level["control"] != "slider" || level["min"].(float64) != 0 || level["max"].(float64) != 100 || level["unit"] != "percent" {
			t.Fatalf("volume parameter = %v", level)
		}
		if commandActionByType(t, items, "install_player_update") != nil {
			t.Fatal("install_player_update must not be listed")
		}
	})
}

func TestOperationsPlayerSettingsProjection(t *testing.T) {
	withOperationsHarness(t, func(h *iosHarness, bearer string) {
		h.env.server.settings = settings.NewService(h.env.pool, nil, settings.HardLimits{})
		path := "/api/v1/operations/screens/" + h.env.screenID.String() + "/settings"
		read := func() map[string]any {
			t.Helper()
			response := h.do(http.MethodGet, path, nil, withBearer(bearer))
			if response.status != http.StatusOK {
				t.Fatalf("settings: %d %v", response.status, response.body)
			}
			return response.data()
		}
		find := func(data map[string]any, key string) map[string]any {
			t.Helper()
			for _, rawSection := range data["sections"].([]any) {
				for _, raw := range rawSection.(map[string]any)["settings"].([]any) {
					setting := raw.(map[string]any)
					if setting["key"] == key {
						return setting
					}
				}
			}
			t.Fatalf("setting %s is missing", key)
			return nil
		}
		data := read()
		if data["target"] != "screen" || data["revision"].(float64) != 0 {
			t.Fatalf("policy = %v", data)
		}
		sections := data["sections"].([]any)
		if first := sections[0].(map[string]any); first["id"] != "playback" || first["title"] == "" {
			t.Fatalf("first section = %v", first)
		}
		// A Boolean setting is a toggle; a bounded integer is a number with
		// its bounds and unit.
		audio := find(data, "player.website.clear_on_restart")
		if audio["control"] != "toggle" || audio["overridden"] != false || audio["effective"].(map[string]any)["source"] != "default" {
			t.Fatalf("audio = %v", audio)
		}
		duration := find(data, "reliability.playback_stall_seconds")
		if duration["control"] != "number" || duration["unit"] != "seconds" || duration["min"] == nil || duration["max"] == nil {
			t.Fatalf("stall seconds = %v", duration)
		}
		// Android settings apply to this Android screen; Linux kiosk
		// settings do not.
		if find(data, "power.keep_screen_on")["applies"] != true {
			t.Fatal("power.keep_screen_on must apply to an Android screen")
		}
		for _, rawSection := range sections {
			for _, raw := range rawSection.(map[string]any)["settings"].([]any) {
				setting := raw.(map[string]any)
				if key := setting["key"].(string); len(key) > 12 && key[:12] == "linux_kiosk." && setting["applies"] != false {
					t.Fatalf("%s must not apply to an Android screen", key)
				}
				if setting["key"] == "edge.airplay.beta_enabled" {
					t.Fatal("dedicated keys are not listed")
				}
			}
		}

		// An override through the existing policy endpoint shows as the
		// screen's own value.
		put := h.do(http.MethodPut, "/api/v1/screens/"+h.env.screenID.String()+"/policy", map[string]any{
			"revision": 0, "values": map[string]any{"player.website.clear_on_restart": true},
		}, withBearer(bearer))
		if put.status != http.StatusOK {
			t.Fatalf("put policy: %d %v", put.status, put.body)
		}
		data = read()
		audio = find(data, "player.website.clear_on_restart")
		effective := audio["effective"].(map[string]any)
		if audio["overridden"] != true || effective["source"] != "screen" || effective["value"] != true || audio["inherited"].(map[string]any)["source"] != "default" {
			t.Fatalf("overridden audio = %v", audio)
		}
		if data["revision"].(float64) != 1 || data["overrides"].(map[string]any)["player.website.clear_on_restart"] != true {
			t.Fatalf("policy after write = %v", data)
		}

		// A Display Group has the same projection. An unknown group is 404.
		var org uuid.UUID
		if err := h.env.pool.QueryRow(t.Context(), `SELECT id FROM organization_settings`).Scan(&org); err != nil {
			t.Fatal(err)
		}
		group := uuid.New()
		if _, err := h.env.pool.Exec(t.Context(), `INSERT INTO screen_groups(id,organization_id,name) VALUES($1,$2,'Lobby')`, group, org); err != nil {
			t.Fatal(err)
		}
		groupSettings := h.do(http.MethodGet, "/api/v1/operations/groups/"+group.String()+"/settings", nil, withBearer(bearer))
		if groupSettings.status != http.StatusOK || groupSettings.data()["target"] != "group" {
			t.Fatalf("group settings: %d %v", groupSettings.status, groupSettings.body)
		}
		if missing := h.do(http.MethodGet, "/api/v1/operations/groups/"+uuid.NewString()+"/settings", nil, withBearer(bearer)); missing.status != http.StatusNotFound {
			t.Fatalf("unknown group settings: %d", missing.status)
		}
	})
}

func TestAssignmentScopeGuardOverHTTP(t *testing.T) {
	withOperationsHarness(t, func(h *iosHarness, bearer string) {
		path := "/api/v1/screens/" + h.env.screenID.String() + "/playlist-assignment"
		current := h.do(http.MethodGet, path, nil, withBearer(bearer))
		if current.status != http.StatusOK {
			t.Fatalf("assignment: %d %v", current.status, current.body)
		}
		scope := current.data()["scope"].(map[string]any)
		if scope["kind"] != "screen" || scope["fingerprint"] == "" || scope["memberCount"].(float64) != 1 {
			t.Fatalf("scope = %v", scope)
		}
		// The scope is checked before the content, so a stale fingerprint
		// is refused even for content that does not exist.
		stale := h.do(http.MethodPut, path+"?expectedScope=0123456789abcdef", map[string]any{"playlistId": uuid.NewString()}, withBearer(bearer))
		if stale.status != http.StatusConflict || stale.errorCode() != "assignment_scope_changed" {
			t.Fatalf("stale assign: %d %v", stale.status, stale.body)
		}
		if removed := h.do(http.MethodDelete, path+"?expectedScope=0123456789abcdef", nil, withBearer(bearer)); removed.status != http.StatusConflict || removed.errorCode() != "assignment_scope_changed" {
			t.Fatalf("stale unassign: %d %v", removed.status, removed.body)
		}
		if long := h.do(http.MethodPut, path+"?expectedScope="+strings.Repeat("a", 65), map[string]any{"playlistId": uuid.NewString()}, withBearer(bearer)); long.status != http.StatusBadRequest {
			t.Fatalf("long expectedScope: %d", long.status)
		}
	})
}
