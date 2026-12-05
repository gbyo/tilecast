package httpapi

import (
	"bytes"
	"crypto/mldsa"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/authz"
	"github.com/tilecast/tilecast/apps/server/internal/updates"
)

func (f *edgeFixture) preview(t *testing.T, input updateSelection, role string) (updatePreview, int) {
	t.Helper()
	body, _ := json.Marshal(input)
	request := requestWithTestPrincipal(httptest.NewRequest(http.MethodPost, "/api/v1/update-deployments/preview", bytes.NewReader(body)), auth.Session{User: auth.User{ID: f.user, Role: role}})
	response := httptest.NewRecorder()
	f.server.previewUpdateDeployment(response, request)
	var envelope struct{ Data updatePreview }
	if response.Code == 200 {
		if err := json.Unmarshal(response.Body.Bytes(), &envelope); err != nil {
			t.Fatal(err)
		}
	}
	return envelope.Data, response.Code
}

func TestUpdatePreviewAndroidSDKAndCurrentRules(t *testing.T) {
	f := newEdgeFixture(t)
	release := f.edgeRelease(t, "x86_64")
	if _, err := f.pool.Exec(f.ctx, `UPDATE player_releases SET platform='android',player_family='android',architecture='',application_id='org.tilecast.player',apk_name='tilecast-player.apk',minimum_sdk=30,state_schema_version=NULL WHERE id=$1`, release); err != nil {
		t.Fatal(err)
	}
	low := f.screen(t, "Older TV", "android-tv", "", "", 1000)
	unknown := f.screen(t, "Unknown SDK", "android-tv", "", "", 1000)
	current := f.screen(t, "Updated TV", "android-tv", "", "", 2000)
	if _, err := f.pool.Exec(f.ctx, `UPDATE screen_player_status SET android_sdk=29 WHERE screen_id=ANY($1)`, []uuid.UUID{low, current}); err != nil {
		t.Fatal(err)
	}
	result, status := f.preview(t, updateSelection{ReleaseID: release, ScreenIDs: []uuid.UUID{low, unknown, current}}, "owner")
	if status != 200 || result.BlockedCount != 1 || result.EligibleCount != 1 || result.AlreadyCurrentCount != 1 {
		t.Fatalf("SDK preview: %d %#v", status, result)
	}
	deployment, count := f.deploy(t, release, low, unknown, current)
	if count != 3 || f.state(t, deployment, low) != "incompatible" || f.state(t, deployment, unknown) != "pending" || f.state(t, deployment, current) != "already_current" {
		t.Fatal("SDK/current preview and creation disagree")
	}
	var reason string
	if err := f.pool.QueryRow(f.ctx, `SELECT safe_error FROM screen_update_states WHERE deployment_id=$1 AND screen_id=$2`, deployment, low).Scan(&reason); err != nil || !strings.Contains(reason, "SDK 29") {
		t.Fatalf("SDK reason: %s %v", reason, err)
	}
}

func TestStaleUpdateAttemptsAndPausedRolloutsExpire(t *testing.T) {
	f := newEdgeFixture(t)
	release := f.edgeRelease(t, "x86_64")

	staleScreen := f.screen(t, "Stale Lobby", "linux", "edge", "x86_64", 1000)
	staleDeployment, _ := f.deploy(t, release, staleScreen)
	if _, err := f.pool.Exec(f.ctx, `UPDATE player_commands SET state='expired',created_at=now()-interval '8 days',expires_at=now()-interval '1 hour',completed_at=now()-interval '1 hour' WHERE type='install_player_update' AND payload->>'deploymentId'=$1`, staleDeployment.String()); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(f.ctx, `UPDATE screen_update_states SET updated_at=now()-interval '8 days' WHERE deployment_id=$1 AND screen_id=$2`, staleDeployment, staleScreen); err != nil {
		t.Fatal(err)
	}

	f.server.reconcileUpdateDeployments(f.ctx)

	var staleStatus, staleReason string
	if err := f.pool.QueryRow(f.ctx, `SELECT d.status,st.safe_error FROM update_deployments d JOIN screen_update_states st ON st.deployment_id=d.id WHERE d.id=$1 AND st.screen_id=$2`, staleDeployment, staleScreen).Scan(&staleStatus, &staleReason); err != nil {
		t.Fatal(err)
	}
	if staleStatus != "completed" || f.state(t, staleDeployment, staleScreen) != "failed" || !strings.Contains(staleReason, "expired after seven days") {
		t.Fatalf("stale update did not settle: status=%q state=%q reason=%q", staleStatus, f.state(t, staleDeployment, staleScreen), staleReason)
	}

	pausedScreen := f.screen(t, "Paused Library", "linux", "edge", "x86_64", 1000)
	pausedDeployment, _ := f.deploy(t, release, pausedScreen)
	if _, err := f.pool.Exec(f.ctx, `UPDATE update_deployments SET status='paused',rollout_phase='paused',paused_at=now()-interval '8 days' WHERE id=$1`, pausedDeployment); err != nil {
		t.Fatal(err)
	}

	f.server.reconcileUpdateDeployments(f.ctx)

	var pausedStatus, commandState string
	if err := f.pool.QueryRow(f.ctx, `SELECT status FROM update_deployments WHERE id=$1`, pausedDeployment).Scan(&pausedStatus); err != nil {
		t.Fatal(err)
	}
	if err := f.pool.QueryRow(f.ctx, `SELECT state FROM player_commands WHERE type='install_player_update' AND payload->>'deploymentId'=$1 ORDER BY created_at DESC LIMIT 1`, pausedDeployment.String()).Scan(&commandState); err != nil {
		t.Fatal(err)
	}
	if pausedStatus != "cancelled" || f.state(t, pausedDeployment, pausedScreen) != "cancelled" || commandState != "cancelled" {
		t.Fatalf("stale pause did not close: status=%q state=%q command=%q", pausedStatus, f.state(t, pausedDeployment, pausedScreen), commandState)
	}
}

