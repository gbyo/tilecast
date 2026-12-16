package httpapi

import (
	"context"
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/playbackplan"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
	"github.com/tilecast/tilecast/apps/server/internal/presentations"
	"github.com/tilecast/tilecast/apps/server/internal/scheduling"
)

// withOperationsHarness is the iOS harness with the services the operations
// projections read, the way the production server composes them.
func withOperationsHarness(t *testing.T, run func(h *iosHarness, bearer string)) {
	withIOSHarness(t, func(h *iosHarness) {
		s := h.env.server
		s.operations = OperationsConfig{24, 250, 50, 10, 120, 30}
		s.playlists = playlists.NewService(h.env.pool, s.devices)
		s.scheduling = scheduling.NewService(h.env.pool, s.devices, scheduling.Limits{MaxSchedules: 100, MaxTargetsPerSchedule: 100, MaxGroupsPerScreen: 10, PrefetchDays: 7, ActivationGraceSeconds: 60, ClockSkewWarningSeconds: 300})
		s.presentations = presentations.NewService(h.env.pool, s.devices)
		s.playbackAgenda = playbackplan.NewSnapshotCurrent(s.db, s.playlists, s.scheduling, s.presentations)
		s.playbackPlan = playbackplan.NewInspector(s.playbackAgenda, playbackplan.NewHistory(s.db))
		credential := h.bootstrap().credential()
		run(h, tokenString(credential, "access_token"))
	})
}

