package supervisor_test

import (
	"context"
	"errors"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/compose-spec/compose-go/v2/types"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/release"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor/supervisortest"
)

type updateHarness struct {
	*supervisortest.Fixture
	maint    *supervisortest.Maintenance
	releases *supervisortest.Releases
}

// newUpdateHarness returns a converged installation of 0.27.0 with a
// signed 0.28.0 on offer. A Server that starts migrates the fake database
// to its schema, as a real Server does.
func newUpdateHarness(t *testing.T) *updateHarness {
	t.Helper()
	fixture := supervisortest.New(t)
	harness := &updateHarness{Fixture: fixture, maint: supervisortest.NewMaintenance(), releases: &supervisortest.Releases{Offered: supervisortest.CandidateInventory()}}
	harness.wire()
	fixture.Engine.ApplyHook = func(project *types.Project) error {
		harness.maint.Migrate(project.Services[deployment.ServiceServer].Image)
		return nil
	}
	job, err := fixture.Supervisor.Reconcile(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	if job = fixture.WaitJob(t, job.ID); job.Status != state.JobSucceeded {
		t.Fatalf("initial reconcile = %+v", job)
	}
	return harness
}

func (h *updateHarness) wire() {
	h.Supervisor.SetMaintenance(h.maint)
	h.Supervisor.SetReleaseSource(h.releases)
}

func (h *updateHarness) install(t *testing.T) state.Job {
	t.Helper()
	job, err := h.Supervisor.StartUpdate(supervisor.Local("test"), "0.28.0")
	if err != nil {
		t.Fatal(err)
	}
	return h.WaitJob(t, job.ID)
}

func checkpoints(job state.Job) []string {
	var names []string
	for _, checkpoint := range job.Checkpoints {
		names = append(names, checkpoint.Name)
	}
	return names
}

func TestUpdateCommitsAVerifiedReleaseAfterAProtectedRecoveryPoint(t *testing.T) {
	h := newUpdateHarness(t)
	before, _ := h.Store.Desired()
	job := h.install(t)
	if job.Status != state.JobSucceeded {
		t.Fatalf("update = %+v", job)
	}
	for _, want := range []string{supervisor.CheckpointUpdateBackup, supervisor.CheckpointUpdateVerified, supervisor.CheckpointUpdateProtected, supervisor.CheckpointUpdateHealthy, supervisor.CheckpointUpdateCommitted} {
		if !job.Reached(want) {
			t.Errorf("missing checkpoint %s in %v", want, checkpoints(job))
		}
	}
	current, _ := h.Store.Desired()
	pointers, _ := h.Store.Pointers()
	if current.Desired.Images.Server != supervisortest.CandidateServerImage || current.Desired.ServerVersion != "0.28.0" {
		t.Fatalf("desired = %+v", current.Desired)
	}
	if current.Desired.Maintenance != "" || pointers.KnownGood != current.Number {
		t.Fatalf("the committed generation must be unfenced and known-good: %+v %+v", current.Desired, pointers)
	}
	if current.Desired.Release.ServerCommit != supervisortest.CandidateServerCommit {
		t.Fatalf("release record = %+v", current.Desired.Release)
	}
	// Every other setting survives.
	if current.Desired.PublicURL != before.Desired.PublicURL || !slices.Equal(current.Desired.Bindings, before.Desired.Bindings) {
		t.Fatal("the update changed the network settings")
	}
	candidate, err := h.Store.Generation(current.Number - 1)
	if err != nil || candidate.Desired.Maintenance != deployment.MaintenanceUpdate {
		t.Fatalf("the candidate generation must carry the maintenance fence: %+v %v", candidate.Desired, err)
	}
	calls := h.maint.CallList()
	oldImage := before.Desired.Images.Server
	if !slices.Contains(calls, "backup create "+oldImage) || !slices.Contains(calls, "backup verify "+oldImage) {
		t.Fatalf("the previous Server must create and verify the recovery point: %v", calls)
	}
	if h.maint.CurrentSchema() != 101 || h.maint.RestoreCount() != 0 {
		t.Fatalf("schema %d, restores %d", h.maint.CurrentSchema(), h.maint.RestoreCount())
	}
	if pending, _ := h.Supervisor.PendingUpdate(); pending != nil {
		t.Fatalf("transaction left behind: %+v", pending)
	}
	history, _ := h.Supervisor.UpdateHistory()
	if len(history) != 1 || history[0].Result != supervisor.ResultCommitted || history[0].RecoveryPoint == nil || !history[0].RecoveryPoint.Protected {
		t.Fatalf("history = %+v", history)
	}
	protected := filepath.Join(h.Fixture.StateDir, "..", "recovery", history[0].ID, history[0].RecoveryPoint.Archive)
	if matches, _ := filepath.Glob(filepath.Join(filepath.Dir(h.Fixture.StateDir), "recovery", history[0].ID, "*.tar")); len(matches) != 1 {
		t.Fatalf("no protected copy at %s", protected)
	}
	if engineCalls := h.Engine.CallList(); !slices.Contains(engineCalls, "stop server") {
		t.Fatalf("the Server must be stopped for the recovery point: %v", engineCalls)
	}
}

func TestUpdateBackupFailureKeepsThePreviousVersionRunning(t *testing.T) {
	h := newUpdateHarness(t)
	before, _ := h.Store.Desired()
	h.maint.SetFailure("backup create", "insufficient_space")
	job := h.install(t)
	if job.Status != state.JobFailed || job.Error == nil || job.Error.Code != "insufficient_storage" {
		t.Fatalf("update = %+v", job)
	}
	current, _ := h.Store.Desired()
	if current.Desired.Images.Server != before.Desired.Images.Server || current.Desired.Maintenance != "" {
		t.Fatalf("desired changed: %+v", current.Desired)
	}
	if h.maint.CurrentSchema() != 100 || h.maint.RestoreCount() != 0 {
		t.Fatal("a failure before the candidate must not touch the database")
	}
	if pending, _ := h.Supervisor.PendingUpdate(); pending != nil {
		t.Fatalf("transaction left behind: %+v", pending)
	}
	history, _ := h.Supervisor.UpdateHistory()
	if len(history) != 1 || history[0].Result != supervisor.ResultFailed {
		t.Fatalf("history = %+v", history)
	}
	issues := issueKeys(h.Supervisor.Status(context.Background()).Issues)
	if !slices.Contains(issues, "update-insufficient-storage") {
		t.Fatalf("issues = %v", issues)
	}
}

func TestFailedMigrationIsReversedByRestoringTheRecoveryPoint(t *testing.T) {
	h := newUpdateHarness(t)
	before, _ := h.Store.Desired()
	// The candidate starts, migrates the database, and never becomes ready.
	h.Engine.ApplyHook = func(project *types.Project) error {
		image := project.Services[deployment.ServiceServer].Image
		h.maint.Migrate(image)
		if image == supervisortest.CandidateServerImage {
			return errors.New("server exited during migration")
		}
		return nil
	}
	job := h.install(t)
	if job.Status != state.JobFailed || job.Error == nil || job.Error.Code != "candidate_start_failed" {
		t.Fatalf("update = %+v", job)
	}
	if !job.Reached(supervisor.CheckpointUpdateRestored) || !job.Reached(supervisor.CheckpointUpdateRolledBack) {
		t.Fatalf("checkpoints = %v", checkpoints(job))
	}
	// Restarting the old image alone would leave schema 101.
	if h.maint.CurrentSchema() != 100 || h.maint.RestoreCount() != 1 {
		t.Fatalf("schema %d after %d restores; the rollback must restore the data", h.maint.CurrentSchema(), h.maint.RestoreCount())
	}
	if !slices.Contains(h.maint.CallList(), "restore apply "+before.Desired.Images.Server) {
		t.Fatalf("the previous Server image must run the restore: %v", h.maint.CallList())
	}
	current, _ := h.Store.Desired()
	pointers, _ := h.Store.Pointers()
	if current.Desired.Images != before.Desired.Images || current.Desired.Maintenance != "" || pointers.KnownGood != current.Number {
		t.Fatalf("previous deployment not restored: %+v %+v", current.Desired, pointers)
	}
	history, _ := h.Supervisor.UpdateHistory()
	if history[0].Result != supervisor.ResultRolledBack {
		t.Fatalf("history = %+v", history)
	}
	if issues := issueKeys(h.Supervisor.Status(context.Background()).Issues); !slices.Contains(issues, "update-migration-failed") {
		t.Fatalf("issues = %v", issues)
	}
}

func TestRollbackRestoresAMissingArchiveFromTheProtectedCopy(t *testing.T) {
	h := newUpdateHarness(t)
	h.Engine.ApplyHook = func(project *types.Project) error {
		image := project.Services[deployment.ServiceServer].Image
		h.maint.Migrate(image)
		if image == supervisortest.CandidateServerImage {
			// A compromised or broken candidate deletes the archive from
			// the Server volume.
			for name := range h.maint.Volume {
				delete(h.maint.Volume, name)
			}
			return errors.New("not ready")
		}
		return nil
	}
	job := h.install(t)
	if job.Status != state.JobFailed || !job.Reached(supervisor.CheckpointUpdateRolledBack) {
		t.Fatalf("update = %+v %v", job, checkpoints(job))
	}
	if h.maint.CurrentSchema() != 100 {
		t.Fatalf("schema = %d", h.maint.CurrentSchema())
	}
	copied := slices.ContainsFunc(h.maint.CallList(), func(call string) bool { return strings.HasPrefix(call, "copy-to ") })
	if !copied {
		t.Fatalf("the protected copy was not restored into the volume: %v", h.maint.CallList())
	}
}

func TestProtectedCopyIsFinalizedOnlyAfterVerification(t *testing.T) {
	h := newUpdateHarness(t)
	installed := supervisortest.Desired().Images.Server
	build := h.maint.Builds[installed]
	build.Features = append(build.Features, deployment.FeatureArchiveFinalize)
	h.maint.Builds[installed] = build
	h.Engine.ApplyHook = func(project *types.Project) error {
		image := project.Services[deployment.ServiceServer].Image
		h.maint.Migrate(image)
		if image == supervisortest.CandidateServerImage {
			for name := range h.maint.Volume {
				delete(h.maint.Volume, name)
			}
			return errors.New("not ready")
		}
		return nil
	}
	job := h.install(t)
	if job.Status != state.JobFailed || !job.Reached(supervisor.CheckpointUpdateRolledBack) {
		t.Fatalf("update = %+v %v", job, checkpoints(job))
	}
	calls := h.maint.CallList()
	partial := slices.IndexFunc(calls, func(call string) bool {
		return strings.HasPrefix(call, "copy-to ") && strings.HasSuffix(call, deployment.PartialSuffix)
	})
	if partial < 0 || slices.ContainsFunc(calls, func(call string) bool {
		return strings.HasPrefix(call, "copy-to ") && !strings.HasSuffix(call, deployment.PartialSuffix)
	}) {
		t.Fatalf("the protected copy was not written under its partial name: %v", calls)
	}
	for name := range h.maint.Volume {
		if strings.HasSuffix(name, deployment.PartialSuffix) {
			t.Fatalf("a partial archive was left in the volume: %s", name)
		}
	}
	if len(h.maint.Registered) != 0 {
		t.Fatalf("a recovery point was added to the catalog: %v", h.maint.Registered)
	}
}

func TestFailedRollbackStopsSafelyAndBlocksOtherChanges(t *testing.T) {
	h := newUpdateHarness(t)
	h.Engine.ApplyHook = func(project *types.Project) error {
		image := project.Services[deployment.ServiceServer].Image
		h.maint.Migrate(image)
		if image == supervisortest.CandidateServerImage {
			return errors.New("not ready")
		}
		return nil
	}
	h.maint.SetFailure("restore apply", "server_running")
	job := h.install(t)
	if job.Status != state.JobFailed || job.Error == nil || job.Error.Code != "rollback_failed" {
		t.Fatalf("update = %+v", job)
	}
	pending, _ := h.Supervisor.PendingUpdate()
	if pending == nil || pending.Phase != supervisor.UpdateRollbackFailed {
		t.Fatalf("pending = %+v", pending)
	}
	// Repair must not start the old Server against the migrated database.
	repair, err := h.Supervisor.Reconcile(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	if repair = h.WaitJob(t, repair.ID); repair.Status != state.JobFailed || repair.Error.Code != "update_pending" {
		t.Fatalf("repair = %+v", repair)
	}
	if _, err := h.Supervisor.StartUpdate(supervisor.Local("test"), "0.28.0"); !errors.Is(err, supervisor.ErrUpdatePending) {
		t.Fatalf("a second update = %v", err)
	}
	if issues := issueKeys(h.Supervisor.Status(context.Background()).Issues); !slices.Contains(issues, "update-rollback-failed") {
		t.Fatalf("issues = %v", issues)
	}
	// The administrator fixes the cause and runs the local recovery.
	h.maint.SetFailure("restore apply", "")
	recovery, err := h.Supervisor.RecoverUpdateNow(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	recovery = h.WaitJob(t, recovery.ID)
	if !recovery.Reached(supervisor.CheckpointUpdateRolledBack) || h.maint.CurrentSchema() != 100 {
		t.Fatalf("recovery = %+v, schema %d", recovery, h.maint.CurrentSchema())
	}
	if pending, _ := h.Supervisor.PendingUpdate(); pending != nil {
		t.Fatalf("transaction left behind: %+v", pending)
	}
}

func TestWrongBuildIdentityIsRefusedBeforeAnythingStops(t *testing.T) {
	h := newUpdateHarness(t)
	h.maint.Builds[supervisortest.CandidateServerImage] = supervisortest.Build{Version: "0.28.0", Commit: strings.Repeat("1", 40), Schema: 101}
	job := h.install(t)
	if job.Status != state.JobFailed || job.Error.Code != "build_identity_mismatch" {
		t.Fatalf("update = %+v", job)
	}
	if slices.Contains(h.Engine.CallList(), "stop server") || slices.ContainsFunc(h.maint.CallList(), func(c string) bool { return strings.HasPrefix(c, "backup create") }) {
		t.Fatal("nothing may stop before the candidate build is verified")
	}
}

func TestReleaseVerificationFailuresChangeNothing(t *testing.T) {
	for name, configure := range map[string]func(*updateHarness){
		"expired metadata":   func(h *updateHarness) { h.releases.Err = release.ErrMetadataExpired },
		"invalid signature":  func(h *updateHarness) { h.releases.Err = release.ErrMetadataInvalid },
		"unattested image":   func(h *updateHarness) { h.releases.VerifyErr = release.ErrProvenanceInvalid },
		"newer schema":       func(h *updateHarness) { h.releases.Offered.Compatibility.DeploymentSchema = 9 },
		"newer protocol":     func(h *updateHarness) { h.releases.Offered.Compatibility.SupervisorProtocol = 9 },
		"minimum version":    func(h *updateHarness) { h.releases.Offered.Compatibility.MinimumUpgradeFrom = "0.27.5" },
		"wrong architecture": func(h *updateHarness) { h.releases.Offered.Server.Platforms = []string{"linux/arm64"} },
		"postgres major": func(h *updateHarness) {
			h.releases.Offered.Services.Postgres.Image = "docker.io/library/postgres:18-alpine@sha256:" + strings.Repeat("e", 64)
		},
	} {
		t.Run(name, func(t *testing.T) {
			h := newUpdateHarness(t)
			configure(h)
			before, _ := h.Store.Desired()
			plan, err := h.Supervisor.PlanUpdate(context.Background(), "")
			if err != nil {
				t.Fatal(err)
			}
			if plan.Installable {
				t.Fatalf("plan = %+v", plan)
			}
			job := h.install(t)
			if job.Status != state.JobFailed {
				t.Fatalf("update = %+v", job)
			}
			after, _ := h.Store.Desired()
			if after.Number != before.Number || slices.Contains(h.Engine.CallList(), "stop server") {
				t.Fatal("a refused update changed the host")
			}
		})
	}
}

func TestProxyImageMissingBlocksAnInstallationThatUsesIt(t *testing.T) {
	installed := supervisortest.Desired()
	installed.Network.Remote = deployment.RemoteAccess{Mode: deployment.RemoteManagedHTTPS, Hostname: "signage.example.org", ProxyAddresses: []string{"192.168.1.10"}}
	candidate := supervisortest.CandidateInventory()
	candidate.Services.Proxy = nil
	assessment := release.Assess(release.Installed{Version: "0.27.0", Platform: "linux/amd64", Images: installed.Images, UsesProxy: true}, candidate,
		release.Host{DeploymentSchemaMin: 1, DeploymentSchemaMax: 2, SupervisorProtocol: 1})
	if assessment.Installable || assessment.Blockers[0].Code != "proxy_image_missing" {
		t.Fatalf("assessment = %+v", assessment)
	}
}

func TestPolicyCannotDowngrade(t *testing.T) {
	h := newUpdateHarness(t)
	older := supervisortest.CandidateInventory()
	older.Version = "0.26.0"
	h.releases.Listed = map[string]release.Inventory{"0.26.0": older}
	if _, err := h.Supervisor.SetUpdatePolicy(context.Background(), supervisor.UpdatePolicy{Channel: "stable", PinnedVersion: "0.26.0"}); !errors.Is(err, deployment.ErrInvalid) {
		t.Fatalf("pin to an older release = %v", err)
	}
	if _, err := h.Supervisor.SetUpdatePolicy(context.Background(), supervisor.UpdatePolicy{Channel: "stable", PinnedVersion: "0.29.0-beta.1"}); !errors.Is(err, deployment.ErrInvalid) {
		t.Fatalf("stable pin of a beta = %v", err)
	}
	policy, err := h.Supervisor.SetUpdatePolicy(context.Background(), supervisor.UpdatePolicy{Channel: "beta", PinnedVersion: "0.28.0", AutomaticChecks: true})
	if err != nil || policy.PinnedVersion != "0.28.0" {
		t.Fatalf("policy = %+v, %v", policy, err)
	}
	// A channel change installs nothing.
	if current, _ := h.Store.Desired(); current.Desired.ServerVersion != "0.27.0" {
		t.Fatal("a policy change installed a release")
	}
}

func TestCheckRecordsAvailableAndFailedChecks(t *testing.T) {
	h := newUpdateHarness(t)
	check, err := h.Supervisor.CheckUpdates(context.Background())
	if err != nil || !check.Succeeded || check.Available == nil || !check.Available.Assessment.Installable {
		t.Fatalf("check = %+v, %v", check, err)
	}
	h.releases.Err = release.ErrMetadataExpired
	check, err = h.Supervisor.CheckUpdates(context.Background())
	if err != nil || check.Succeeded || check.Error == nil || check.Error.Code != "metadata_expired" || check.LastSuccessAt == nil {
		t.Fatalf("check = %+v, %v", check, err)
	}
	if issues := issueKeys(h.Supervisor.Status(context.Background()).Issues); !slices.Contains(issues, "release-metadata-expired") {
		t.Fatalf("issues = %v", issues)
	}
}

// crashDuring runs an update until block holds it, then simulates a crash
// and returns the new process.
func crashDuring(t *testing.T, h *updateHarness, phase string, hold func(release chan struct{})) *updateHarness {
	t.Helper()
	gate := make(chan struct{})
	// Release the crashed process's job when the test ends, so its
	// manager can stop. Cleanups run in reverse order, so this runs before
	// the fixture waits for its jobs.
	t.Cleanup(func() { close(gate) })
	hold(gate)
	job, err := h.Supervisor.StartUpdate(supervisor.Local("test"), "0.28.0")
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		current, _ := h.Store.Job(job.ID)
		if pending, _ := h.Supervisor.PendingUpdate(); pending != nil && current.Phase != "" {
			if pending.Phase == phase && ((phase == supervisor.UpdateBackupRunning && current.Phase == supervisor.StageBackup) ||
				(phase == supervisor.UpdateCandidateApplying && current.Phase == "apply" && h.maint.CurrentSchema() == 101)) {
				break
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("the update did not reach the hold point")
		}
		time.Sleep(5 * time.Millisecond)
	}
	h.Engine.SetBlock(nil)
	h.maint.ReleaseHolds()
	restarted := &updateHarness{Fixture: h.Fixture.Restart(t), maint: h.maint, releases: h.releases}
	restarted.wire()
	return restarted
}

func TestCrashBeforeTheCandidateRestartsThePreviousVersionWithoutRestore(t *testing.T) {
	h := newUpdateHarness(t)
	before, _ := h.Store.Desired()
	restarted := crashDuring(t, h, supervisor.UpdateBackupRunning, func(gate chan struct{}) { h.maint.Hold("backup create", gate) })
	if err := restarted.Supervisor.RecoverUpdate(); err != nil {
		t.Fatal(err)
	}
	if pending, _ := restarted.Supervisor.PendingUpdate(); pending != nil {
		t.Fatalf("an interrupted backup must end the transaction: %+v", pending)
	}
	restarted.Supervisor.Recover(context.Background())
	jobs, _ := restarted.Store.Jobs(1)
	if jobs[0].Kind != supervisor.JobReconcile {
		t.Fatalf("startup must reconcile the previous generation, ran %s", jobs[0].Kind)
	}
	if job := restarted.WaitJob(t, jobs[0].ID); job.Status != state.JobSucceeded {
		t.Fatalf("reconcile = %+v", job)
	}
	current, _ := restarted.Store.Desired()
	if current.Number != before.Number || restarted.maint.RestoreCount() != 0 {
		t.Fatal("nothing but a restart was needed")
	}
	history, _ := restarted.Supervisor.UpdateHistory()
	if history[0].Result != supervisor.ResultInterrupted {
		t.Fatalf("history = %+v", history)
	}
}

func TestCrashDuringTheCandidateRollsBackByRestoreAtStartup(t *testing.T) {
	h := newUpdateHarness(t)
	before, _ := h.Store.Desired()
	restarted := crashDuring(t, h, supervisor.UpdateCandidateApplying, func(gate chan struct{}) {
		h.Engine.ApplyHook = func(project *types.Project) error {
			image := project.Services[deployment.ServiceServer].Image
			h.maint.Migrate(image)
			if image == supervisortest.CandidateServerImage {
				// The candidate migrated, then the host lost power.
				<-gate
			}
			return nil
		}
	})
	restarted.Engine.ApplyHook = func(project *types.Project) error {
		restarted.maint.Migrate(project.Services[deployment.ServiceServer].Image)
		return nil
	}
	if restarted.maint.CurrentSchema() != 101 {
		t.Fatalf("the candidate should have migrated, schema %d", restarted.maint.CurrentSchema())
	}
	if err := restarted.Supervisor.RecoverUpdate(); err != nil {
		t.Fatal(err)
	}
	restarted.Supervisor.Recover(context.Background())
	jobs, _ := restarted.Store.Jobs(1)
	if jobs[0].Kind != supervisor.JobUpdateRecover {
		t.Fatalf("startup must resume the update recovery, ran %s", jobs[0].Kind)
	}
	job := restarted.WaitJob(t, jobs[0].ID)
	if !job.Reached(supervisor.CheckpointUpdateRolledBack) {
		t.Fatalf("recovery = %+v %v", job, checkpoints(job))
	}
	if restarted.maint.CurrentSchema() != 100 || restarted.maint.RestoreCount() != 1 {
		t.Fatalf("schema %d after %d restores", restarted.maint.CurrentSchema(), restarted.maint.RestoreCount())
	}
	current, _ := restarted.Store.Desired()
	if current.Desired.Images != before.Desired.Images {
		t.Fatalf("desired = %+v", current.Desired)
	}
}

func TestCrashAfterCommitReconcileFinishesTheCommit(t *testing.T) {
	h := newUpdateHarness(t)
	if job := h.install(t); job.Status != state.JobSucceeded {
		t.Fatalf("update = %+v", job)
	}
	current, _ := h.Store.Desired()
	// Reconstruct the record a crash leaves between the known-good mark of
	// the final generation and the removal of the record.
	record := map[string]any{
		"view": map[string]any{
			"id": "0b9e2f6a-4f4c-4bb8-9a59-8d1f7f0e3a11", "jobId": "x", "phase": supervisor.UpdateCommitting, "from": "0.27.0", "to": "0.28.0",
			"previousGeneration": current.Number - 2, "candidateGeneration": current.Number - 1, "finalGeneration": current.Number,
			"installationId": supervisortest.InstallationID, "changes": []string{"server"}, "createdAt": time.Now(), "updatedAt": time.Now(),
			"recoveryPoint": map[string]any{"archive": "tilecast-backup-20261201T120000Z-pre-update.tar", "sha256": strings.Repeat("a", 64)},
		},
		"candidate": current.Desired,
	}
	if err := h.Store.PutRecord(state.RecordUpdateTransaction, record); err != nil {
		t.Fatal(err)
	}
	restarted := &updateHarness{Fixture: h.Fixture.Restart(t), maint: h.maint, releases: h.releases}
	restarted.wire()
	if err := restarted.Supervisor.RecoverUpdate(); err != nil {
		t.Fatal(err)
	}
	restarted.Supervisor.Recover(context.Background())
	jobs, _ := restarted.Store.Jobs(1)
	job := restarted.WaitJob(t, jobs[0].ID)
	if !job.Reached(supervisor.CheckpointUpdateCommitted) || restarted.maint.RestoreCount() != 0 {
		t.Fatalf("recovery = %+v, restores %d", job, restarted.maint.RestoreCount())
	}
}

func TestRestartedSupervisorNeverReconcilesUnderAFailedRollback(t *testing.T) {
	h := newUpdateHarness(t)
	h.Engine.ApplyHook = func(project *types.Project) error {
		image := project.Services[deployment.ServiceServer].Image
		h.maint.Migrate(image)
		if image == supervisortest.CandidateServerImage {
			return errors.New("not ready")
		}
		return nil
	}
	h.maint.SetFailure("restore apply", "restore_failed")
	if job := h.install(t); job.Error == nil || job.Error.Code != "rollback_failed" {
		t.Fatalf("update = %+v", job)
	}
	restarted := &updateHarness{Fixture: h.Fixture.Restart(t), maint: h.maint, releases: h.releases}
	restarted.wire()
	if err := restarted.Supervisor.RecoverUpdate(); err != nil {
		t.Fatal(err)
	}
	restarted.Supervisor.Recover(context.Background())
	if running := restarted.Jobs.Running(); running != "" {
		t.Fatalf("startup started job %s under a failed rollback", running)
	}
	jobs, _ := restarted.Store.Jobs(1)
	if jobs[0].Kind == supervisor.JobReconcile && jobs[0].CreatedAt.After(time.Now().Add(-time.Second)) {
		t.Fatal("startup reconciled the previous generation against a migrated database")
	}
}

func issueKeys(issues []supervisor.Issue) []string {
	keys := make([]string, 0, len(issues))
	for _, issue := range issues {
		keys = append(keys, issue.Key)
	}
	return keys
}

// TestFailureAfterTheCommitDecisionRollsForward covers the interval after
// the maintenance fence comes off. Administrative changes are accepted
// there, so a failure must never restore the recovery point.
func TestFailureAfterTheCommitDecisionRollsForward(t *testing.T) {
	h := newUpdateHarness(t)
	failUnfenced := true
	h.Engine.ApplyHook = func(project *types.Project) error {
		server := project.Services[deployment.ServiceServer]
		h.maint.Migrate(server.Image)
		_, fenced := server.Environment["TILECAST_MAINTENANCE_MODE"]
		if failUnfenced && server.Image == supervisortest.CandidateServerImage && !fenced {
			return errors.New("restart failed after the checks")
		}
		return nil
	}
	job := h.install(t)
	if job.Error == nil || job.Error.Code != "commit_incomplete" {
		t.Fatalf("update = %+v", job.Error)
	}
	if h.maint.RestoreCount() != 0 || h.maint.CurrentSchema() != 101 {
		t.Fatalf("a committed update restored its recovery point %d times", h.maint.RestoreCount())
	}
	pending, err := h.Supervisor.PendingUpdate()
	if err != nil || pending == nil || pending.Decision != "commit" {
		t.Fatalf("pending = %+v, %v; the commit decision must stay recorded", pending, err)
	}
	failUnfenced = false
	recovery, err := h.Supervisor.RecoverUpdateNow(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	if recovery = h.WaitJob(t, recovery.ID); !recovery.Reached(supervisor.CheckpointUpdateCommitted) {
		t.Fatalf("recovery = %+v %v", recovery.Error, checkpoints(recovery))
	}
	if h.maint.RestoreCount() != 0 {
		t.Fatal("recovery after a commit decision restored the recovery point")
	}
	history, _ := h.Supervisor.UpdateHistory()
	if len(history) == 0 || history[0].Result != supervisor.ResultCommitted {
		t.Fatalf("history = %+v", history)
	}
	if pending, _ := h.Supervisor.PendingUpdate(); pending != nil {
		t.Fatalf("the transaction remained after the commit: %+v", pending)
	}
}

func TestCandidateWithoutImageDigestRollsBack(t *testing.T) {
	h := newUpdateHarness(t)
	h.Engine.OmitServerDigest = true
	job := h.install(t)
	if job.Status != state.JobFailed || job.Error == nil || job.Error.Code != "build_identity_mismatch" {
		t.Fatalf("update = %+v", job)
	}
	if h.maint.RestoreCount() != 1 || !job.Reached(supervisor.CheckpointUpdateRolledBack) {
		t.Fatal("the unverifiable candidate must be rolled back while fenced")
	}
}