func TestUpdateRetryKeepsItsNewAttemptWindow(t *testing.T) {
	f := newEdgeFixture(t)
	screen := f.screen(t, "Retry Lobby", "linux", "edge", "x86_64", 1000)
	deployment, _ := f.deploy(t, f.edgeRelease(t, "x86_64"), screen)
	if _, err := f.pool.Exec(f.ctx, `UPDATE update_deployments SET started_at=now()-interval '8 days' WHERE id=$1`, deployment); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(f.ctx, `UPDATE player_commands SET state='expired',created_at=now()-interval '8 days',expires_at=now()-interval '1 day' WHERE type='install_player_update' AND payload->>'deploymentId'=$1`, deployment.String()); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(f.ctx, `UPDATE screen_update_states SET state='failed',updated_at=now()-interval '8 days' WHERE deployment_id=$1`, deployment); err != nil {
		t.Fatal(err)
	}
	// A Studio read settles the old attempt before the operator retries it.
	f.server.reconcileUpdateDeployments(f.ctx)
	var previousStatus string
	if err := f.pool.QueryRow(f.ctx, `SELECT status FROM update_deployments WHERE id=$1`, deployment).Scan(&previousStatus); err != nil || previousStatus != "completed" {
		t.Fatalf("old deployment status=%q: %v", previousStatus, err)
	}
	request := requestWithTestPrincipal(httptest.NewRequest(http.MethodPost, "/retry", nil), auth.Session{User: auth.User{ID: f.user, Role: "owner"}})
	request = withURLParam(withURLParam(request, "id", deployment.String()), "screenId", screen.String())
	response := httptest.NewRecorder()
	f.server.retryUpdateScreen(response, request)
	if response.Code != http.StatusAccepted {
		t.Fatalf("retry status=%d body=%s", response.Code, response.Body)
	}
	f.server.reconcileUpdateDeployments(f.ctx)
	var status string
	if err := f.pool.QueryRow(f.ctx, `SELECT status FROM update_deployments WHERE id=$1`, deployment).Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != "active" || f.state(t, deployment, screen) != "pending" {
		t.Fatalf("old attempt expired a retry: deployment=%q target=%q", status, f.state(t, deployment, screen))
	}
}

func TestExpiredCanaryPausesHeldTargets(t *testing.T) {
	f := newEdgeFixture(t)
	release := f.edgeRelease(t, "x86_64")
	canary := f.screen(t, "Canary", "linux", "edge", "x86_64", 1000)
	held := f.screen(t, "Held", "linux", "edge", "x86_64", 1000)
	deployment, _ := f.deploy(t, release, canary, held)
	if _, err := f.pool.Exec(f.ctx, `UPDATE update_deployments SET rollout_mode='canary',rollout_phase='canary',canary_size=1 WHERE id=$1`, deployment); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(f.ctx, `UPDATE screen_update_states SET is_canary=(screen_id=$2),state=CASE WHEN screen_id=$2 THEN 'pending' ELSE 'held' END WHERE deployment_id=$1`, deployment, canary); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(f.ctx, `DELETE FROM player_commands WHERE screen_id=$2 AND payload->>'deploymentId'=$1`, deployment.String(), held); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(f.ctx, `UPDATE player_commands SET state='expired',created_at=now()-interval '8 days',expires_at=now()-interval '1 day' WHERE screen_id=$2 AND payload->>'deploymentId'=$1`, deployment.String(), canary); err != nil {
		t.Fatal(err)
	}
	f.server.reconcileUpdateDeployments(f.ctx)
	var status string
	if err := f.pool.QueryRow(f.ctx, `SELECT status FROM update_deployments WHERE id=$1`, deployment).Scan(&status); err != nil || status != "paused" || f.state(t, deployment, canary) != "failed" || f.state(t, deployment, held) != "held" {
		t.Fatalf("expired canary: status=%q canary=%q held=%q err=%v", status, f.state(t, deployment, canary), f.state(t, deployment, held), err)
	}
}

