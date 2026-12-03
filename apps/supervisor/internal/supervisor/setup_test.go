package supervisor_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/setupcode"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor/supervisortest"
)

func TestReconcileCreatesMissingPhaseOneSetupDocument(t *testing.T) {
	fixture := supervisortest.New(t)
	if err := os.Remove(filepath.Join(filepath.Dir(fixture.StateDir), "secrets", secrets.SetupCode)); err != nil {
		t.Fatal(err)
	}

	values := make(map[string][]byte)
	for _, name := range []string{secrets.PostgresPassword, secrets.PresentationNetworkKey} {
		value, err := fixture.Secrets.Read(name)
		if err != nil {
			t.Fatal(err)
		}
		values[name] = value
	}
	for range 2 {
		job, err := fixture.Supervisor.Reconcile(supervisor.Local("test"))
		if err != nil {
			t.Fatal(err)
		}
		result := fixture.WaitJob(t, job.ID)
		if result.Status != state.JobSucceeded {
			t.Fatalf("reconcile: %+v", result.Error)
		}
		stored, err := fixture.Secrets.Read(secrets.SetupCode)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := setupcode.Parse(stored); err != nil {
			t.Fatal(err)
		}
		if initial, exists := values[secrets.SetupCode]; exists && !bytes.Equal(initial, stored) {
			t.Fatal("a repeat reconcile replaced the setup document")
		}
		values[secrets.SetupCode] = stored
	}
	for name, initial := range values {
		value, err := fixture.Secrets.Read(name)
		if err != nil || !bytes.Equal(initial, value) {
			t.Fatalf("secret %s was not preserved: %v", name, err)
		}
	}
}

func TestIssueSetupCodeReplacesTheCodeAndRecreatesTheServer(t *testing.T) {
	fixture := supervisortest.New(t)
	first, err := fixture.Supervisor.Reconcile(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	fixture.WaitJob(t, first.ID)

	issued, err := fixture.Supervisor.IssueSetupCode(context.Background(), "uid 0")
	if err != nil {
		t.Fatal(err)
	}
	job := fixture.WaitJob(t, issued.Job.ID)
	if job.Status != state.JobSucceeded || job.Kind != supervisor.JobSetupCode || !job.Reached("setup-code-stored") || !job.Reached(supervisor.CheckpointCommitted) {
		t.Fatalf("job = %+v", job)
	}
	stored, err := fixture.Secrets.Read(secrets.SetupCode)
	if err != nil {
		t.Fatal(err)
	}
	document, err := setupcode.Parse(stored)
	if err != nil {
		t.Fatal(err)
	}
	if document.SHA256 != setupcode.Hash(issued.Code) || document.SHA256 == setupcode.Hash(fixture.SetupCode) {
		t.Fatal("the stored hash does not belong to the new code")
	}
	// The new code reaches the Server through a changed label, so Compose
	// recreates the container with the new secret file.
	projects := fixture.Engine.Projects
	before := projects[0].Services[deployment.ServiceServer].Labels[deployment.SetupCodeLabel]
	after := projects[len(projects)-1].Services[deployment.ServiceServer].Labels[deployment.SetupCodeLabel]
	if before == "" || before == after {
		t.Fatalf("setup code label %q -> %q", before, after)
	}
	// The plaintext appears nowhere in durable state.
	recorded, _ := fixture.Store.Job(job.ID)
	encoded, _ := json.Marshal(recorded)
	if strings.Contains(string(encoded), issued.Code) || strings.Contains(string(stored), issued.Code) {
		t.Fatal("the setup code was stored")
	}
}

func TestIssueSetupCodeAfterSetupIsRefused(t *testing.T) {
	fixture := supervisortest.New(t)
	fixture.Supervisor.SetSetupStateProbe(func(context.Context, string) (bool, error) { return false, nil })
	before, _ := fixture.Secrets.Read(secrets.SetupCode)
	if _, err := fixture.Supervisor.IssueSetupCode(context.Background(), "uid 0"); !errors.Is(err, supervisor.ErrSetupComplete) {
		t.Fatalf("err = %v", err)
	}
	after, _ := fixture.Secrets.Read(secrets.SetupCode)
	if string(before) != string(after) {
		t.Fatal("the setup code changed")
	}
	// An unreachable Server does not block a new code.
	fixture.Supervisor.SetSetupStateProbe(func(context.Context, string) (bool, error) { return false, errors.New("refused") })
	issued, err := fixture.Supervisor.IssueSetupCode(context.Background(), "uid 0")
	if err != nil {
		t.Fatal(err)
	}
	fixture.WaitJob(t, issued.Job.ID)
}

// A busy Supervisor refuses the request before it touches the secret, so
// the code the administrator already has keeps working.
func TestIssueSetupCodeWhileBusyKeepsTheOldCode(t *testing.T) {
	fixture := supervisortest.New(t)
	fixture.Engine.Block = make(chan struct{})
	running, err := fixture.Supervisor.Reconcile(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	before, _ := fixture.Secrets.Read(secrets.SetupCode)
	if _, err := fixture.Supervisor.IssueSetupCode(context.Background(), "uid 0"); !errors.Is(err, jobs.ErrBusy) {
		t.Fatalf("err = %v", err)
	}
	close(fixture.Engine.Block)
	fixture.WaitJob(t, running.ID)
	after, _ := fixture.Secrets.Read(secrets.SetupCode)
	if string(before) != string(after) {
		t.Fatal("a refused request replaced the setup code")
	}
	if !slices.Contains(fixture.Engine.CallList(), "apply") {
		t.Fatal("reconcile did not run")
	}
}

func TestUnverifiedReleaseIsReported(t *testing.T) {
	fixture := supervisortest.New(t)
	desired := supervisortest.Desired()
	desired.Release = deployment.ReleaseRecord{}
	if _, err := fixture.Store.PutDesired(desired, "development"); err != nil {
		t.Fatal(err)
	}
	status := fixture.Supervisor.Status(context.Background())
	found := false
	for _, issue := range status.Issues {
		found = found || issue.Key == "release-unverified"
	}
	if !found {
		t.Fatalf("issues = %+v", status.Issues)
	}
}
