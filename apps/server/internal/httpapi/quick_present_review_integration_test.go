package httpapi

import (
	"context"
	"net/http"
	"testing"

	"github.com/google/uuid"
)

// Review covers a Playlist or Layout revision. Quick Present must not be the
// way around it for a Widget, which has no reviewed revision of its own.
func TestQuickPresentFollowsContentReview(t *testing.T) {
	withRBACEnvironment(t, func(env *rbacEnvironment) {
		ctx := context.Background()
		exec := func(query string, args ...any) {
			t.Helper()
			if _, err := env.pool.Exec(ctx, query, args...); err != nil {
				t.Fatalf("%s: %v", query, err)
			}
		}
		policy := func(value string) {
			t.Helper()
			exec(`UPDATE organization_runtime_settings SET settings=jsonb_set(settings,'{content.review_policy}',to_jsonb($1::text))`, value)
		}
		var org uuid.UUID
		if err := env.pool.QueryRow(ctx, `SELECT id FROM organization_settings WHERE singleton`).Scan(&org); err != nil {
			t.Fatal(err)
		}
		screen, image := uuid.New(), uuid.New()
		exec(`INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone) VALUES($1,$2,$3,'Lobby','linux','Test','Test','none','1.0',1920,1080,1,'en-US','UTC')`, screen, org, uuid.NewString())
		exec(`INSERT INTO screen_manifest_state(screen_id) VALUES($1)`, screen)
		exec(`INSERT INTO assets(id,organization_id,name,type,original_filename,detected_mime_type,sha256,original_size,processing_status,origin,created_by) VALUES($1,$2,'Poster','image','poster.png','image/png',$3,100,'ready','library',$4)`, image, org, make([]byte, 32), env.ownerID)
		exec(`INSERT INTO asset_variants(id,asset_id,kind,storage_provider,storage_key,mime_type,file_size,sha256,width,height,player_compatible) VALUES($1,$2,'playback','local','variants/poster','image/png',100,$3,1920,1080,TRUE)`, uuid.New(), image, make([]byte, 32))
		widget := env.id(env.must("clock", env.owner.post("/api/v1/widgets", map[string]any{
			"name": "Clock", "provider": "clock",
			"configuration": map[string]any{"timezone": "UTC", "format": "24", "showSeconds": false, "foregroundColor": "#ffffff", "backgroundColor": "#111111"},
		}), http.StatusCreated))
		playlist := env.id(env.must("playlist", env.owner.post("/api/v1/playlists", map[string]any{"name": "Clock loop"}), http.StatusCreated))
		exec(`INSERT INTO playlist_items(id,playlist_id,asset_id,position) VALUES($1,$2,$3,0)`, uuid.New(), playlist, widget)
		role := env.must("operator role", env.owner.post("/api/v1/roles", map[string]any{
			"name": "Front desk", "capabilities": []string{"screen.read", "screen.assign", "widget.read", "media.read", "playlist.read"},
		}), http.StatusCreated).data()["key"].(string)
		env.must("create operator", env.owner.post("/api/v1/users", map[string]any{
			"name": "Front desk", "username": "desk", "password": env.password, "role": role,
			"contentAccess": map[string]any{"libraryMode": "all", "tagMode": "all"},
			"screenAccess":  map[string]any{"mode": "all"},
		}), http.StatusCreated)
		desk := env.login("desk")

		show := func(client *rbacClient, contentType string, id any) rbacResponse {
			t.Helper()
			response := client.post("/api/v1/presentation-overrides", map[string]any{
				"targetType": "screen", "targetId": screen, "contentType": contentType, "contentId": id,
				"durationMinutes": 5, "afterAction": "resume", "wakeDisplay": false,
			})
			if response.status == http.StatusCreated {
				env.must("stop", env.owner.post("/api/v1/presentation-overrides/"+env.id(response)+"/stop", map[string]any{"reason": "Done"}), http.StatusOK)
			}
			return response
		}
		allowed := func(label string, response rbacResponse) {
			t.Helper()
			env.must(label, response, http.StatusCreated)
		}
		refused := func(label string, response rbacResponse) {
			t.Helper()
			if response.status != http.StatusConflict || response.code() != "content_not_approved" {
				t.Fatalf("%s = %d %s", label, response.status, response.raw)
			}
			var running int
			if err := env.pool.QueryRow(ctx, `SELECT count(*) FROM presentation_overrides WHERE stopped_at IS NULL`).Scan(&running); err != nil || running != 0 {
				t.Fatalf("%s left %d sessions running: %v", label, running, err)
			}
		}

		policy("off")
		allowed("widget, review off", show(desk, "asset", widget))

		policy("contributors")
		refused("widget, actor who cannot publish", show(desk, "asset", widget))
		allowed("widget, actor who can publish", show(env.owner, "asset", widget))

		policy("everyone")
		refused("widget, everyone reviewed", show(env.owner, "asset", widget))
		allowed("image, everyone reviewed", show(desk, "asset", image))
		allowed("playlist with the widget", show(desk, "playlist", playlist))

		exec(`UPDATE asset_variants SET player_compatible=FALSE WHERE asset_id=$1`, image)
		if response := show(desk, "asset", image); response.status != http.StatusUnprocessableEntity || response.code() != "presentation_not_ready" {
			t.Fatalf("unready image = %d %s", response.status, response.raw)
		}
	})
}