func TestExpiredPausedCanaryRejectsLateReportsAndCanRetry(t *testing.T) {
	f := newEdgeFixture(t)
	release := f.edgeRelease(t, "x86_64")
	canary := f.screen(t, "Paused canary", "linux", "edge", "x86_64", 1000)
	held := f.screen(t, "Held cohort", "linux", "edge", "x86_64", 1000)
	deployment, _ := f.deploy(t, release, canary, held)
	if _, err := f.pool.Exec(f.ctx, `UPDATE update_deployments SET status='paused',rollout_mode='canary',rollout_phase='paused',canary_size=1,paused_at=now()-interval '1 day' WHERE id=$1`, deployment); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(f.ctx, `UPDATE screen_update_states SET is_canary=(screen_id=$2),state=CASE WHEN screen_id=$2 THEN 'installing' ELSE 'held' END WHERE deployment_id=$1`, deployment, canary); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(f.ctx, `UPDATE player_commands SET created_at=now()-interval '8 days',expires_at=now()-interval '1 day' WHERE screen_id=$2 AND payload->>'deploymentId'=$1`, deployment.String(), canary); err != nil {
		t.Fatal(err)
	}
	f.server.reconcileUpdateDeployments(f.ctx)
	if f.state(t, deployment, canary) != "failed" || f.state(t, deployment, held) != "held" {
		t.Fatal("expired paused canary was not failed or held cohort changed")
	}
	if code := f.report(t, deployment, canary, `{"state":"installing"}`); code != http.StatusConflict {
		t.Fatalf("late report status=%d", code)
	}
	request := requestWithTestPrincipal(httptest.NewRequest(http.MethodPost, "/retry", nil), auth.Session{User: auth.User{ID: f.user, Role: "owner"}})
	request = withURLParam(withURLParam(request, "id", deployment.String()), "screenId", canary.String())
	response := httptest.NewRecorder()
	f.server.retryUpdateScreen(response, request)
	if response.Code != http.StatusAccepted || f.state(t, deployment, canary) != "pending" {
		t.Fatalf("retry status=%d body=%s", response.Code, response.Body)
	}
}

func TestPreUpgradeMaintenanceAttemptsKeepTheirWindow(t *testing.T) {
	f := newEdgeFixture(t)
	release := f.edgeRelease(t, "x86_64")
	staged := f.screen(t, "Staged", "linux", "edge", "x86_64", 1000)
	queued := f.screen(t, "Queued", "linux", "edge", "x86_64", 1000)
	missing := f.screen(t, "Missing history", "linux", "edge", "x86_64", 1000)
	deployment, _ := f.deploy(t, release, staged, queued, missing)
	if _, err := f.pool.Exec(f.ctx, `UPDATE update_deployments SET mode='maintenance_window',maintenance_window_start=now()+interval '2 days' WHERE id=$1`, deployment); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(f.ctx, `UPDATE screen_update_states SET state=CASE WHEN screen_id=$2 THEN 'ready' ELSE 'pending' END,updated_at=now()-interval '8 days' WHERE deployment_id=$1`, deployment, staged); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(f.ctx, `UPDATE player_commands SET state='expired',created_at=now()-interval '8 days',expires_at=now()-interval '1 day',completed_at=now()-interval '1 day' WHERE payload->>'deploymentId'=$1`, deployment.String()); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(f.ctx, `DELETE FROM player_commands WHERE payload->>'deploymentId'=$1 AND screen_id=$2`, deployment.String(), missing); err != nil {
		t.Fatal(err)
	}
	f.server.reconcileUpdateDeployments(f.ctx)
	if f.state(t, deployment, staged) != "ready" || f.state(t, deployment, queued) != "pending" || f.state(t, deployment, missing) != "pending" {
		t.Fatal("pre-upgrade maintenance attempt expired before its window")
	}
	var commandState string
	var deadlineRestored bool
	if err := f.pool.QueryRow(f.ctx, `SELECT state,expires_at>now()+interval '8 days' FROM player_commands WHERE screen_id=$2 AND payload->>'deploymentId'=$1`, deployment.String(), queued).Scan(&commandState, &deadlineRestored); err != nil || commandState != "pending" || !deadlineRestored {
		t.Fatalf("queued command not restored: %s %v %v", commandState, deadlineRestored, err)
	}
}

