package supervisor_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/compose-spec/compose-go/v2/types"
	"github.com/tilecast/tilecast/apps/supervisor/internal/adoption"
	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor/supervisortest"
	"github.com/tilecast/tilecast/apps/supervisor/internal/txn"
	"pgregory.net/rapid"
)

// fataler is the part of testing.TB that rapid.T also implements.
type fataler interface {
	Helper()
	Fatal(args ...any)
	Fatalf(format string, args ...any)
}

type adoptionHarness struct {
	*supervisortest.Fixture
	host  *supervisortest.Host
	maint *supervisortest.Maintenance
}

// newAdoptionHarness is a host with the Supervisor package installed and a
// running Tilecast Container installation of 0.28.0.
func newAdoptionHarness(t testing.TB) *adoptionHarness {
	t.Helper()
	fixture := supervisortest.NewUninitialized(t)
	h := &adoptionHarness{Fixture: fixture, host: supervisortest.NewContainerHost(), maint: supervisortest.NewMaintenance()}
	fixture.Engine.Host = h.host
	fixture.Engine.Running = true // the Container Server answers
	h.wire()
	return h
}

func (h *adoptionHarness) wire() {
	h.Supervisor.SetMaintenance(h.maint)
	h.Supervisor.SetReleaseSource(&supervisortest.Releases{Offered: supervisortest.AdoptionInventory()})
	h.Supervisor.SetSetupStateProbe(func(context.Context, string) (bool, error) { return false, nil })
}

func (h *adoptionHarness) plan(t testing.TB) adoption.Plan {
	t.Helper()
	plan, err := h.Supervisor.PlanAdoption(context.Background(), supervisor.AdoptionRequest{Project: "tilecast"})
	if err != nil {
		t.Fatal(err)
	}
	return plan
}

func (h *adoptionHarness) adopt(t testing.TB, plan adoption.Plan, acks ...string) state.Job {
	t.Helper()
	if acks == nil {
		acks = []string{adoption.AckNarrowBinding}
	}
	job, err := h.Supervisor.StartAdoption(supervisor.Local("test"), supervisor.AdoptionRequest{Project: "tilecast", Fingerprint: plan.Fingerprint, Acknowledgements: acks})
	if err != nil {
		t.Fatal(err)
	}
	return h.WaitJob(t, job.ID)
}

func (h *adoptionHarness) sourceRunning() bool {
	running := 0
	for _, c := range h.host.Containers() {
		if c.Running && (c.Name == "tilecast-server-1" || c.Name == "tilecast-postgres-1") {
			running++
		}
	}
	return running == 2
}

// requireRestored checks that the host is exactly a Container installation
// again: the same containers with the same configuration, no imported
// secret, and no Managed installation.
func (h *adoptionHarness) requireRestored(t fataler) {
	t.Helper()
	if !h.sourceRunning() {
		t.Fatalf("the Container installation is not running: %+v", h.host.Containers())
	}
	for _, c := range h.host.Containers() {
		if c.Name == "tilecast-server-1" && !slices.Contains(c.Env, "TILECAST_MEDIA_WORKERS=4") {
			t.Fatal("the restored Server lost its configuration")
		}
	}
	if _, err := h.Store.Installation(); !errors.Is(err, state.ErrNotInitialized) {
		t.Fatalf("installation after rollback = %v", err)
	}
	if _, err := h.Store.Desired(); !errors.Is(err, state.ErrNotFound) {
		t.Fatalf("desired after rollback = %v", err)
	}
	for _, name := range []string{secrets.PostgresPassword, secrets.PresentationNetworkKey, secrets.ServerCredential, secrets.SetupCode, secrets.AdoptionVault} {
		if h.Secrets.Exists(name) {
			t.Fatalf("secret %s remains after rollback", name)
		}
	}
	if pending, err := h.Supervisor.PendingAdoption(); pending != nil || err != nil {
		t.Fatalf("pending adoption = %+v, %v", pending, err)
	}
}

