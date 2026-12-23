package httpapi

import (
	"context"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/devices"
)

func opsExec(t *testing.T, h *iosHarness, query string, args ...any) {
	t.Helper()
	if _, err := h.env.pool.Exec(context.Background(), query, args...); err != nil {
		t.Fatalf("%s: %v", query, err)
	}
}

func opsOrganization(t *testing.T, h *iosHarness) uuid.UUID {
	t.Helper()
	var org uuid.UUID
	if err := h.env.pool.QueryRow(context.Background(), `SELECT id FROM organization_settings`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	return org
}

// opsInsertScreens adds count live screens named "<prefix> 0001"... that
// heard from a Player a minute ago, so none needs attention by status.
func opsInsertScreens(t *testing.T, h *iosHarness, prefix string, count int) {
	t.Helper()
	opsExec(t, h, `INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone,last_heartbeat_at)
		SELECT gen_random_uuid(),$1,gen_random_uuid()::text,$2||' '||lpad(g::text,4,'0'),'linux','Test','PC','','1.0',1920,1080,1,'en-US','UTC',now()-interval '1 minute'
		FROM generate_series(1,$3) g`, opsOrganization(t, h), prefix, count)
	opsExec(t, h, `INSERT INTO device_credentials(id,screen_id,public_id,secret_hash)
		SELECT gen_random_uuid(),id,gen_random_uuid()::text,'\x00'::bytea FROM screens WHERE name LIKE $1||' %'`, prefix)
}

func TestOperationsProjectionsReadPastTheScreenListCap(t *testing.T) {
	withOperationsHarness(t, func(h *iosHarness, bearer string) {
		opsInsertScreens(t, h, "Floor", 501)
		// The last screen by name is the only member of the group. Screens
		// 1 to 201 each have a playback incident: attention counts every one.
		var last uuid.UUID
		if err := h.env.pool.QueryRow(context.Background(), `SELECT id FROM screens WHERE name='Floor 0501'`).Scan(&last); err != nil {
			t.Fatal(err)
		}
		group := uuid.New()
		opsExec(t, h, `INSERT INTO screen_groups(id,organization_id,name) VALUES($1,$2,'Far wall')`, group, opsOrganization(t, h))
		opsExec(t, h, `INSERT INTO screen_group_memberships(screen_group_id,screen_id) VALUES($1,$2)`, group, last)
		opsExec(t, h, `INSERT INTO incidents(id,incident_type,severity,status,title,opened_at,last_seen_at,primary_screen_id,dedupe_key)
			SELECT gen_random_uuid(),'playback','error','open','Playback stopped',now(),now(),s.id,'cap:'||s.id
			FROM (SELECT id FROM screens WHERE name LIKE 'Floor %' ORDER BY name LIMIT 201) s`)

		fleet := h.do(http.MethodGet, "/api/v1/operations/fleet", nil, withBearer(bearer))
		if fleet.status != http.StatusOK {
			t.Fatalf("fleet: %d %v", fleet.status, fleet.body)
		}
		data := fleet.data()
		if total := data["screens"].(map[string]any)["total"]; total != float64(502) {
			t.Fatalf("screens.total = %v, want 502", total)
		}
		// 201 playback incidents, and the offline harness screen.
		if total := data["attention"].(map[string]any)["total"]; total != float64(202) {
			t.Fatalf("attention.total = %v, want 202", total)
		}
		if cache := fleet.header.Get("Cache-Control"); cache != "no-store" {
			t.Fatalf("Cache-Control = %q", cache)
		}

		screens := h.do(http.MethodGet, "/api/v1/operations/screens", nil, withBearer(bearer)).data()
		items := screens["items"].([]any)
		if len(items) != 502 {
			t.Fatalf("screens listed = %d, want 502", len(items))
		}
		withReasons := 0
		for _, raw := range items {
			if len(raw.(map[string]any)["attention"].([]any)) > 0 {
				withReasons++
			}
		}
		if withReasons != 202 {
			t.Fatalf("screens with attention reasons = %d, want 202", withReasons)
		}

		detail := h.do(http.MethodGet, "/api/v1/operations/groups/"+group.String(), nil, withBearer(bearer))
		if detail.status != http.StatusOK {
			t.Fatalf("group: %d %v", detail.status, detail.body)
		}
		summary := detail.data()["summary"].(map[string]any)
		if summary["total"] != float64(1) {
			t.Fatalf("group summary = %v, want the member past the first 500 screens", summary)
		}
	})
}

func TestOperationsContentFollowsPublishedPlaylists(t *testing.T) {
	withOperationsHarness(t, func(h *iosHarness, bearer string) {
		org := opsOrganization(t, h)
		var owner uuid.UUID
		if err := h.env.pool.QueryRow(context.Background(), `SELECT id FROM users WHERE role='owner' ORDER BY created_at LIMIT 1`).Scan(&owner); err != nil {
			t.Fatal(err)
		}
		asset := uuid.New()
		opsExec(t, h, `INSERT INTO assets(id,organization_id,name,type,original_filename,detected_mime_type,sha256,original_size,width,height,processing_status,created_by) VALUES($1,$2,'Poster','image','poster.png','image/png',$3,100,1920,1080,'ready',$4)`, asset, org, make([]byte, 32), owner)
		published := uuid.New()
		opsExec(t, h, `INSERT INTO playlists(id,organization_id,name,description,source_type,created_by) VALUES($1,$2,'Published loop','','static',$3)`, published, org, owner)
		opsExec(t, h, `INSERT INTO playlist_drafts(playlist_id,revision,published_draft_revision,name,description,source_type,tag_match,tag_image_duration_ms,updated_by) VALUES($1,2,1,'Published loop','','static','any',10000,$2)`, published, owner)
		opsExec(t, h, `INSERT INTO playlist_items(id,playlist_id,asset_id,position,duration_ms) VALUES($1,$2,$3,0,10000)`, uuid.New(), published, asset)
		// The draft has no items, but playback still uses the published ones.
		// Fifty-one newer playlists with nothing to play must not push it out.
		opsExec(t, h, `INSERT INTO playlists(id,organization_id,name,description,source_type,created_by,updated_at)
			SELECT gen_random_uuid(),$1,'Empty '||g,'','static',$2,now()+make_interval(secs => g) FROM generate_series(1,51) g`, org, owner)

		list := func(query string) []map[string]any {
			t.Helper()
			response := h.do(http.MethodGet, "/api/v1/operations/content?"+query, nil, withBearer(bearer))
			if response.status != http.StatusOK {
				t.Fatalf("content %q: %d %v", query, response.status, response.body)
			}
			result := []map[string]any{}
			for _, raw := range response.data()["items"].([]any) {
				result = append(result, raw.(map[string]any))
			}
			return result
		}
		items := list("type=playlist")
		if len(items) != 50 || items[0]["name"] != "Published loop" || items[0]["ready"] != true {
			t.Fatalf("content = first %v of %d items", items[0], len(items))
		}
		for _, item := range items[1:] {
			if item["ready"] != false {
				t.Fatalf("an empty playlist is ready: %v", item)
			}
		}

		// The search limit counts characters. A term of 61 two-byte characters
		// is valid, and a longer one is cut between characters.
		for _, term := range []string{strings.Repeat("é", 61), strings.Repeat("a", 119) + "éé"} {
			if response := h.do(http.MethodGet, "/api/v1/operations/content?search="+url.QueryEscape(term), nil, withBearer(bearer)); response.status != http.StatusOK {
				t.Fatalf("search of %d characters: %d %v", len([]rune(term)), response.status, response.body)
			}
		}
	})
}

func TestOperationsActivityUsesTheEventTime(t *testing.T) {
	withOperationsHarness(t, func(h *iosHarness, bearer string) {
		// A recovery now of an incident that last failed 25 hours ago is
		// recent activity, and so is an acknowledgment. Forty-one older active
		// incidents, more severe, do not push them out of the limit.
		screen := h.env.screenID
		opsExec(t, h, `INSERT INTO incidents(id,incident_type,severity,status,title,opened_at,last_seen_at,recovered_at,primary_screen_id,dedupe_key)
			VALUES($1,'playback','warning','recovered','Recovered now',now()-interval '26 hours',now()-interval '25 hours',now(),$2,'activity:recovered')`, uuid.New(), screen)
		opsExec(t, h, `INSERT INTO incidents(id,incident_type,severity,status,title,opened_at,last_seen_at,primary_screen_id,dedupe_key)
			SELECT gen_random_uuid(),'content','critical','open','Active '||g,now()-interval '3 hours',now()-interval '2 hours',NULL,'activity:old:'||g FROM generate_series(1,41) g`)

		response := h.do(http.MethodGet, "/api/v1/operations/activity", nil, withBearer(bearer))
		if response.status != http.StatusOK {
			t.Fatalf("activity: %d %v", response.status, response.body)
		}
		items := response.data()["items"].([]any)
		if len(items) == 0 {
			t.Fatal("activity is empty")
		}
		first := items[0].(map[string]any)
		if first["kind"] != "incident" || first["state"] != "recovered" {
			t.Fatalf("newest activity = %v, want the recovery", first)
		}

		// A cancelled deployment ends when it was cancelled.
		var owner uuid.UUID
		if err := h.env.pool.QueryRow(context.Background(), `SELECT id FROM users WHERE role='owner' ORDER BY created_at LIMIT 1`).Scan(&owner); err != nil {
			t.Fatal(err)
		}
		release, deployment := uuid.New(), uuid.New()
		opsExec(t, h, `INSERT INTO player_releases(id,platform,player_family,source,channel,version_code,version_name,release_notes,published_at,apk_name,apk_size,apk_sha256,signing_certificate_sha256,manifest,manifest_signature,cache_status,verification_status,imported_by) VALUES($1,'linux','electron-linux','upload','stable',2006,'0.2.6','',now(),'tilecast-player.AppImage',4096,$2,'','{}'::jsonb,'signature','cached','verified',$3)`, release, strings.Repeat("d", 64), owner)
		opsExec(t, h, `INSERT INTO update_deployments(id,release_id,name,mode,status,created_by,cancelled_at) VALUES($1,$2,'Stopped rollout','install_now','cancelled',$3,now())`, deployment, release, owner)
		opsExec(t, h, `INSERT INTO screen_update_states(deployment_id,screen_id,expected_version_code,state) VALUES($1,$2,2006,'cancelled')`, deployment, screen)
		found := false
		for _, raw := range h.do(http.MethodGet, "/api/v1/operations/activity", nil, withBearer(bearer)).data()["items"].([]any) {
			item := raw.(map[string]any)
			if item["kind"] == "deployment" && item["deploymentId"] == deployment.String() && item["state"] == "cancelled" {
				found = true
			}
		}
		if !found {
			t.Fatal("a cancelled deployment is missing from activity")
		}
		fleet := h.do(http.MethodGet, "/api/v1/operations/fleet", nil, withBearer(bearer)).data()
		listed := false
		for _, raw := range fleet["operations"].(map[string]any)["deployments"].([]any) {
			listed = listed || raw.(map[string]any)["id"] == deployment.String()
		}
		if !listed {
			t.Fatal("a cancelled deployment is missing from the fleet")
		}
	})
}

func TestOperationsGroupActionResumesItsStoredPlan(t *testing.T) {
	withOperationsHarness(t, func(h *iosHarness, bearer string) {
		org := opsOrganization(t, h)
		member, late, group := uuid.New(), uuid.New(), uuid.New()
		for _, screen := range []struct {
			id   uuid.UUID
			name string
		}{{member, "Gym Board"}, {late, "Late Board"}} {
			opsExec(t, h, `INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone) VALUES($1,$2,$3,$4,'linux','Test','PC','','1.0',1920,1080,1,'en-US','UTC')`, screen.id, org, uuid.NewString(), screen.name)
			opsExec(t, h, `INSERT INTO device_credentials(id,screen_id,public_id,secret_hash) VALUES($1,$2,$3,'\x00'::bytea)`, uuid.New(), screen.id, uuid.NewString())
		}
		opsExec(t, h, `INSERT INTO screen_groups(id,organization_id,name) VALUES($1,$2,'Lobby wall')`, group, org)
		opsExec(t, h, `INSERT INTO screen_group_memberships(screen_group_id,screen_id) VALUES($1,$2),($1,$3)`, group, h.env.screenID, member)

		path := "/api/v1/operations/groups/" + group.String()
		actions := h.do(http.MethodGet, path, nil, withBearer(bearer)).data()["actions"].([]any)
		var fingerprint string
		for _, raw := range actions {
			if action := raw.(map[string]any); action["id"] == "identify" {
				fingerprint = action["fingerprint"].(string)
			}
		}
		key := uuid.New()
		body := map[string]any{"type": "identify_screen", "fingerprint": fingerprint, "idempotencyKey": key}
		first := h.do(http.MethodPost, path+"/commands", body, withBearer(bearer))
		if first.status != http.StatusAccepted || first.data()["queued"] != float64(2) {
			t.Fatalf("group command: %d %v", first.status, first.body)
		}
		var payload string
		if err := h.env.pool.QueryRow(context.Background(), `SELECT payload::text FROM player_commands WHERE screen_id=$1 AND type='identify_screen'`, member).Scan(&payload); err != nil || !strings.Contains(payload, `"durationSeconds"`) {
			t.Fatalf("identify payload = %q (%v), want a bounded duration", payload, err)
		}

		// A member joins after the confirmation. The request key still names
		// the confirmed plan: a replay returns its outcomes and queues nothing.
		opsExec(t, h, `INSERT INTO screen_group_memberships(screen_group_id,screen_id) VALUES($1,$2)`, group, late)
		replay := h.do(http.MethodPost, path+"/commands", body, withBearer(bearer))
		if replay.status != http.StatusAccepted || replay.data()["queued"] != float64(2) || replay.data()["total"] != float64(2) {
			t.Fatalf("replay: %d %v", replay.status, replay.body)
		}
		var queued int
		if err := h.env.pool.QueryRow(context.Background(), `SELECT count(*) FROM player_commands WHERE type='identify_screen' AND screen_id=$1`, late).Scan(&queued); err != nil || queued != 0 {
			t.Fatalf("a late member received %d commands (%v)", queued, err)
		}
		// A new key with the old fingerprint is stale, and the key cannot be
		// reused for another action.
		if stale := h.do(http.MethodPost, path+"/commands", map[string]any{"type": "identify_screen", "fingerprint": fingerprint, "idempotencyKey": uuid.New()}, withBearer(bearer)); stale.status != http.StatusConflict || stale.errorCode() != "group_preview_stale" {
			t.Fatalf("stale: %d %v", stale.status, stale.body)
		}
		if reused := h.do(http.MethodPost, path+"/commands", map[string]any{"type": "sync_now", "fingerprint": fingerprint, "idempotencyKey": key}, withBearer(bearer)); reused.status != http.StatusConflict || reused.errorCode() != "group_action_conflict" {
			t.Fatalf("reused key: %d %v", reused.status, reused.body)
		}
		// Cleanup of the command rows does not reopen the action.
		opsExec(t, h, `DELETE FROM player_commands WHERE type='identify_screen'`)
		if again := h.do(http.MethodPost, path+"/commands", body, withBearer(bearer)); again.status != http.StatusAccepted || again.data()["queued"] != float64(2) {
			t.Fatalf("replay after cleanup: %d %v", again.status, again.body)
		}
		if err := h.env.pool.QueryRow(context.Background(), `SELECT count(*) FROM player_commands WHERE type='identify_screen'`).Scan(&queued); err != nil || queued != 0 {
			t.Fatalf("replay after cleanup queued %d commands (%v)", queued, err)
		}
	})
}

func TestOperationsCaptureReasonKeepsTransientFailuresRetryable(t *testing.T) {
	screen := devices.Screen{Enabled: true, HasActiveCredential: true, Status: devices.StatusOnline}
	if reason := opsCaptureReason(screen, "renderer_capture_unavailable"); reason != "" {
		t.Fatalf("a transient renderer failure blocks capture: %q", reason)
	}
	if reason := opsCaptureReason(screen, "capture_unsupported"); reason != "unsupported_by_player" {
		t.Fatalf("unsupported capture = %q", reason)
	}
}
