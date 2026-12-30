package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sort"
	"testing"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
)

type canaryDeployment struct {
	ID           uuid.UUID `json:"id"`
	RolloutMode  string    `json:"rolloutMode"`
	RolloutPhase string    `json:"rolloutPhase"`
	CanarySize   int       `json:"canarySize"`
}

// edgeScreensByID adds count Edge x86_64 screens at version 1000 and returns
// them in the order deployments resolve targets: by screen id.
func (f *edgeFixture) edgeScreensByID(t *testing.T, count int) []uuid.UUID {
	t.Helper()
	screens := make([]uuid.UUID, 0, count)
	for range count {
		screens = append(screens, f.screen(t, "Edge", "linux", "edge", "x86_64", 1000))
	}
	sort.Slice(screens, func(i, j int) bool { return bytes.Compare(screens[i][:], screens[j][:]) < 0 })
	return screens
}

func (f *edgeFixture) makeIncompatible(t *testing.T, screen uuid.UUID) {
	t.Helper()
	if _, err := f.pool.Exec(f.ctx, `UPDATE screen_player_status SET player_architecture='aarch64' WHERE screen_id=$1`, screen); err != nil {
		t.Fatal(err)
	}
}

func (f *edgeFixture) makeCurrent(t *testing.T, screen uuid.UUID) {
	t.Helper()
	if _, err := f.pool.Exec(f.ctx, `UPDATE screen_player_status SET player_version_code=2000 WHERE screen_id=$1`, screen); err != nil {
		t.Fatal(err)
	}
}

func (f *edgeFixture) deployCanary(t *testing.T, release uuid.UUID, size int, screens ...uuid.UUID) canaryDeployment {
	t.Helper()
	return f.deployCanaryMode(t, release, "install_now", size, screens...)
}