func TestAdoptionCommitsTheContainerInstallation(t *testing.T) {
	h := newAdoptionHarness(t)
	plan := h.plan(t)
	if !plan.Ready {
		t.Fatalf("plan blocked: %+v", plan.Blockers)
	}
	if plan.Installation.ID != supervisortest.InstallationID || plan.Installation.ServerVersion != "0.28.0" {
		t.Fatalf("installation = %+v", plan.Installation)
	}
	job := h.adopt(t, plan)
	if job.Status != state.JobSucceeded {
		t.Fatalf("adoption = %+v", job)
	}
	installation, err := h.Store.Installation()
	if err != nil || installation.Method != state.MethodAdopted {
		t.Fatalf("installation = %+v, %v", installation, err)
	}
	desired, err := h.Store.Desired()
	if err != nil {
		t.Fatal(err)
	}
	if desired.Desired.Maintenance != "" || desired.Desired.Settings["TILECAST_MEDIA_WORKERS"] != "4" || desired.Desired.Images.Server != supervisortest.CandidateServerImage {
		t.Fatalf("desired = %+v", desired.Desired)
	}
	if network := desired.Desired.Network; network == nil || network.Local.Address != "192.168.1.10" || network.RecoveryPort != 8080 {
		t.Fatalf("network = %+v", desired.Desired.Network)
	}
	password, _ := h.Secrets.Read(secrets.PostgresPassword)
	key, _ := h.Secrets.Read(secrets.PresentationNetworkKey)
	if string(password) != supervisortest.AdoptedPassword || string(key) != supervisortest.AdoptedKey {
		t.Fatal("the credentials were not moved unchanged")
	}
	if h.Secrets.Exists(secrets.AdoptionVault) {
		t.Fatal("the recovery vault remains after commit")
	}
	if pending, _ := h.Supervisor.PendingAdoption(); pending != nil {
		t.Fatalf("pending = %+v", pending)
	}
	history, _ := h.Supervisor.AdoptionHistory()
	if len(history) != 1 || history[0].Result != supervisor.AdoptionCommitted || history[0].RecoveryPoint == nil {
		t.Fatalf("history = %+v", history)
	}
	if len(h.host.Containers()) != 0 {
		t.Fatalf("source containers remain: %+v", h.host.Containers())
	}
	calls := h.host.CallList()
	if slices.ContainsFunc(calls, func(call string) bool { return strings.HasPrefix(call, "recreate") }) {
		t.Fatalf("a committed adoption recreated a source container: %v", calls)
	}
	// The backup ran with the Server image of the installation.
	if !slices.Contains(h.maint.CallList(), "backup create "+supervisortest.CandidateServerImage) {
		t.Fatalf("maintenance calls = %v", h.maint.CallList())
	}
	// A committed adoption is a normal Managed installation.
	job, err = h.Supervisor.Reconcile(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	if job = h.WaitJob(t, job.ID); job.Status != state.JobSucceeded {
		t.Fatalf("reconcile after adoption = %+v", job)
	}
}

func TestStalePlanChangesNothing(t *testing.T) {
	h := newAdoptionHarness(t)
	plan := h.plan(t)
	h.host.Mutate(func(containers []adoption.Container) { containers[0].ID = "source-server-recreated" })
	job := h.adopt(t, plan)
	if job.Status != state.JobFailed || job.Error == nil || job.Error.Code != "plan_changed" {
		t.Fatalf("job = %+v", job)
	}
	if len(h.host.CallList()) != 0 {
		t.Fatalf("a stale plan changed the host: %v", h.host.CallList())
	}
	h.requireRestored(t)
}

func TestAdoptionNeedsEveryAcknowledgement(t *testing.T) {
	h := newAdoptionHarness(t)
	job := h.adopt(t, h.plan(t), "studio-origin")
	if job.Error == nil || job.Error.Code != "acknowledgement_required" {
		t.Fatalf("job = %+v", job)
	}
	h.requireRestored(t)
}

func TestFailedBackupRestoresTheContainerInstallation(t *testing.T) {
	h := newAdoptionHarness(t)
	h.maint.SetFailure("backup create", "insufficient_space")
	job := h.adopt(t, h.plan(t))
	if job.Status != state.JobFailed || job.Error == nil || !strings.Contains(job.Error.Message, "Container installation was restored") {
		t.Fatalf("job = %+v", job.Error)
	}
	h.requireRestored(t)
	if !slices.Contains(h.Engine.CallList(), "down") {
		t.Fatal("the Managed services were not removed")
	}
	history, _ := h.Supervisor.AdoptionHistory()
	if len(history) != 1 || history[0].Result != supervisor.AdoptionRolledBack {
		t.Fatalf("history = %+v", history)
	}
}

func TestCandidateFailureRestoresTheContainerInstallation(t *testing.T) {
	h := newAdoptionHarness(t)
	h.Engine.ApplyHook = func(project *types.Project) error {
		if _, ok := project.Services[deployment.ServiceServer]; ok {
			return errors.New("server exited")
		}
		return nil
	}
	job := h.adopt(t, h.plan(t))
	if job.Status != state.JobFailed {
		t.Fatalf("job = %+v", job)
	}
	h.requireRestored(t)
}

func TestFailedRollbackKeepsEverythingAndBlocksChanges(t *testing.T) {
	h := newAdoptionHarness(t)
	h.maint.SetFailure("backup create", "insufficient_space")
	h.host.FailRecreate = errors.New("engine refused")
	job := h.adopt(t, h.plan(t))
	if job.Error == nil || job.Error.Code != "rollback_failed" {
		t.Fatalf("job = %+v", job.Error)
	}
	pending, err := h.Supervisor.PendingAdoption()
	if err != nil || pending == nil || pending.Phase != supervisor.AdoptionRollbackFailed || pending.Decision != txn.Rollback {
		t.Fatalf("pending = %+v, %v", pending, err)
	}
	if !h.Secrets.Exists(secrets.AdoptionVault) || !h.Secrets.Exists(secrets.PostgresPassword) {
		t.Fatal("a failed rollback removed its recovery data")
	}
	if job, err := h.Supervisor.Reconcile(supervisor.Local("test")); err == nil {
		if job = h.WaitJob(t, job.ID); job.Error == nil || job.Error.Code != "adoption_pending" {
			t.Fatalf("reconcile under a failed rollback = %+v", job.Error)
		}
	}
	h.host.FailRecreate = nil
	job, err = h.Supervisor.RecoverAdoptionNow(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	if job = h.WaitJob(t, job.ID); job.Status != state.JobSucceeded {
		t.Fatalf("recover = %+v", job.Error)
	}
	h.requireRestored(t)
}

func TestFailureAfterTheAdoptionCommitDecisionRollsForward(t *testing.T) {
	h := newAdoptionHarness(t)
	h.Engine.ApplyHook = func(project *types.Project) error {
		server, ok := project.Services[deployment.ServiceServer]
		if ok && server.Environment["TILECAST_MAINTENANCE_MODE"] == nil {
			return errors.New("unfenced server failed once")
		}
		return nil
	}
	job := h.adopt(t, h.plan(t))
	if job.Error == nil || job.Error.Code != "commit_incomplete" {
		t.Fatalf("job = %+v", job.Error)
	}
	if slices.ContainsFunc(h.host.CallList(), func(call string) bool { return strings.HasPrefix(call, "recreate") }) {
		t.Fatal("a committed adoption was rolled back")
	}
	pending, _ := h.Supervisor.PendingAdoption()
	if pending == nil || pending.Decision != txn.Commit {
		t.Fatalf("pending = %+v", pending)
	}
	h.Engine.ApplyHook = nil
	job, err := h.Supervisor.RecoverAdoptionNow(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	if job = h.WaitJob(t, job.ID); job.Status != state.JobSucceeded {
		t.Fatalf("recover = %+v", job.Error)
	}
	if installation, _ := h.Store.Installation(); installation.Method != state.MethodAdopted {
		t.Fatalf("method = %s", installation.Method)
	}
}

func TestInterruptedAdoptionRollsBackAtStartup(t *testing.T) {
	h := newAdoptionHarness(t)
	gate := make(chan struct{})
	t.Cleanup(func() { close(gate) })
	h.maint.Hold("backup create", gate)
	plan := h.plan(t)
	if _, err := h.Supervisor.StartAdoption(supervisor.Local("test"), supervisor.AdoptionRequest{Project: "tilecast", Fingerprint: plan.Fingerprint, Acknowledgements: []string{adoption.AckNarrowBinding}}); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		if pending, _ := h.Supervisor.PendingAdoption(); pending != nil && pending.Phase == supervisor.AdoptionBackup {
			break
		}
		if time.Now().After(deadline) {
			pending, err := h.Supervisor.PendingAdoption()
			jobs, _ := h.Store.Jobs(1)
			t.Fatalf("the adoption did not reach the backup: %+v %v %+v", pending, err, jobs)
		}
		time.Sleep(5 * time.Millisecond)
	}
	h.maint.ReleaseHolds()
	// The process dies: a new Supervisor starts on the same state.
	restarted := &adoptionHarness{Fixture: h.Fixture.Restart(t), host: h.host, maint: h.maint}
	restarted.wire()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	restarted.Supervisor.Recover(ctx)
	jobs, _ := restarted.Store.Jobs(1)
	if len(jobs) != 1 || jobs[0].Kind != supervisor.JobAdoptionRecover {
		t.Fatalf("startup ran %+v, not the adoption recovery", jobs)
	}
	if job := restarted.WaitJob(t, jobs[0].ID); job.Status != state.JobSucceeded {
		t.Fatalf("recovery = %+v", job.Error)
	}
	restarted.requireRestored(t)
}

// Whatever step fails, an adoption ends committed, restored, or with its
// recovery record kept. It never leaves the host in between.
func TestAdoptionOutcomesAreAllOrNothing(t *testing.T) {
	rapid.Check(t, func(rt *rapid.T) {
		h := newAdoptionHarness(t)
		failure := rapid.SampledFrom([]string{"none", "maintenance info", "backup create", "backup verify", "apply-database", "apply-candidate", "apply-final", "stop-server", "stop-postgres"}).Draw(rt, "failure")
		recreateFails := rapid.Bool().Draw(rt, "recreateFails")
		switch failure {
		case "maintenance info", "backup create", "backup verify":
			h.maint.SetFailure(failure, "scripted")
		case "stop-server":
			h.host.FailStop["tilecast-server-1"] = errors.New("scripted")
		case "stop-postgres":
			h.host.FailStop["tilecast-postgres-1"] = errors.New("scripted")
		case "apply-database", "apply-candidate", "apply-final":
			h.Engine.ApplyHook = func(project *types.Project) error {
				server, hasServer := project.Services[deployment.ServiceServer]
				switch {
				case failure == "apply-database" && !hasServer:
					return errors.New("scripted")
				case failure == "apply-candidate" && hasServer && server.Environment["TILECAST_MAINTENANCE_MODE"] != nil:
					return errors.New("scripted")
				case failure == "apply-final" && hasServer && server.Environment["TILECAST_MAINTENANCE_MODE"] == nil:
					return errors.New("scripted")
				}
				return nil
			}
		}
		if recreateFails {
			h.host.FailRecreate = errors.New("scripted")
		}
		job := h.adopt(t, h.plan(t))
		pending, _ := h.Supervisor.PendingAdoption()
		installation, installed := h.Store.Installation()
		switch {
		case job.Status == state.JobSucceeded:
			if pending != nil || installed != nil || installation.Method != state.MethodAdopted || len(h.host.Containers()) != 0 {
				rt.Fatalf("succeeded but not committed: %+v %v", pending, installation)
			}
		case pending != nil && pending.Decision == txn.Commit:
			// Rolls forward only; the source is gone for good.
			if slices.ContainsFunc(h.host.CallList(), func(c string) bool { return strings.HasPrefix(c, "recreate") }) {
				rt.Fatal("a committed adoption recreated the source")
			}
		case pending != nil:
			if pending.Phase != supervisor.AdoptionRollbackFailed || !h.Secrets.Exists(secrets.AdoptionVault) {
				rt.Fatalf("an unresolved rollback lost its record: %+v", pending)
			}
		default:
			h.requireRestored(rt)
		}
	})
}