func TestExpiredAttemptCannotInstallWhileAnotherTargetIsLive(t *testing.T) {
	f := newEdgeFixture(t)
	release := f.edgeRelease(t, "x86_64")
	old := f.screen(t, "Old attempt", "linux", "edge", "x86_64", 1000)
	fresh := f.screen(t, "Fresh attempt", "linux", "edge", "x86_64", 1000)
	deployment, _ := f.deploy(t, release, old, fresh)
	if _, err := f.pool.Exec(f.ctx, `UPDATE player_commands SET created_at=now()-interval '8 days',expires_at=now()-interval '1 day' WHERE screen_id=$2 AND payload->>'deploymentId'=$1`, deployment.String(), old); err != nil {
		t.Fatal(err)
	}
	if code := f.report(t, deployment, old, `{"state":"installing"}`); code != http.StatusConflict {
		t.Fatalf("expired attempt accepted before reconciliation: %d", code)
	}
	f.server.reconcileUpdateDeployments(f.ctx)
	if code := f.report(t, deployment, old, `{"state":"installing"}`); code != http.StatusConflict {
		t.Fatalf("expired attempt accepted in live rollout: %d", code)
	}
	if code := f.report(t, deployment, fresh, `{"state":"installing"}`); code != http.StatusOK {
		t.Fatalf("fresh attempt rejected: %d", code)
	}
	if f.state(t, deployment, old) != "failed" || f.state(t, deployment, fresh) != "installing" {
		t.Fatal("attempt state changed incorrectly")
	}
}

func TestMaintenanceWindowCommandExpiresAfterScheduledAttemptWindow(t *testing.T) {
	f := newEdgeFixture(t)
	release := f.edgeRelease(t, "x86_64")
	screen := f.screen(t, "Future Window", "linux", "edge", "x86_64", 1000)
	window := time.Now().UTC().Add(14 * 24 * time.Hour)

	body, _ := json.Marshal(deploymentInput{
		ReleaseID:              release,
		Name:                   "Future rollout",
		Mode:                   "maintenance_window",
		MaintenanceWindowStart: &window,
		ScreenIDs:              []uuid.UUID{screen},
	})
	request := requestWithTestPrincipal(
		httptest.NewRequest(http.MethodPost, "/api/v1/update-deployments", bytes.NewReader(body)),
		auth.Session{User: auth.User{ID: f.user, Role: "owner"}},
	)
	response := httptest.NewRecorder()
	f.server.createUpdateDeployment(response, request)
	if response.Code != http.StatusCreated {
		t.Fatalf("create status=%d body=%s", response.Code, response.Body.String())
	}

	var expiresAt time.Time
	if err := f.pool.QueryRow(f.ctx, `SELECT expires_at FROM player_commands WHERE screen_id=$1 AND type='install_player_update' ORDER BY created_at DESC LIMIT 1`, screen).Scan(&expiresAt); err != nil {
		t.Fatal(err)
	}
	want := window.Add(7 * 24 * time.Hour)
	if expiresAt.Before(want.Add(-time.Minute)) || expiresAt.After(want.Add(time.Minute)) {
		t.Fatalf("maintenance command expires at %v, want about %v", expiresAt, want)
	}
}

func TestPausedUpdateCanBeCancelledAndProtectsCache(t *testing.T) {
	f := newEdgeFixture(t)
	release := f.edgeRelease(t, "x86_64")
	screen := f.screen(t, "Lobby", "linux", "edge", "x86_64", 1000)
	deployment, _ := f.deploy(t, release, screen)
	if _, err := f.pool.Exec(f.ctx, `UPDATE update_deployments SET status='paused',rollout_phase='paused' WHERE id=$1`, deployment); err != nil {
		t.Fatal(err)
	}
	request := requestWithTestPrincipal(httptest.NewRequest(http.MethodDelete, "/api/v1/player-releases/"+release.String(), nil), auth.Session{User: auth.User{ID: f.user, Role: "owner"}})
	router := chi.NewRouter()
	router.Delete("/api/v1/player-releases/{id}", f.server.deletePlayerRelease)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	if response.Code != http.StatusConflict {
		t.Fatalf("paused cache protection: %d %s", response.Code, response.Body)
	}
	request = requestWithTestPrincipal(httptest.NewRequest(http.MethodPost, "/api/v1/update-deployments/"+deployment.String()+"/cancel", nil), auth.Session{User: auth.User{ID: f.user, Role: "owner"}})
	router.Post("/api/v1/update-deployments/{id}/cancel", f.server.cancelUpdateDeployment)
	response = httptest.NewRecorder()
	router.ServeHTTP(response, request)
	if response.Code != http.StatusOK || f.state(t, deployment, screen) != "cancelled" {
		t.Fatalf("paused cancellation: %d %s", response.Code, response.Body)
	}
	var commands int
	if err := f.pool.QueryRow(f.ctx, `SELECT count(*) FROM player_commands WHERE payload->>'deploymentId'=$1 AND state='cancelled'`, deployment.String()).Scan(&commands); err != nil || commands != 1 {
		t.Fatalf("commands not cancelled: %d %v", commands, err)
	}
}

