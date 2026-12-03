package supervisor_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/runtime"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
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

func TestStartRequiresSecretsButStopAndRestartDoNot(t *testing.T) {
	fixture := supervisortest.New(t)
	start, err := fixture.Supervisor.ServiceAction(supervisor.JobStart, supervisor.Local("test"), []string{"postgres"})
	if err != nil {
		t.Fatal(err)
	}
	if final := fixture.WaitJob(t, start.ID); final.Status != state.JobSucceeded {
		t.Fatalf("start with secrets = %+v", final)
	}
	if err := os.Remove(filepath.Join(filepath.Dir(fixture.StateDir), "secrets", secrets.PostgresPassword)); err != nil {
		t.Fatal(err)
	}
	for _, action := range []string{supervisor.JobStop, supervisor.JobRestart} {
		job, err := fixture.Supervisor.ServiceAction(action, supervisor.Local("test"), []string{"postgres"})
		if err != nil {
			t.Fatal(err)
		}
		if final := fixture.WaitJob(t, job.ID); final.Status != state.JobSucceeded {
			t.Fatalf("%s job = %+v", action, final)
		}
	}
	job, err := fixture.Supervisor.ServiceAction(supervisor.JobStart, supervisor.Local("test"), []string{"postgres"})
	if err != nil {
		t.Fatal(err)
	}
	if final := fixture.WaitJob(t, job.ID); final.Status != state.JobFailed || final.Error == nil || final.Error.Code != "render_failed" {
		t.Fatalf("start without secret = %+v", final)
	}
	job, err = fixture.Supervisor.Reconcile(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	if final := fixture.WaitJob(t, job.ID); final.Status != state.JobFailed || final.Error == nil || final.Error.Code != "render_failed" {
		t.Fatalf("reconcile without secret = %+v", final)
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
	for _, issue := range fixture.Supervisor.Status(context.Background()).Issues {
		if keys[issue.Key] && (strings.HasPrefix(issue.Key, "service-missing-") || issue.Key == "server-not-ready") {
			t.Fatalf("outage issue after repair = %+v", issue)
		}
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
	if err := fixture.Supervisor.InterruptUnfinished(); err != nil {
		t.Fatal(err)
	}
	fixture.Supervisor.Recover(context.Background())
	if job, _ := fixture.Store.Job(stale.ID); job.Status != state.JobInterrupted {
		t.Fatalf("stale job = %+v", job)
	}
	list, _ := fixture.Store.Jobs(1)
	recovery := fixture.WaitJob(t, list[0].ID)
	if recovery.Kind != supervisor.JobReconcile || recovery.Requester != "supervisor" || recovery.Status != state.JobSucceeded {
		t.Fatalf("recovery job = %+v", recovery)
	}
}

func TestRecoverWaitsForBusyMaintenanceSlot(t *testing.T) {
	fixture := supervisortest.New(t)
	if err := fixture.Supervisor.InterruptUnfinished(); err != nil {
		t.Fatal(err)
	}
	fixture.Engine.Block = make(chan struct{})
	first, err := fixture.Supervisor.Reconcile(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	done := make(chan struct{})
	go func() {
		defer close(done)
		fixture.Supervisor.Recover(ctx)
	}()
	select {
	case <-done:
		t.Fatal("recovery returned while maintenance was busy")
	case <-time.After(100 * time.Millisecond):
	}
	if job, err := fixture.Store.Job(first.ID); err != nil || job.Finished() {
		t.Fatalf("live job was interrupted: %+v, %v", job, err)
	}
	close(fixture.Engine.Block)
	if job := fixture.WaitJob(t, first.ID); job.Status != state.JobSucceeded {
		t.Fatalf("first job = %+v", job)
	}
	select {
	case <-done:
	case <-ctx.Done():
		t.Fatal("recovery did not retry")
	}
	list, err := fixture.Store.Jobs(1)
	if err != nil || len(list) != 1 || list[0].Requester != "supervisor" {
		t.Fatalf("recovery jobs = %+v, %v", list, err)
	}
	if job := fixture.WaitJob(t, list[0].ID); job.Status != state.JobSucceeded {
		t.Fatalf("recovery job = %+v", job)
	}
}

func TestRecoverRetriesFailedApply(t *testing.T) {
	t.Parallel()
	fixture := supervisortest.New(t)
	fixture.Engine.ApplyErrors = []error{errors.New("registry temporarily unavailable"), nil}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	fixture.Supervisor.Recover(ctx)
	if ctx.Err() != nil {
		t.Fatal("recovery did not succeed before the deadline")
	}
	list, err := fixture.Store.Jobs(2)
	if err != nil || len(list) != 2 || list[0].Status != state.JobSucceeded || list[1].Status != state.JobFailed || list[1].Error == nil || list[1].Error.Code != "apply_failed" {
		t.Fatalf("recovery jobs = %+v, %v", list, err)
	}
	if pointers, err := fixture.Store.Pointers(); err != nil || pointers.KnownGood != 1 {
		t.Fatalf("pointers = %+v, %v", pointers, err)
	}
}

func TestRecoverDoesNotRetryOwnershipConflict(t *testing.T) {
	t.Parallel()
	fixture := supervisortest.New(t)
	fixture.Engine.Foreign = []string{"foreign-container"}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	fixture.Supervisor.Recover(ctx)
	if ctx.Err() != nil {
		t.Fatal("recovery kept retrying a permanent ownership conflict")
	}
	list, err := fixture.Store.Jobs(2)
	if err != nil || len(list) != 1 || list[0].Error == nil || list[0].Error.Code != "project_conflict" {
		t.Fatalf("recovery jobs = %+v, %v", list, err)
	}
	if slices.Contains(fixture.Engine.CallList(), "apply") {
		t.Fatal("recovery changed a foreign project")
	}
}

func TestRecoveryRetryRespectsOperatorStop(t *testing.T) {
	t.Parallel()
	fixture := supervisortest.New(t)
	fixture.Engine.ApplyErrors = []error{errors.New("registry temporarily unavailable"), nil}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	done := make(chan struct{})
	go func() {
		defer close(done)
		fixture.Supervisor.Recover(ctx)
	}()
	defer func() { cancel(); <-done }()
	for {
		list, err := fixture.Store.Jobs(1)
		if err != nil {
			t.Fatal(err)
		}
		if len(list) == 1 && list[0].Status == state.JobFailed {
			break
		}
		select {
		case <-ctx.Done():
			t.Fatal("first recovery job did not fail")
		case <-time.After(10 * time.Millisecond):
		}
	}
	job, err := fixture.Supervisor.ServiceAction(supervisor.JobStop, supervisor.Local("test"), nil)
	if err != nil {
		t.Fatal(err)
	}
	if job = fixture.WaitJob(t, job.ID); job.Status != state.JobSucceeded {
		t.Fatalf("stop job = %+v", job)
	}
	select {
	case <-done:
	case <-ctx.Done():
		t.Fatal("recovery did not stop after operator intervention")
	}
	if calls := fixture.Engine.CallList(); !slices.Equal(calls, []string{"apply", "stop "}) {
		t.Fatalf("recovery overrode the stop: %v", calls)
	}
}
