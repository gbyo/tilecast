package supervisor_test

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor/supervisortest"
)

func runningFixture(t *testing.T) *supervisortest.Fixture {
	t.Helper()
	f := supervisortest.New(t)
	job, err := f.Supervisor.Reconcile(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	if job = f.WaitJob(t, job.ID); job.Status != state.JobSucceeded {
		t.Fatalf("reconcile = %+v", job.Error)
	}
	return f
}

func TestDetachReturnsTheInstallationToContainer(t *testing.T) {
	f := runningFixture(t)
	plan, err := f.Supervisor.PlanDetach(context.Background())
	if err != nil || !plan.Ready {
		t.Fatalf("plan = %+v, %v", plan, err)
	}
	password, _ := f.Secrets.Read(secrets.PostgresPassword)
	if strings.Contains(strings.Join(append(plan.Notes, plan.Variables...), " "), strings.TrimSpace(string(password))) {
		t.Fatal("the plan shows a credential")
	}
	job, err := f.Supervisor.StartDetach(supervisor.Local("test"), supervisor.DetachRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if job = f.WaitJob(t, job.ID); job.Status != state.JobSucceeded {
		t.Fatalf("detach = %+v", job.Error)
	}
	info, err := os.Stat(plan.Directory)
	if err != nil || info.Mode().Perm() != 0o700 {
		t.Fatalf("directory = %v, %v", info, err)
	}
	env, err := os.Stat(filepath.Join(plan.Directory, ".env"))
	if err != nil || env.Mode().Perm() != 0o600 {
		t.Fatalf(".env = %v, %v", env, err)
	}
	content, _ := os.ReadFile(filepath.Join(plan.Directory, ".env"))
	if !strings.Contains(string(content), "POSTGRES_PASSWORD='"+strings.TrimSpace(string(password))+"'") {
		t.Fatal("the environment file does not carry the database password")
	}
	compose, _ := os.ReadFile(filepath.Join(plan.Directory, "compose.yml"))
	if !bytes.Equal(compose, deployment.ContainerCompose) {
		t.Fatal("the Compose file is not the canonical file")
	}
	if installation, _ := f.Store.Installation(); installation.Method != state.MethodDetached {
		t.Fatalf("method = %s", installation.Method)
	}
	if !slices.Contains(f.Engine.CallList(), "down") {
		t.Fatal("the Managed services were not stopped")
	}
	// A detached installation is never reconciled.
	job, err = f.Supervisor.Reconcile(supervisor.Local("test"))
	if err == nil {
		job = f.WaitJob(t, job.ID)
		if job.Error == nil || job.Error.Code != "installation_detached" {
			t.Fatalf("reconcile while detached = %+v", job.Error)
		}
	}
	history, _ := f.Supervisor.RecoveryHistory()
	if len(history) != 1 || history[0].Result != supervisor.ResultCommitted || history[0].PreviousMethod != state.MethodManaged {
		t.Fatalf("history = %+v", history)
	}
}

func TestDetachIsLocalOnly(t *testing.T) {
	f := runningFixture(t)
	_, err := f.Supervisor.StartDetach(supervisor.Origin{Requester: supervisor.RequesterServer, Actor: &state.Actor{ID: "owner"}}, supervisor.DetachRequest{})
	if !errors.Is(err, supervisor.ErrLocalOnly) {
		t.Fatalf("detach from Studio = %v", err)
	}
	if _, err := f.Supervisor.Attach(supervisor.Origin{Requester: supervisor.RequesterServer}); !errors.Is(err, supervisor.ErrLocalOnly) {
		t.Fatalf("attach from Studio = %v", err)
	}
}

func TestFailedDetachStartsTheManagedInstallationAgain(t *testing.T) {
	f := runningFixture(t)
	f.Engine.DownErr = errors.New("engine refused")
	job, err := f.Supervisor.StartDetach(supervisor.Local("test"), supervisor.DetachRequest{})
	if err != nil {
		t.Fatal(err)
	}
	job = f.WaitJob(t, job.ID)
	if job.Status != state.JobFailed || job.Error == nil || !strings.Contains(job.Error.Message, "started again") {
		t.Fatalf("detach = %+v", job.Error)
	}
	plan, _ := f.Supervisor.PlanDetach(context.Background())
	if _, err := os.Stat(filepath.Join(plan.Directory, ".env")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("the credentials file remains after a rollback")
	}
	if installation, _ := f.Store.Installation(); installation.Method != state.MethodManaged {
		t.Fatalf("method = %s", installation.Method)
	}
	if pending, _ := f.Supervisor.PendingDetach(); pending != nil {
		t.Fatalf("pending = %+v", pending)
	}
}

func TestAttachNeedsTheContainerStopped(t *testing.T) {
	f := runningFixture(t)
	maint := supervisortest.NewMaintenance()
	f.Supervisor.SetMaintenance(maint)
	job, _ := f.Supervisor.StartDetach(supervisor.Local("test"), supervisor.DetachRequest{})
	f.WaitJob(t, job.ID)
	f.Engine.Foreign = []string{"tilecast-server-1"}
	job, err := f.Supervisor.Attach(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	if job = f.WaitJob(t, job.ID); job.Error == nil || job.Error.Code != "container_present" {
		t.Fatalf("attach with the Container running = %+v", job.Error)
	}
	f.Engine.Foreign = nil
	job, _ = f.Supervisor.Attach(supervisor.Local("test"))
	if job = f.WaitJob(t, job.ID); job.Status != state.JobSucceeded {
		t.Fatalf("attach = %+v", job.Error)
	}
	if installation, _ := f.Store.Installation(); installation.Method != state.MethodManaged {
		t.Fatalf("method = %s", installation.Method)
	}
	plan, _ := f.Supervisor.PlanDetach(context.Background())
	if _, err := os.Stat(filepath.Join(plan.Directory, ".env")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("the credentials file remains after attach")
	}
	if !plan.Ready {
		t.Fatalf("second detach blocked: %v", plan.Blockers)
	}
	job, _ = f.Supervisor.StartDetach(supervisor.Local("test"), supervisor.DetachRequest{})
	if job = f.WaitJob(t, job.ID); job.Status != state.JobSucceeded {
		t.Fatalf("second detach = %+v", job.Error)
	}
	maint.Schema = 101
	job, _ = f.Supervisor.Attach(supervisor.Local("test"))
	if job = f.WaitJob(t, job.ID); job.Error == nil || job.Error.Code != "attach_incompatible" {
		t.Fatalf("newer database attach = %+v", job.Error)
	}
	if installation, _ := f.Store.Installation(); installation.Method != state.MethodDetached {
		t.Fatalf("method = %s", installation.Method)
	}
}