func TestUpdatePreviewMatchesCreationWithoutWrites(t *testing.T) {
	f := newEdgeFixture(t)
	release := f.edgeRelease(t, "x86_64")
	eligible := f.screen(t, "Lobby", "linux", "edge", "x86_64", 1000)
	offline := f.screen(t, "Offline", "linux", "edge", "x86_64", 1000)
	mismatch := f.screen(t, "ARM", "linux", "edge", "aarch64", 1000)
	unknown := f.screen(t, "Unknown", "linux", "edge", "", 1000)
	current := f.screen(t, "Current", "linux", "edge", "x86_64", 2000)
	other := f.screen(t, "Electron", "linux", "", "", 1000)
	if _, err := f.pool.Exec(f.ctx, `UPDATE screens SET last_heartbeat_at=now()-interval '16 minutes' WHERE id=$1`, offline); err != nil {
		t.Fatal(err)
	}
	group := uuid.New()
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO screen_groups(id,organization_id,name) VALUES($1,$2,'Building')`, group, f.org); err != nil {
		t.Fatal(err)
	}
	for _, id := range []uuid.UUID{eligible, offline, mismatch, unknown, current, other} {
		if _, err := f.pool.Exec(f.ctx, `INSERT INTO screen_group_memberships(screen_group_id,screen_id) VALUES($1,$2)`, group, id); err != nil {
			t.Fatal(err)
		}
	}
	input := updateSelection{ReleaseID: release, ScreenIDs: []uuid.UUID{eligible, eligible}, GroupIDs: []uuid.UUID{group, group}}
	preview, status := f.preview(t, input, "owner")
	if status != 200 || preview.TargetCount != 6 || preview.EligibleCount != 2 || preview.OfflineCount != 1 || preview.AlreadyCurrentCount != 1 || preview.BlockedCount != 3 {
		t.Fatalf("preview status=%d %#v", status, preview)
	}
	for _, table := range []string{"update_deployments", "update_deployment_targets", "screen_update_states", "player_commands", "audit_logs"} {
		var count int
		if err := f.pool.QueryRow(f.ctx, "SELECT count(*) FROM "+table).Scan(&count); err != nil || count != 0 {
			t.Fatalf("preview wrote %s count=%d err=%v", table, count, err)
		}
	}
	body, _ := json.Marshal(deploymentInput{ReleaseID: release, Name: "Rollout", Mode: "install_now", ScreenIDs: input.ScreenIDs, GroupIDs: input.GroupIDs})
	request := requestWithTestPrincipal(httptest.NewRequest(http.MethodPost, "/api/v1/update-deployments", bytes.NewReader(body)), auth.Session{User: auth.User{ID: f.user, Role: "owner"}})
	response := httptest.NewRecorder()
	f.server.createUpdateDeployment(response, request)
	if response.Code != 201 {
		t.Fatalf("create: %d %s", response.Code, response.Body)
	}
	var created struct {
		Data struct {
			ID          uuid.UUID
			TargetCount int
		}
	}
	_ = json.Unmarshal(response.Body.Bytes(), &created)
	if created.Data.TargetCount != 5 {
		t.Fatalf("creation must exclude other family, count=%d", created.Data.TargetCount)
	}
	listRequest := requestWithTestPrincipal(httptest.NewRequest(http.MethodGet, "/api/v1/update-deployments", nil), auth.Session{User: auth.User{ID: f.user, Role: "owner"}})
	listResponse := httptest.NewRecorder()
	f.server.listUpdateDeployments(listResponse, listRequest)
	var listed struct {
		Data struct {
			Items []struct{ IncompatibleCount int }
		}
	}
	if err := json.Unmarshal(listResponse.Body.Bytes(), &listed); err != nil || listResponse.Code != 200 || len(listed.Data.Items) != 1 || listed.Data.Items[0].IncompatibleCount != 2 {
		t.Fatalf("incompatible summary: %d %s", listResponse.Code, listResponse.Body)
	}
	for _, target := range preview.Screens {
		if target.Family != "edge" {
			if got := f.state(t, created.Data.ID, target.ID); got != "not_targeted" {
				t.Fatalf("other family targeted: %s", got)
			}
			continue
		}
		expected := map[string]string{"eligible": "pending", "offline": "offline", "incompatible": "incompatible", "already_current": "already_current"}[target.Outcome]
		if got := f.state(t, created.Data.ID, target.ID); got != expected {
			t.Fatalf("preview/create disagree for %s: %s want %s", target.Name, got, expected)
		}
		var reason *string
		_ = f.pool.QueryRow(f.ctx, `SELECT safe_error FROM screen_update_states WHERE deployment_id=$1 AND screen_id=$2`, created.Data.ID, target.ID).Scan(&reason)
		if target.Reason != nil && (reason == nil || *reason != *target.Reason) {
			t.Fatalf("lost precise reason for %s", target.Name)
		}
	}
	var commands int
	_ = f.pool.QueryRow(f.ctx, `SELECT count(*) FROM player_commands WHERE type='install_player_update'`).Scan(&commands)
	if commands != 2 {
		t.Fatalf("online and offline eligible screens get commands, got %d", commands)
	}
}

func TestUpdatePreviewIsAdvisoryAndScopeBound(t *testing.T) {
	f := newEdgeFixture(t)
	release := f.edgeRelease(t, "x86_64")
	screen := f.screen(t, "Lobby", "linux", "edge", "x86_64", 1000)
	input := updateSelection{ReleaseID: release, ScreenIDs: []uuid.UUID{screen}}
	result, status := f.preview(t, input, "owner")
	if status != 200 || result.BlockedCount != 0 {
		t.Fatal("initial preview must be eligible")
	}
	if _, err := f.pool.Exec(f.ctx, `UPDATE screen_player_status SET player_architecture='aarch64' WHERE screen_id=$1`, screen); err != nil {
		t.Fatal(err)
	}
	deployment, _ := f.deploy(t, release, screen)
	if got := f.state(t, deployment, screen); got != "incompatible" {
		t.Fatalf("creation reused stale preview: %s", got)
	}
	var reason string
	_ = f.pool.QueryRow(f.ctx, `SELECT safe_error FROM screen_update_states WHERE deployment_id=$1 AND screen_id=$2`, deployment, screen).Scan(&reason)
	if !strings.Contains(reason, "aarch64") {
		t.Fatalf("wrong reason: %s", reason)
	}
	other := f.screen(t, "Out of scope", "linux", "edge", "x86_64", 1000)
	location := uuid.New()
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO locations(id,organization_id,name)VALUES($1,$2,'Scoped location')`, location, f.org); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(f.ctx, `UPDATE screens SET location_id=$1 WHERE id=$2`, location, screen); err != nil {
		t.Fatal(err)
	}
	setScreenPolicy(t, f.pool, f.user, f.user, authz.PolicyInput{Mode: authz.ModeRestricted, Grants: []authz.Grant{{Type: "location", ID: location}}})
	if _, status := f.preview(t, updateSelection{ReleaseID: release, ScreenIDs: []uuid.UUID{other}}, "administrator"); status != 403 {
		t.Fatalf("scope leaked: %d", status)
	}
	if _, err := f.pool.Exec(f.ctx, `UPDATE player_releases SET cache_status='missing' WHERE id=$1`, release); err != nil {
		t.Fatal(err)
	}
	if id, _ := f.deploy(t, release, screen); id != uuid.Nil {
		t.Fatal("creation must re-check verification/cache")
	}
}