func TestOperationsProjectionsOverNativeBearer(t *testing.T) {
	withOperationsHarness(t, func(h *iosHarness, bearer string) {
		ctx := context.Background()
		var org uuid.UUID
		if err := h.env.pool.QueryRow(ctx, `SELECT id FROM organization_settings`).Scan(&org); err != nil {
			t.Fatal(err)
		}
		// The harness screen has a credential and no contact, so it is
		// offline. A second screen was heard from five minutes ago, so it is
		// stale. A third screen's credential was revoked: screen lists leave
		// it out, as Studio does, and its detail offers no command.
		stale, revoked := uuid.New(), uuid.New()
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
		insertScopeIncident(t, h.env, &h.env.screenID, "playback", "Playback stopped")
		failed := uuid.New()
		if _, err := h.env.pool.Exec(ctx, `INSERT INTO player_commands(id,organization_id,screen_id,type,idempotency_key,state,created_at,expires_at,completed_at,safe_result_code) VALUES($1,$2,$3,'sync_now',$4,'failed',now()-interval '5 minutes',now()+interval '1 hour',now()-interval '4 minutes','sync_failed')`, failed, org, h.env.screenID, uuid.New()); err != nil {
			t.Fatal(err)
		}

		fleet := h.do(http.MethodGet, "/api/v1/operations/fleet", nil, withBearer(bearer))
		if fleet.status != http.StatusOK {
			t.Fatalf("fleet: %d %v", fleet.status, fleet.body)
		}
		data := fleet.data()
		if data["installationName"] != "Activity Test" {
			t.Fatalf("installationName = %v", data["installationName"])
		}
		screens := data["screens"].(map[string]any)
		if screens["total"].(float64) != 2 || screens["online"].(float64) != 0 {
			t.Fatalf("screens = %v", screens)
		}
		attention := data["attention"].(map[string]any)
		items := attention["items"].([]any)
		if attention["total"].(float64) != 2 || len(items) != 2 {
			t.Fatalf("attention = %v", attention)
		}
		// Offline with a playback incident outranks stale alone.
		first := items[0].(map[string]any)
		if first["screenId"] != h.env.screenID.String() || len(first["reasons"].([]any)) != 2 {
			t.Fatalf("first attention item = %v", first)
		}
		incidents, ok := data["incidents"].(map[string]any)
		if !ok || incidents["active"].(float64) < 1 {
			t.Fatalf("incidents = %v", data["incidents"])
		}
		permissions := data["permissions"].(map[string]any)
		for _, key := range []string{"sendCommands", "assignContent", "readActivity", "manageIncidents"} {
			if permissions[key] != true {
				t.Fatalf("owner permission %s = %v", key, permissions[key])
			}
		}

		list := h.do(http.MethodGet, "/api/v1/operations/screens", nil, withBearer(bearer))
		if list.status != http.StatusOK || len(list.data()["items"].([]any)) != 2 {
			t.Fatalf("screens: %d %v", list.status, list.body)
		}
		if _, ok := list.data()["groups"].([]any); !ok {
			t.Fatalf("groups must be an array: %v", list.data()["groups"])
		}
		// Each row carries its screenshot state, so a grid never reads each
		// screen. The stale screen has a stored capture; the harness screen
		// has none.
		if _, err := h.env.pool.Exec(ctx, `INSERT INTO screen_previews(screen_id,organization_id,lease_expires_at,capture_requested_at,captured_at,width,height,file_size,content_type,image_data) VALUES($1,$2,now()+interval '1 minute',now(),now()-interval '10 seconds',1080,1920,3,'image/jpeg','\x010203'::bytea)`, stale, org); err != nil {
			t.Fatal(err)
		}
		list = h.do(http.MethodGet, "/api/v1/operations/screens", nil, withBearer(bearer))
		rowPreviews := map[string]map[string]any{}
		for _, raw := range list.data()["items"].([]any) {
			row := raw.(map[string]any)
			preview, ok := row["preview"].(map[string]any)
			if !ok {
				t.Fatalf("row without preview: %v", row)
			}
			rowPreviews[row["id"].(string)] = preview
		}
		if preview := rowPreviews[stale.String()]; preview["status"] != "available" || preview["imageAvailable"] != true ||
			preview["width"] != float64(1080) || preview["height"] != float64(1920) || preview["capturedAt"] == nil {
			t.Fatalf("stale screen preview = %v", preview)
		}
		if preview := rowPreviews[h.env.screenID.String()]; preview["status"] != "unavailable" || preview["imageAvailable"] != false ||
			preview["captureAvailable"] != false || preview["captureReason"] != "not_connected" {
			t.Fatalf("harness screen preview = %v", preview)
		}

		detail := h.do(http.MethodGet, "/api/v1/operations/screens/"+h.env.screenID.String(), nil, withBearer(bearer))
		if detail.status != http.StatusOK {
			t.Fatalf("detail: %d %v", detail.status, detail.body)
		}
		screen := detail.data()
		for _, key := range []string{"upcoming", "overrides", "incidents", "actions", "commands"} {
			if _, ok := screen[key].([]any); !ok {
				t.Fatalf("%s must be an array: %v", key, screen[key])
			}
		}
		if expected := screen["expected"].(map[string]any); expected["source"] == "" || expected["source"] == nil {
			t.Fatalf("expected source missing: %v", expected)
		}
		presentations := map[string]map[string]any{}
		for _, raw := range screen["presentations"].([]any) {
			item := raw.(map[string]any)
			presentations[item["id"].(string)] = item
		}
		// The harness screen is offline: Watch Live names why it cannot
		// start, and Show Now is offered to an Owner.
		if live := presentations["watch_live"]; live["available"] != false || live["reason"] != "not_connected" ||
			live["path"] != "/__native/modal/live-stream/"+h.env.screenID.String() {
			t.Fatalf("watch_live = %v", live)
		}
		if showNow := presentations["show_now"]; showNow["available"] != true ||
			showNow["path"] != "/__native/modal/quick-present/screen/"+h.env.screenID.String() {
			t.Fatalf("show_now = %v", showNow)
		}
		commands := screen["commands"].([]any)
		if len(commands) != 1 || commands[0].(map[string]any)["state"] != "failed" {
			t.Fatalf("commands = %v", commands)
		}
		actions := map[string]map[string]any{}
		for _, raw := range screen["actions"].([]any) {
			action := raw.(map[string]any)
			actions[action["id"].(string)] = action
		}
		if actions["identify"]["available"] != true {
			t.Fatalf("identify_screen = %v", actions["identify"])
		}
		if actions["display_off"]["available"] != false || actions["display_off"]["reason"] != "unsupported_by_display" {
			t.Fatalf("display_power_off = %v", actions["display_off"])
		}

		revokedDetail := h.do(http.MethodGet, "/api/v1/operations/screens/"+revoked.String(), nil, withBearer(bearer))
		for _, raw := range revokedDetail.data()["actions"].([]any) {
			action := raw.(map[string]any)
			if action["available"] != false || action["reason"] != "no_active_credential" {
				t.Fatalf("revoked screen action = %v", action)
			}
		}

		activity := h.do(http.MethodGet, "/api/v1/operations/activity", nil, withBearer(bearer))
		if activity.status != http.StatusOK {
			t.Fatalf("activity: %d %v", activity.status, activity.body)
		}
		kinds := map[string]bool{}
		for _, raw := range activity.data()["items"].([]any) {
			kinds[raw.(map[string]any)["kind"].(string)] = true
		}
		if !kinds["incident"] || !kinds["command"] {
			t.Fatalf("activity kinds = %v", kinds)
		}

		content := h.do(http.MethodGet, "/api/v1/operations/content?type=playlist", nil, withBearer(bearer))
		if content.status != http.StatusOK {
			t.Fatalf("content: %d %v", content.status, content.body)
		}
		if invalid := h.do(http.MethodGet, "/api/v1/operations/content?type=media", nil, withBearer(bearer)); invalid.status != http.StatusUnprocessableEntity {
			t.Fatalf("invalid content type: %d", invalid.status)
		}
		if missing := h.do(http.MethodGet, "/api/v1/operations/deployments/"+uuid.NewString(), nil, withBearer(bearer)); missing.status != http.StatusNotFound || missing.errorCode() != "deployment_not_found" {
			t.Fatalf("missing deployment: %d %v", missing.status, missing.body)
		}
		// Screenshot previews accept the same native bearer credential.
		previewPath := "/api/v1/screens/" + h.env.screenID.String() + "/preview"
		if preview := h.do(http.MethodGet, previewPath, nil, withBearer(bearer)); preview.status != http.StatusOK {
			t.Fatalf("preview metadata over bearer: %d %v", preview.status, preview.body)
		}
		if renewed := h.do(http.MethodPost, previewPath+"-session", map[string]any{}, withBearer(bearer)); renewed.status != http.StatusOK {
			t.Fatalf("preview lease over bearer: %d %v", renewed.status, renewed.body)
		}
		if image := h.do(http.MethodGet, previewPath+"/image?maxWidth=10", nil, withBearer(bearer)); image.status != http.StatusUnprocessableEntity || image.errorCode() != "invalid_max_width" {
			t.Fatalf("preview maxWidth bound: %d %v", image.status, image.body)
		}
		if anonymous := h.do(http.MethodGet, "/api/v1/operations/fleet", nil, nil); anonymous.status != http.StatusUnauthorized {
			t.Fatalf("anonymous fleet: %d", anonymous.status)
		}
	})
}

