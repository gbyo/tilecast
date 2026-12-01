package supervisor_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/runtime"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor/supervisortest"
)

func TestReconcileCommitsAKnownGoodGeneration(t *testing.T) {
	fixture := supervisortest.New(t)
	job, err := fixture.Supervisor.Reconcile(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	job = fixture.WaitJob(t, job.ID)
	if job.Status != state.JobSucceeded {
		t.Fatalf("job = %+v", job)
	}
	for _, checkpoint := range []string{supervisor.CheckpointRendered, supervisor.CheckpointPulledUp, supervisor.CheckpointVerified, supervisor.CheckpointCommitted} {
		if !job.Reached(checkpoint) {
			t.Fatalf("checkpoint %s missing: %+v", checkpoint, job.Checkpoints)
		}
	}
	if len(job.Resources) == 0 {
		t.Fatal("Compose progress events were not recorded")
	}
	pointers, _ := fixture.Store.Pointers()
	if pointers.Applied != 1 || pointers.KnownGood != 1 {
		t.Fatalf("pointers = %+v", pointers)
	}
	// The project reached the engine with secret content in memory.
	project := fixture.Engine.Projects[0]
	password := project.Environment["TILECAST_SECRET_POSTGRES_PASSWORD"]
	if len(password) != 64 {
		t.Fatal("secret content was not provided to Compose")
	}
	// Secrets never reach the job record.
	encoded, _ := fixture.Store.Job(job.ID)
	for _, resource := range encoded.Resources {
		if strings.Contains(resource.Text+resource.Details, password) {
			t.Fatal("secret appeared in job progress")
		}
	}
}

func TestFailedApplyIsNotKnownGood(t *testing.T) {
	fixture := supervisortest.New(t)
	fixture.Engine.ApplyErr = errors.New("image pull failed")
	job, err := fixture.Supervisor.Reconcile(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	job = fixture.WaitJob(t, job.ID)
	if job.Status != state.JobFailed || job.Error == nil || job.Error.Code != "apply_failed" {
		t.Fatalf("job = %+v", job)
	}
	if job.Reached(supervisor.CheckpointPulledUp) {
		t.Fatal("failed apply recorded the services-up checkpoint")
	}
	pointers, _ := fixture.Store.Pointers()
	if pointers.KnownGood != 0 {
		t.Fatalf("failed generation became known good: %+v", pointers)
	}
}

func TestForeignContainersBlockChanges(t *testing.T) {
	fixture := supervisortest.New(t)
	fixture.Engine.Foreign = []string{"abc123"}
	job, err := fixture.Supervisor.Reconcile(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	job = fixture.WaitJob(t, job.ID)
	if job.Status != state.JobFailed || job.Error.Code != "project_conflict" {
		t.Fatalf("job = %+v", job)
	}
	if slices.Contains(fixture.Engine.CallList(), "apply") {
		t.Fatal("the engine was changed while an unmanaged container claimed the project")
	}
	status := fixture.Supervisor.Status(context.Background())
	if !slices.ContainsFunc(status.Issues, func(issue supervisor.Issue) bool { return issue.Key == "project-conflict" }) {
		t.Fatalf("issues = %+v", status.Issues)
	}
}

func TestOneMaintenanceJobAtATime(t *testing.T) {
	fixture := supervisortest.New(t)
	fixture.Engine.Block = make(chan struct{})
	first, err := fixture.Supervisor.Reconcile(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := fixture.Supervisor.ServiceAction(supervisor.JobRestart, supervisor.Local("test"), nil); !errors.Is(err, jobs.ErrBusy) {
		t.Fatalf("second job = %v, want ErrBusy", err)
	}
	close(fixture.Engine.Block)
	fixture.WaitJob(t, first.ID)
	job, err := fixture.Supervisor.ServiceAction(supervisor.JobRestart, supervisor.Local("test"), []string{"server"})
	if err != nil {
		t.Fatal(err)
	}
	if job = fixture.WaitJob(t, job.ID); job.Status != state.JobSucceeded {
		t.Fatalf("restart = %+v", job)
	}
	if !slices.Contains(fixture.Engine.CallList(), "restart server") {
		t.Fatalf("calls = %v", fixture.Engine.CallList())
	}
}

func TestServiceActionsAreClosed(t *testing.T) {
	fixture := supervisortest.New(t)
	if _, err := fixture.Supervisor.ServiceAction(supervisor.JobStop, supervisor.Local("test"), []string{"unrelated-app"}); !errors.Is(err, runtime.ErrNotManaged) {
		t.Fatalf("unknown service = %v", err)
	}
	if _, err := fixture.Supervisor.ServiceAction("exec", supervisor.Local("test"), nil); err == nil {
		t.Fatal("unknown action was accepted")
	}
}

func TestStatusReportsIssuesWhileServerIsDown(t *testing.T) {
	fixture := supervisortest.New(t)
	status := fixture.Supervisor.Status(context.Background())
	keys := map[string]bool{}
	for _, issue := range status.Issues {
		keys[issue.Key] = true
	}
	for _, want := range []string{"service-missing-server", "service-missing-postgres", "server-not-ready"} {
		if !keys[want] {
			t.Fatalf("issue %s missing from %+v", want, status.Issues)
		}
	}
	if status.Deployment == nil || status.Deployment.ServerVersion != "0.27.0" {
		t.Fatalf("deployment = %+v", status.Deployment)
	}
	job, _ := fixture.Supervisor.Reconcile(supervisor.Local("test"))
	fixture.WaitJob(t, job.ID)
	if status := fixture.Supervisor.Status(context.Background()); len(status.Issues) != 0 {
		t.Fatalf("issues after repair = %+v", status.Issues)
	}
}

func TestRecoverResumesAfterInterruption(t *testing.T) {
	fixture := supervisortest.New(t)
	stale, err := fixture.Store.CreateJob(state.Job{Kind: supervisor.JobReconcile})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := fixture.Store.UpdateJob(stale.ID, func(j *state.Job) { j.Status = state.JobRunning }); err != nil {
		t.Fatal(err)
	}
	fixture.Supervisor.RecoverJobs()
	if job, _ := fixture.Store.Job(stale.ID); job.Status != state.JobInterrupted {
		t.Fatalf("stale job = %+v", job)
	}
	fixture.Supervisor.Converge(context.Background())
	list, _ := fixture.Store.Jobs(1)
	recovery := fixture.WaitJob(t, list[0].ID)
	if recovery.Kind != supervisor.JobReconcile || recovery.Requester != "supervisor" || recovery.Status != state.JobSucceeded {
		t.Fatalf("recovery job = %+v", recovery)
	}
}

// A request that takes the maintenance slot before the startup reconcile
// must not cancel it: Converge waits and reconciles afterwards.
func TestConvergeWaitsForBusySlot(t *testing.T) {
	fixture := supervisortest.New(t)
	block := make(chan struct{})
	fixture.Engine.Block = block
	first, err := fixture.Supervisor.Reconcile(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() {
		fixture.Supervisor.Converge(context.Background())
		close(done)
	}()
	time.Sleep(100 * time.Millisecond)
	select {
	case <-done:
		t.Fatal("Converge returned while the slot was busy")
	default:
	}
	close(block)
	fixture.WaitJob(t, first.ID)
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("Converge did not reconcile after the slot was released")
	}
	list, _ := fixture.Store.Jobs(1)
	recovery := fixture.WaitJob(t, list[0].ID)
	if recovery.ID == first.ID || recovery.Requester != supervisor.RequesterSupervisor {
		t.Fatalf("startup reconcile = %+v", recovery)
	}
}