func TestSignedManifestPreviewCannotCreateDeployment(t *testing.T) {
	f := newEdgeFixture(t)
	release := f.edgeRelease(t, "x86_64")
	screen := f.screen(t, "Lobby", "linux", "edge", "x86_64", 1000)
	if _, err := f.pool.Exec(f.ctx, `UPDATE player_releases SET source='github',github_release_id=1,github_tag='v0.2.0',apk_download_url='https://github.com/gbyo/tilecast/releases/download/v0.2.0/tilecast-edge.tar.zst',cache_status='missing',verification_status='verified_manifest' WHERE id=$1`, release); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO device_credentials(id,screen_id,public_id,secret_hash) VALUES($1,$2,$3,$4)`, uuid.New(), screen, uuid.NewString(), make([]byte, 32)); err != nil {
		t.Fatal(err)
	}
	selection := updateSelection{ReleaseID: release, ScreenIDs: []uuid.UUID{screen}}
	if _, status := f.preview(t, selection, "owner"); status != 422 {
		t.Fatalf("uncached ordinary preview status = %d", status)
	}
	selection.AllowUncached = true
	if p, status := f.preview(t, selection, "owner"); status != 200 || p.EligibleCount != 1 {
		t.Fatalf("signed manifest preview status=%d preview=%#v", status, p)
	}
	request := requestWithTestPrincipal(httptest.NewRequest(http.MethodGet, "/api/v1/update-deployments/recommendations", nil), auth.Session{User: auth.User{ID: f.user, Role: "owner"}})
	response := httptest.NewRecorder()
	f.server.listUpdateRecommendations(response, request)
	var result struct {
		Data struct{ Items []updateRecommendation }
	}
	if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &result) != nil || len(result.Data.Items) != 1 || result.Data.Items[0].ReleaseID == nil || *result.Data.Items[0].ReleaseID != release {
		t.Fatalf("recommendations status=%d body=%s", response.Code, response.Body)
	}
	if id, _ := f.deploy(t, release, screen); id != uuid.Nil {
		t.Fatal("uncached manifest must never create an update deployment")
	}
}

func TestUpdateRecommendationsAndroidStagedRollouts(t *testing.T) {
	f := newEdgeFixture(t)
	release := f.edgeRelease(t, "x86_64")
	if _, err := f.pool.Exec(f.ctx, `UPDATE player_releases SET platform='android',player_family='android',architecture='',application_id='org.tilecast.player',apk_name='tilecast-player.apk',minimum_sdk=30,state_schema_version=NULL WHERE id=$1`, release); err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		mode, state, status string
	}{
		{"download_only", "ready", "available"},
		{"download_only", "downloading", "updating"},
		{"maintenance_window", "ready", "updating"},
		{"install_now", "ready", "updating"},
	}
	for _, tc := range tests {
		t.Run(tc.mode+"/"+tc.state, func(t *testing.T) {
			screen := f.screen(t, tc.mode+" "+tc.state, "android-tv", "", "", 1000)
			if _, err := f.pool.Exec(f.ctx, `UPDATE screen_player_status SET android_sdk=30 WHERE screen_id=$1`, screen); err != nil {
				t.Fatal(err)
			}
			if _, err := f.pool.Exec(f.ctx, `INSERT INTO device_credentials(id,screen_id,public_id,secret_hash) VALUES($1,$2,$3,$4)`, uuid.New(), screen, uuid.NewString(), make([]byte, 32)); err != nil {
				t.Fatal(err)
			}
			input := deploymentInput{ReleaseID: release, Name: "Rollout", Mode: tc.mode, ScreenIDs: []uuid.UUID{screen}}
			if tc.mode == "maintenance_window" {
				start := time.Now().Add(time.Hour)
				input.MaintenanceWindowStart = &start
			}
			body, _ := json.Marshal(input)
			createRequest := requestWithTestPrincipal(httptest.NewRequest(http.MethodPost, "/api/v1/update-deployments", bytes.NewReader(body)), auth.Session{User: auth.User{ID: f.user, Role: "owner"}})
			createResponse := httptest.NewRecorder()
			f.server.createUpdateDeployment(createResponse, createRequest)
			var created struct{ Data struct{ ID uuid.UUID } }
			if createResponse.Code != 201 || json.Unmarshal(createResponse.Body.Bytes(), &created) != nil || created.Data.ID == uuid.Nil {
				t.Fatalf("create status=%d body=%s", createResponse.Code, createResponse.Body)
			}
			deployment := created.Data.ID
			if _, err := f.pool.Exec(f.ctx, `UPDATE screen_update_states SET state=$1 WHERE deployment_id=$2 AND screen_id=$3`, tc.state, deployment, screen); err != nil {
				t.Fatal(err)
			}
			request := requestWithTestPrincipal(httptest.NewRequest(http.MethodGet, "/api/v1/update-deployments/recommendations", nil), auth.Session{User: auth.User{ID: f.user, Role: "owner"}})
			response := httptest.NewRecorder()
			f.server.listUpdateRecommendations(response, request)
			var result struct {
				Data struct{ Items []updateRecommendation }
			}
			if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &result) != nil {
				t.Fatalf("recommendations status=%d body=%s", response.Code, response.Body)
			}
			for _, item := range result.Data.Items {
				if item.ScreenID != screen {
					continue
				}
				if item.Status != tc.status {
					t.Fatalf("recommendation=%#v, want %s", item, tc.status)
				}
				if tc.status == "available" {
					if item.ReleaseID == nil || *item.ReleaseID != release || item.DeploymentID != nil {
						t.Fatalf("staged download should offer installation: %#v", item)
					}
				} else if item.DeploymentID == nil || *item.DeploymentID != deployment || item.ReleaseID != nil {
					t.Fatalf("active rollout should retain its link: %#v", item)
				}
				return
			}
			t.Fatalf("missing screen recommendation: %s", response.Body)
		})
	}
}

func TestUpdateRecommendationsAndPreviewRequireSigningBridge(t *testing.T) {
	f := newEdgeFixture(t)
	cfg := updates.Config{Root: t.TempDir(), MaxAPKBytes: 10 << 20}
	service, err := updates.NewService(f.pool, nil, cfg)
	if err != nil {
		t.Fatal(err)
	}
	// Use the official cutoff if one has been provisioned. Before the
	// ceremony, create a disposable policy without touching production keys.
	bridgeCode := service.RequiredNativeBridge(updates.FamilyEdge, 2100000000)
	if bridgeCode == 0 {
		bridgeCode, _ = updates.VersionCode("0.28.0")
		key, err := mldsa.GenerateKey(mldsa.MLDSA65())
		if err != nil {
			t.Fatal(err)
		}
		cfg.MLDSAPolicy = fmt.Sprintf("ML-DSA-65:%d:%s", bridgeCode, base64.StdEncoding.EncodeToString(key.PublicKey().Bytes()))
		service, err = updates.NewService(f.pool, nil, cfg)
		if err != nil {
			t.Fatal(err)
		}
	}
	f.server.updates = service

	screen := f.screen(t, "Pre-bridge", "linux", "edge", "x86_64", bridgeCode-1)
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO device_credentials(id,screen_id,public_id,secret_hash) VALUES($1,$2,$3,$4)`, uuid.New(), screen, uuid.NewString(), make([]byte, 32)); err != nil {
		t.Fatal(err)
	}
	release := f.edgeRelease(t, "x86_64")
	if _, err := f.pool.Exec(f.ctx, `UPDATE player_releases SET version_code=$2 WHERE id=$1`, release, bridgeCode+1); err != nil {
		t.Fatal(err)
	}
	recommendation := func() updateRecommendation {
		t.Helper()
		request := requestWithTestPrincipal(httptest.NewRequest(http.MethodGet, "/api/v1/update-deployments/recommendations", nil), auth.Session{User: auth.User{ID: f.user, Role: "owner"}})
		response := httptest.NewRecorder()
		f.server.listUpdateRecommendations(response, request)
		var result struct {
			Data struct{ Items []updateRecommendation }
		}
		if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &result) != nil {
			t.Fatalf("recommendations status=%d body=%s", response.Code, response.Body)
		}
		for _, item := range result.Data.Items {
			if item.ScreenID == screen {
				return item
			}
		}
		t.Fatal("missing recommendation for screen")
		return updateRecommendation{}
	}
	preview, status := f.preview(t, updateSelection{ReleaseID: release, ScreenIDs: []uuid.UUID{screen}}, "owner")
	if status != 200 || preview.BlockedCount != 1 {
		t.Fatalf("new release preview without bridge: %d %+v", status, preview)
	}
	if got := recommendation(); got.Status != "unavailable" || got.ReleaseID != nil {
		t.Fatalf("offered newer release without bridge: %+v", got)
	}

	bridge := f.edgeRelease(t, "x86_64")
	if _, err := f.pool.Exec(f.ctx, `UPDATE player_releases SET version_code=$2 WHERE id=$1`, bridge, bridgeCode); err != nil {
		t.Fatal(err)
	}
	if got := recommendation(); got.Status != "available" || got.ReleaseID == nil || *got.ReleaseID != bridge {
		t.Fatalf("did not recommend the verified bridge: %+v", got)
	}
	preview, status = f.preview(t, updateSelection{ReleaseID: bridge, ScreenIDs: []uuid.UUID{screen}}, "owner")
	if status != 200 || preview.EligibleCount != 1 {
		t.Fatalf("recommended bridge was not eligible: %d %+v", status, preview)
	}
	if _, count := f.deploy(t, bridge, screen); count != 1 {
		t.Fatalf("bridge deployment did not target the screen: %d", count)
	}
	// Simulate the confirmed bridge with no active deployment.
	if _, err := f.pool.Exec(f.ctx, `UPDATE screen_player_status SET player_version_code=$1 WHERE screen_id=$2`, bridgeCode, screen); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(f.ctx, `UPDATE update_deployments SET status='completed' WHERE release_id=$1`, bridge); err != nil {
		t.Fatal(err)
	}
	if got := recommendation(); got.Status != "available" || got.ReleaseID == nil || *got.ReleaseID != release {
		t.Fatalf("did not recommend the PQ release after the bridge: %+v", got)
	}
	preview, status = f.preview(t, updateSelection{ReleaseID: release, ScreenIDs: []uuid.UUID{screen}}, "owner")
	if status != 200 || preview.EligibleCount != 1 {
		t.Fatalf("recommended PQ release was not eligible: %d %+v", status, preview)
	}
}