func TestOperationsProjectionsRespectScreenScope(t *testing.T) {
	withOperationsHarness(t, func(h *iosHarness, _ string) {
		inScope, outOfScope, scoped := scopedActivityFixture(t, h.env)
		insertScopeIncident(t, h.env, &outOfScope, "playback", "Hidden incident")
		hash, err := auth.HashPassword("scoped editor password")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := h.env.pool.Exec(context.Background(), `UPDATE users SET password_hash=$2 WHERE id=$1`, scoped.User.ID, hash); err != nil {
			t.Fatal(err)
		}
		login, err := h.env.server.auth.Login(t.Context(), auth.LoginInput{Username: scoped.User.Username, Password: "scoped editor password"}, auth.MFAPolicyNone)
		if err != nil || login.Session == nil {
			t.Fatalf("login: %v", err)
		}
		session := withCookie(&http.Cookie{Name: "tilecast_session", Value: login.Session.Token})

		fleet := h.do(http.MethodGet, "/api/v1/operations/fleet", nil, session)
		if fleet.status != http.StatusOK {
			t.Fatalf("fleet: %d %v", fleet.status, fleet.body)
		}
		if total := fleet.data()["screens"].(map[string]any)["total"]; total != float64(1) {
			t.Fatalf("scoped fleet total = %v", total)
		}
		for _, raw := range fleet.data()["attention"].(map[string]any)["items"].([]any) {
			if raw.(map[string]any)["screenId"] == outOfScope.String() {
				t.Fatal("attention leaked an out-of-scope screen")
			}
		}
		if incidents, ok := fleet.data()["incidents"].(map[string]any); ok {
			for _, raw := range incidents["items"].([]any) {
				if raw.(map[string]any)["title"] == "Hidden incident" {
					t.Fatal("fleet leaked an out-of-scope incident")
				}
			}
		}
		if fleet.data()["permissions"].(map[string]any)["sendCommands"] != false {
			t.Fatal("an Editor cannot send screen commands")
		}
		list := h.do(http.MethodGet, "/api/v1/operations/screens", nil, session)
		if items := list.data()["items"].([]any); len(items) != 1 || items[0].(map[string]any)["id"] != inScope.String() {
			t.Fatalf("scoped screens = %v", list.body)
		}
		if detail := h.do(http.MethodGet, "/api/v1/operations/screens/"+inScope.String(), nil, session); detail.status != http.StatusOK {
			t.Fatalf("in-scope detail = %d %v", detail.status, detail.body)
		}
		if detail := h.do(http.MethodGet, "/api/v1/operations/screens/"+outOfScope.String(), nil, session); detail.status != http.StatusNotFound {
			t.Fatalf("out-of-scope detail = %d, want 404", detail.status)
		}
		activity := h.do(http.MethodGet, "/api/v1/operations/activity", nil, session)
		for _, raw := range activity.data()["items"].([]any) {
			if raw.(map[string]any)["screenId"] == outOfScope.String() {
				t.Fatal("activity leaked an out-of-scope screen")
			}
		}
	})
}