func (f *edgeFixture) deployCanaryMode(t *testing.T, release uuid.UUID, mode string, size int, screens ...uuid.UUID) canaryDeployment {
	t.Helper()
	body, _ := json.Marshal(deploymentInput{ReleaseID: release, Name: "Canary", Mode: mode, ScreenIDs: screens, CanarySize: size})
	request := httptest.NewRequest(http.MethodPost, "/api/v1/update-deployments", bytes.NewReader(body))
	request = requestWithTestPrincipal(request, auth.Session{User: auth.User{ID: f.user, Role: "owner"}})
	response := httptest.NewRecorder()
	f.server.createUpdateDeployment(response, request)
	if response.Code != http.StatusCreated {
		t.Fatalf("create status=%d body=%s", response.Code, response.Body.String())
	}
	var created struct {
		Data canaryDeployment `json:"data"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	return created.Data
}

func (f *edgeFixture) isCanary(t *testing.T, deployment, screen uuid.UUID) bool {
	t.Helper()
	var canary bool
	if err := f.pool.QueryRow(f.ctx, `SELECT is_canary FROM screen_update_states WHERE deployment_id=$1 AND screen_id=$2`, deployment, screen).Scan(&canary); err != nil {
		t.Fatal(err)
	}
	return canary
}

func (f *edgeFixture) rollout(t *testing.T, deployment uuid.UUID) (mode, phase string, size int) {
	t.Helper()
	if err := f.pool.QueryRow(f.ctx, `SELECT rollout_mode,rollout_phase,canary_size FROM update_deployments WHERE id=$1`, deployment).Scan(&mode, &phase, &size); err != nil {
		t.Fatal(err)
	}
	return mode, phase, size
}

func TestCanarySkipsIncompatibleTargets(t *testing.T) {
	f := newEdgeFixture(t)
	screens := f.edgeScreensByID(t, 3)
	f.makeIncompatible(t, screens[0])
	created := f.deployCanary(t, f.edgeRelease(t, "x86_64"), 1, screens...)
	if created.RolloutMode != "canary" || created.RolloutPhase != "canary" || created.CanarySize != 1 {
		t.Fatalf("created rollout = %+v", created)
	}
	if f.state(t, created.ID, screens[0]) != "incompatible" || f.isCanary(t, created.ID, screens[0]) {
		t.Fatalf("incompatible first target: state=%s canary=%v", f.state(t, created.ID, screens[0]), f.isCanary(t, created.ID, screens[0]))
	}
	if f.state(t, created.ID, screens[1]) != "pending" || !f.isCanary(t, created.ID, screens[1]) {
		t.Fatalf("first installable target is not the canary: state=%s", f.state(t, created.ID, screens[1]))
	}
	if f.state(t, created.ID, screens[2]) != "held" || f.isCanary(t, created.ID, screens[2]) {
		t.Fatalf("remaining target not held: state=%s", f.state(t, created.ID, screens[2]))
	}

	// The installable canary succeeds, so the held screen is released.
	for _, body := range []string{`{"state":"reconnecting"}`, `{"state":"succeeded"}`} {
		if code := f.report(t, created.ID, screens[1], body); code != http.StatusOK {
			t.Fatalf("report %s status=%d", body, code)
		}
	}
	if _, phase, _ := f.rollout(t, created.ID); phase != "full" {
		t.Fatalf("succeeded canary did not promote the rollout: %s", phase)
	}
	if state := f.state(t, created.ID, screens[2]); state != "pending" {
		t.Fatalf("held target not released: %s", state)
	}
}

func TestCanarySkipsAlreadyCurrentTargets(t *testing.T) {
	f := newEdgeFixture(t)
	screens := f.edgeScreensByID(t, 3)
	f.makeCurrent(t, screens[0])
	created := f.deployCanary(t, f.edgeRelease(t, "x86_64"), 1, screens...)
	if f.state(t, created.ID, screens[0]) != "already_current" || f.isCanary(t, created.ID, screens[0]) {
		t.Fatalf("already-current first target: state=%s canary=%v", f.state(t, created.ID, screens[0]), f.isCanary(t, created.ID, screens[0]))
	}
	if !f.isCanary(t, created.ID, screens[1]) || f.state(t, created.ID, screens[2]) != "held" {
		t.Fatalf("canary not chosen among installable targets: canary=%v held=%s", f.isCanary(t, created.ID, screens[1]), f.state(t, created.ID, screens[2]))
	}

	// A heartbeat from the already-current screen must not promote a rollout
	// whose canary has not installed.
	f.server.advanceCanaryDeploymentsForScreen(f.ctx, screens[0])
	if _, phase, _ := f.rollout(t, created.ID); phase != "canary" {
		t.Fatalf("rollout promoted before its canary installed: %s", phase)
	}
	if state := f.state(t, created.ID, screens[2]); state != "held" {
		t.Fatalf("held target released before its canary installed: %s", state)
	}
}

func TestCanaryWithoutEnoughInstallableTargetsRollsOutFully(t *testing.T) {
	f := newEdgeFixture(t)
	release := f.edgeRelease(t, "x86_64")

	// No installable target at all.
	screens := f.edgeScreensByID(t, 2)
	f.makeIncompatible(t, screens[0])
	f.makeCurrent(t, screens[1])
	created := f.deployCanary(t, release, 1, screens...)
	if created.RolloutMode != "full" || created.RolloutPhase != "full" || created.CanarySize != 0 {
		t.Fatalf("created rollout = %+v", created)
	}
	if mode, phase, size := f.rollout(t, created.ID); mode != "full" || phase != "full" || size != 0 {
		t.Fatalf("stored rollout = %s/%s/%d", mode, phase, size)
	}
	for _, screen := range screens {
		if f.isCanary(t, created.ID, screen) {
			t.Fatalf("non-installable target %s marked as canary", screen)
		}
	}

	// The canary would cover every installable target.
	screens = f.edgeScreensByID(t, 2)
	f.makeIncompatible(t, screens[0])
	created = f.deployCanary(t, release, 1, screens...)
	if created.RolloutMode != "full" || created.CanarySize != 0 {
		t.Fatalf("created rollout = %+v", created)
	}
	if f.isCanary(t, created.ID, screens[1]) || f.state(t, created.ID, screens[1]) != "pending" {
		t.Fatalf("only installable target: canary=%v state=%s", f.isCanary(t, created.ID, screens[1]), f.state(t, created.ID, screens[1]))
	}
}

func TestDownloadOnlyCanaryReleasesHeldTargetsWhenReady(t *testing.T) {
	f := newEdgeFixture(t)
	release := f.edgeRelease(t, "x86_64")
	screens := f.edgeScreensByID(t, 3)
	f.makeCurrent(t, screens[0])
	created := f.deployCanaryMode(t, release, "download_only", 1, screens...)
	if !f.isCanary(t, created.ID, screens[1]) || f.state(t, created.ID, screens[2]) != "held" {
		t.Fatalf("canary not chosen among installable targets: canary=%v held=%s", f.isCanary(t, created.ID, screens[1]), f.state(t, created.ID, screens[2]))
	}
	// A download-only canary stops at ready; that releases the held screen.
	for _, body := range []string{`{"state":"downloading"}`, `{"state":"ready"}`} {
		if code := f.report(t, created.ID, screens[1], body); code != http.StatusOK {
			t.Fatalf("report %s status=%d", body, code)
		}
	}
	if _, phase, _ := f.rollout(t, created.ID); phase != "full" {
		t.Fatalf("ready download-only canary did not promote the rollout: %s", phase)
	}
	if state := f.state(t, created.ID, screens[2]); state != "pending" {
		t.Fatalf("held target not released: %s", state)
	}

	// A ready report does not count for a rollout that installs.
	screens = f.edgeScreensByID(t, 2)
	created = f.deployCanary(t, release, 1, screens...)
	if code := f.report(t, created.ID, screens[0], `{"state":"ready"}`); code != http.StatusOK {
		t.Fatalf("ready report status=%d", code)
	}
	if _, phase, _ := f.rollout(t, created.ID); phase != "canary" {
		t.Fatalf("install rollout promoted at ready: %s", phase)
	}
	f.server.advanceCanaryDeploymentsForScreen(f.ctx, screens[0])
	if state := f.state(t, created.ID, screens[1]); state != "held" {
		t.Fatalf("held target released at ready for an install rollout: %s", state)
	}
}

// age makes a deployment and the commands it sent eight days old.
func (f *edgeFixture) age(t *testing.T, deployment uuid.UUID) {
	t.Helper()
	if _, err := f.pool.Exec(f.ctx, `UPDATE update_deployments SET started_at=started_at-interval '8 days' WHERE id=$1`, deployment); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(f.ctx, `UPDATE player_commands SET created_at=created_at-interval '8 days',expires_at=expires_at-interval '8 days' WHERE payload->>'deploymentId'=$1`, deployment.String()); err != nil {
		t.Fatal(err)
	}
}

func (f *edgeFixture) retry(t *testing.T, deployment, screen uuid.UUID) {
	t.Helper()
	request := httptest.NewRequest(http.MethodPost, "/", nil)
	request = requestWithTestPrincipal(request, auth.Session{User: auth.User{ID: f.user, Role: "owner"}})
	response := httptest.NewRecorder()
	f.server.retryUpdateScreen(response, routeContext(request, map[string]string{"id": deployment.String(), "screenId": screen.String()}))
	if response.Code != http.StatusAccepted {
		t.Fatalf("retry status=%d body=%s", response.Code, response.Body.String())
	}
}

func (f *edgeFixture) installCommands(t *testing.T, deployment, screen uuid.UUID) int {
	t.Helper()
	var count int
	if err := f.pool.QueryRow(f.ctx, `SELECT count(*) FROM player_commands WHERE screen_id=$1 AND payload->>'deploymentId'=$2`, screen, deployment.String()).Scan(&count); err != nil {
		t.Fatal(err)
	}
	return count
}

// A Player fetches an update only from an active deployment, so the retry of
// the canary that paused a rollout has to make it active again.
func TestRetryingAFailedCanaryContinuesTheRollout(t *testing.T) {
	f := newEdgeFixture(t)
	screens := f.edgeScreensByID(t, 2)
	release := f.edgeRelease(t, "x86_64")
	created := f.deployCanary(t, release, 1, screens...)
	if code := f.report(t, created.ID, screens[0], `{"state":"failed","error":"confirmation_timeout"}`); code != http.StatusOK {
		t.Fatalf("report status=%d", code)
	}
	f.retry(t, created.ID, screens[0])

	var status, phase string
	var reason *string
	if err := f.pool.QueryRow(f.ctx, `SELECT status,rollout_phase,pause_reason FROM update_deployments WHERE id=$1`, created.ID).Scan(&status, &phase, &reason); err != nil {
		t.Fatal(err)
	}
	if status != "active" || phase != "canary" || reason != nil {
		t.Fatalf("retried rollout = %s/%s, pause reason %v", status, phase, reason)
	}
	if state := f.state(t, created.ID, screens[1]); state != "held" {
		t.Fatalf("a retry released the next screen before the canary installed: %s", state)
	}
	response := httptest.NewRecorder()
	f.server.playerUpdateMetadata(response, routeContext(f.asPlayer(screens[0], httptest.NewRequest(http.MethodGet, "/", nil)), map[string]string{"releaseId": release.String()}))
	if response.Code != http.StatusOK {
		t.Fatalf("the Player cannot fetch the retried update: %d %s", response.Code, response.Body.String())
	}
	if code := f.report(t, created.ID, screens[0], `{"state":"succeeded"}`); code != http.StatusOK {
		t.Fatalf("success status=%d", code)
	}
	if state := f.state(t, created.ID, screens[1]); state != "pending" || f.installCommands(t, created.ID, screens[1]) != 1 {
		t.Fatalf("the next screen was not released: %s", state)
	}
}

func TestRetryAfterSevenDaysIsNotExpiredAtOnce(t *testing.T) {
	f := newEdgeFixture(t)
	screen := f.screen(t, "Edge", "linux", "edge", "x86_64", 1000)
	deployment, _ := f.deploy(t, f.edgeRelease(t, "x86_64"), screen)
	f.age(t, deployment)
	f.server.reconcileUpdateDeployments(f.ctx)
	if state := f.state(t, deployment, screen); state != "failed" {
		t.Fatalf("old deployment did not expire: %s", state)
	}
	f.retry(t, deployment, screen)
	// Studio reads the deployment right after a retry.
	f.server.reconcileUpdateDeployments(f.ctx)
	if state := f.state(t, deployment, screen); state != "pending" {
		t.Fatalf("retried target = %s", state)
	}
}

// A held screen whose command could not be stored stays held, so the next
// report of its canary releases it.
func TestCanaryReleaseIsAllOrNothing(t *testing.T) {
	f := newEdgeFixture(t)
	screens := f.edgeScreensByID(t, 3)
	created := f.deployCanary(t, f.edgeRelease(t, "x86_64"), 1, screens...)
	if _, err := f.pool.Exec(f.ctx, `ALTER TABLE player_commands ADD CONSTRAINT test_refuse CHECK (screen_id<>'`+screens[2].String()+`')`); err != nil {
		t.Fatal(err)
	}
	drop := func() { _, _ = f.pool.Exec(f.ctx, `ALTER TABLE player_commands DROP CONSTRAINT IF EXISTS test_refuse`) }
	t.Cleanup(drop)
	if code := f.report(t, created.ID, screens[0], `{"state":"succeeded"}`); code != http.StatusOK {
		t.Fatalf("success status=%d", code)
	}
	for _, screen := range screens[1:] {
		if state := f.state(t, created.ID, screen); state != "held" {
			t.Fatalf("screen left held without every command stored: %s", state)
		}
	}
	drop()
	f.server.advanceCanaryDeploymentsForScreen(f.ctx, screens[0])
	for _, screen := range screens[1:] {
		if state := f.state(t, created.ID, screen); state != "pending" || f.installCommands(t, created.ID, screen) != 1 {
			t.Fatalf("screen not released: %s, %d commands", state, f.installCommands(t, created.ID, screen))
		}
	}
}
