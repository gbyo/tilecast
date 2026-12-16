package httpapi

import (
	"context"
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
)

func TestOperationsGroupProjectionAndCommands(t *testing.T) {
	withOperationsHarness(t, func(h *iosHarness, bearer string) {
		ctx := context.Background()
		var org uuid.UUID
		if err := h.env.pool.QueryRow(ctx, `SELECT id FROM organization_settings`).Scan(&org); err != nil {
			t.Fatal(err)
		}
		// The group holds the harness screen, a stale screen with a
		// credential, and a screen whose credential was revoked.
		stale, revoked, group := uuid.New(), uuid.New(), uuid.New()
		for _, screen := range []struct {
			id   uuid.UUID
			name string
		}{{stale, "Gym Board"}, {revoked, "Old Kiosk"}} {
			if _, err := h.env.pool.Exec(ctx, `INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone) VALUES($1,$2,$3,$4,'linux','Test','PC','','1.0',1920,1080,1,'en-US','UTC')`, screen.id, org, uuid.NewString(), screen.name); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := h.env.pool.Exec(ctx, `UPDATE screens SET last_heartbeat_at=now()-interval '5 minutes' WHERE id=$1`, stale); err != nil {
			t.Fatal(err)
		}
		if _, err := h.env.pool.Exec(ctx, `INSERT INTO device_credentials(id,screen_id,public_id,secret_hash,revoked_at) VALUES($1,$2,$3,'\x00'::bytea,NULL),($4,$5,$6,'\x00'::bytea,now())`, uuid.New(), stale, uuid.NewString(), uuid.New(), revoked, uuid.NewString()); err != nil {
			t.Fatal(err)
		}
		if _, err := h.env.pool.Exec(ctx, `INSERT INTO screen_groups(id,organization_id,name) VALUES($1,$2,'Lobby wall')`, group, org); err != nil {
			t.Fatal(err)
		}
		for _, screen := range []uuid.UUID{h.env.screenID, stale, revoked} {
			if _, err := h.env.pool.Exec(ctx, `INSERT INTO screen_group_memberships(screen_group_id,screen_id) VALUES($1,$2)`, group, screen); err != nil {
				t.Fatal(err)
			}
		}

		path := "/api/v1/operations/groups/" + group.String()
		detail := h.do(http.MethodGet, path, nil, withBearer(bearer))
		if detail.status != http.StatusOK {
			t.Fatalf("group detail: %d %v", detail.status, detail.body)
		}
		data := detail.data()
		if data["studioPath"] != "/groups/"+group.String() || data["name"] != "Lobby wall" {
			t.Fatalf("group detail = %v", data)
		}
		summary := data["summary"].(map[string]any)
		if summary["total"] != float64(2) || summary["online"] != float64(0) || summary["attention"] != float64(2) {
			t.Fatalf("summary = %v", summary)
		}
		presentations, _ := data["presentations"].([]any)
		if len(presentations) != 1 || presentations[0].(map[string]any)["id"] != "show_now" ||
			presentations[0].(map[string]any)["path"] != "/__native/modal/quick-present/group/"+group.String() {
			t.Fatalf("group presentations = %v", data["presentations"])
		}
		for _, raw := range data["screens"].([]any) {
			if _, ok := raw.(map[string]any)["preview"].(map[string]any); !ok {
				t.Fatalf("member row without preview: %v", raw)
			}
		}
		actions := map[string]map[string]any{}
		for _, raw := range data["actions"].([]any) {
			action := raw.(map[string]any)
			actions[action["id"].(string)] = action
		}
		identify := actions["identify"]
		if identify["available"] != true || identify["eligible"] != float64(2) || identify["total"] != float64(3) {
			t.Fatalf("identify = %v", identify)
		}
		// No member reports display power control.
		if off := actions["display_off"]; off["available"] != false || off["reason"] != "no_eligible_screens" {
			t.Fatalf("display_off = %v", off)
		}

		key := uuid.New()
		body := map[string]any{"type": "identify_screen", "fingerprint": "stale", "idempotencyKey": key}
		if conflict := h.do(http.MethodPost, path+"/commands", body, withBearer(bearer)); conflict.status != http.StatusConflict || conflict.errorCode() != "group_preview_stale" {
			t.Fatalf("stale fingerprint: %d %v", conflict.status, conflict.body)
		}
		body["fingerprint"] = identify["fingerprint"]
		sent := h.do(http.MethodPost, path+"/commands", body, withBearer(bearer))
		if sent.status != http.StatusAccepted {
			t.Fatalf("group command: %d %v", sent.status, sent.body)
		}
		result := sent.data()
		if result["queued"] != float64(2) || result["skipped"] != float64(1) || result["failed"] != float64(0) {
			t.Fatalf("group command result = %v", result)
		}
		commandIDs := map[string]string{}
		for _, raw := range result["results"].([]any) {
			item := raw.(map[string]any)
			if item["screenId"] == revoked.String() {
				if item["state"] != "skipped" || item["reason"] != "no_active_credential" {
					t.Fatalf("revoked member = %v", item)
				}
				continue
			}
			commandIDs[item["screenId"].(string)] = item["commandId"].(string)
		}
		// A repeated request returns the same commands and queues nothing.
		again := h.do(http.MethodPost, path+"/commands", body, withBearer(bearer))
		for _, raw := range again.data()["results"].([]any) {
			item := raw.(map[string]any)
			if id, ok := commandIDs[item["screenId"].(string)]; ok && item["commandId"] != id {
				t.Fatalf("retry queued a new command: %v", item)
			}
		}
		var count int
		if err := h.env.pool.QueryRow(ctx, `SELECT count(*) FROM player_commands WHERE type='identify_screen' AND screen_id=ANY($1)`, []uuid.UUID{h.env.screenID, stale}).Scan(&count); err != nil || count != 2 {
			t.Fatalf("queued commands = %d (%v), want 2", count, err)
		}
		tracked := h.do(http.MethodGet, path, nil, withBearer(bearer)).data()["commands"].([]any)
		if len(tracked) != 2 || tracked[0].(map[string]any)["screenName"] == "" {
			t.Fatalf("group commands = %v", tracked)
		}
		if invalid := h.do(http.MethodPost, path+"/commands", map[string]any{"type": "restart_player_process", "fingerprint": "x", "idempotencyKey": uuid.New()}, withBearer(bearer)); invalid.status != http.StatusUnprocessableEntity {
			t.Fatalf("restart for a group: %d", invalid.status)
		}
		if missing := h.do(http.MethodGet, "/api/v1/operations/groups/"+uuid.NewString(), nil, withBearer(bearer)); missing.status != http.StatusNotFound {
			t.Fatalf("missing group: %d", missing.status)
		}

		// The screen projection names its Studio page and says why a capture
		// cannot be requested: the harness screen is offline.
		screen := h.do(http.MethodGet, "/api/v1/operations/screens/"+h.env.screenID.String(), nil, withBearer(bearer)).data()
		if screen["studioPath"] != "/screens/"+h.env.screenID.String() {
			t.Fatalf("screen studioPath = %v", screen["studioPath"])
		}
		preview := screen["preview"].(map[string]any)
		if preview["captureAvailable"] != false || preview["captureReason"] != "not_connected" || preview["protected"] != false {
			t.Fatalf("preview = %v", preview)
		}
		revokedPreview := h.do(http.MethodGet, "/api/v1/operations/screens/"+revoked.String(), nil, withBearer(bearer)).data()["preview"].(map[string]any)
		if revokedPreview["captureReason"] != "no_active_credential" {
			t.Fatalf("revoked preview = %v", revokedPreview)
		}
		if fleet := h.do(http.MethodGet, "/api/v1/operations/fleet", nil, withBearer(bearer)).data(); fleet["studioPath"] != "/screens" || fleet["updatesStudioPath"] != "/settings/system/updates" {
			t.Fatalf("fleet studioPath = %v", fleet["studioPath"])
		}

		// The deployment projection lists each target, failed first.
		var owner uuid.UUID
		if err := h.env.pool.QueryRow(ctx, `SELECT id FROM users WHERE role='owner' ORDER BY created_at LIMIT 1`).Scan(&owner); err != nil {
			t.Fatal(err)
		}
		release, deployment := uuid.New(), uuid.New()
		if _, err := h.env.pool.Exec(ctx, `INSERT INTO player_releases(id,platform,player_family,source,channel,version_code,version_name,release_notes,published_at,apk_name,apk_size,apk_sha256,signing_certificate_sha256,manifest,manifest_signature,cache_status,verification_status,imported_by) VALUES($1,'linux','electron-linux','upload','stable',2006,'0.2.6','',now(),'tilecast-player.AppImage',4096,$2,'','{}'::jsonb,'signature','cached','verified',$3)`, release, "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd", owner); err != nil {
			t.Fatal(err)
		}
		if _, err := h.env.pool.Exec(ctx, `INSERT INTO update_deployments(id,release_id,name,mode,status,created_by) VALUES($1,$2,'Linux 0.2.6','install_now','active',$3)`, deployment, release, owner); err != nil {
			t.Fatal(err)
		}
		if _, err := h.env.pool.Exec(ctx, `INSERT INTO screen_update_states(deployment_id,screen_id,expected_version_code,state,safe_error) VALUES($1,$2,2006,'pending',NULL),($1,$3,2006,'failed','installer_conflict')`, deployment, h.env.screenID, stale); err != nil {
			t.Fatal(err)
		}
		progress := h.do(http.MethodGet, "/api/v1/operations/deployments/"+deployment.String(), nil, withBearer(bearer))
		if progress.status != http.StatusOK {
			t.Fatalf("deployment: %d %v", progress.status, progress.body)
		}
		item := progress.data()["deployment"].(map[string]any)
		targets := item["screens"].([]any)
		if len(targets) != 2 || targets[0].(map[string]any)["screenId"] != stale.String() || targets[0].(map[string]any)["safeError"] != "installer_conflict" {
			t.Fatalf("deployment screens = %v", targets)
		}
		if item["studioPath"] != "/settings/system/updates" || item["failed"] != float64(1) {
			t.Fatalf("deployment = %v", item)
		}
	})
}

func TestOperationsGroupRespectsScope(t *testing.T) {
	withOperationsHarness(t, func(h *iosHarness, _ string) {
		ctx := context.Background()
		inScope, outOfScope, scoped := scopedActivityFixture(t, h.env)
		var org uuid.UUID
		if err := h.env.pool.QueryRow(ctx, `SELECT id FROM organization_settings`).Scan(&org); err != nil {
			t.Fatal(err)
		}
		visible, hidden := uuid.New(), uuid.New()
		if _, err := h.env.pool.Exec(ctx, `INSERT INTO screen_groups(id,organization_id,name) VALUES($1,$2,'Visible'),($3,$2,'Hidden')`, visible, org, hidden); err != nil {
			t.Fatal(err)
		}
		if _, err := h.env.pool.Exec(ctx, `INSERT INTO screen_group_memberships(screen_group_id,screen_id) VALUES($1,$2),($3,$4)`, visible, inScope, hidden, outOfScope); err != nil {
			t.Fatal(err)
		}
		hash, err := auth.HashPassword("scoped editor password")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := h.env.pool.Exec(ctx, `UPDATE users SET password_hash=$2 WHERE id=$1`, scoped.User.ID, hash); err != nil {
			t.Fatal(err)
		}
		login, err := h.env.server.auth.Login(t.Context(), auth.LoginInput{Username: scoped.User.Username, Password: "scoped editor password"}, auth.MFAPolicyNone)
		if err != nil || login.Session == nil {
			t.Fatalf("login: %v", err)
		}
		session := withCookie(&http.Cookie{Name: "tilecast_session", Value: login.Session.Token})

		if fleet := h.do(http.MethodGet, "/api/v1/operations/fleet", nil, session).data(); fleet["updatesStudioPath"] != nil {
			t.Fatalf("an Editor cannot open the updates page: %v", fleet["updatesStudioPath"])
		}
		detail := h.do(http.MethodGet, "/api/v1/operations/groups/"+visible.String(), nil, session)
		if detail.status != http.StatusOK {
			t.Fatalf("visible group: %d %v", detail.status, detail.body)
		}
		for _, raw := range detail.data()["actions"].([]any) {
			if action := raw.(map[string]any); action["available"] != false || action["reason"] != "permission_denied" {
				t.Fatalf("an Editor cannot send group commands: %v", action)
			}
		}
		// A group whose members are outside the caller's access is out of reach.
		if answer := h.do(http.MethodGet, "/api/v1/operations/groups/"+hidden.String(), nil, session); answer.status != http.StatusNotFound {
			t.Fatalf("hidden group: %d, want 404", answer.status)
		}
		// The Editor role lacks screen.manage, so the command route refuses
		// before it reads the group.
		sent := h.do(http.MethodPost, "/api/v1/operations/groups/"+visible.String()+"/commands",
			map[string]any{"type": "identify_screen", "fingerprint": "x", "idempotencyKey": uuid.New()},
			func(request *http.Request) {
				session(request)
				request.Header.Set("X-CSRF-Token", login.Session.CSRFToken)
			})
		if sent.status != http.StatusForbidden {
			t.Fatalf("editor group command: %d %v", sent.status, sent.body)
		}
	})
}
