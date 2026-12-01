package supervisor_test

import (
	"errors"
	"testing"

	"github.com/compose-spec/compose-go/v2/types"
	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor/supervisortest"
)

func emailChange(t *testing.T, fixture *supervisortest.Fixture, host string, password supervisor.PasswordAction, value string) supervisor.EmailChange {
	t.Helper()
	view, err := fixture.Supervisor.Email()
	if err != nil {
		t.Fatal(err)
	}
	return supervisor.EmailChange{
		Revision: view.Revision,
		Email:    &deployment.EmailSettings{Host: host, Port: 587, Username: "signage", TLS: deployment.EmailTLSStartTLS},
		Password: password, NewPassword: value,
	}
}

func TestEmailChangeStoresSecretAndGeneration(t *testing.T) {
	fixture := supervisortest.New(t)
	origin := supervisor.Origin{Requester: supervisor.RequesterServer, Actor: &state.Actor{Kind: "studio-user", ID: "0193b6b2-7c8d-7e4f-9a1b-2c3d4e5f6a7b", AssertedBy: supervisor.RequesterServer}}
	job, err := fixture.Supervisor.UpdateEmail(origin, emailChange(t, fixture, "smtp.example.org", supervisor.PasswordReplace, "first password"))
	if err != nil {
		t.Fatal(err)
	}
	if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobSucceeded || !finished.Reached(supervisor.CheckpointGenerationSet) {
		t.Fatalf("job = %+v", finished)
	}
	view, _ := fixture.Supervisor.Email()
	if view.Email == nil || view.Email.Host != "smtp.example.org" || !view.Email.PasswordSet {
		t.Fatalf("email = %+v", view.Email)
	}
	// Keeping the password leaves the secret alone.
	job, err = fixture.Supervisor.UpdateEmail(origin, emailChange(t, fixture, "smtp2.example.org", supervisor.PasswordKeep, ""))
	if err != nil {
		t.Fatal(err)
	}
	fixture.WaitJob(t, job.ID)
	if stored, _ := fixture.Secrets.Read(secrets.SMTPPassword); string(stored) != "first password" {
		t.Fatalf("password = %q", stored)
	}
	// Turning email off removes the password.
	view, _ = fixture.Supervisor.Email()
	job, err = fixture.Supervisor.UpdateEmail(origin, supervisor.EmailChange{Revision: view.Revision, Password: supervisor.PasswordKeep})
	if err != nil {
		t.Fatal(err)
	}
	fixture.WaitJob(t, job.ID)
	if fixture.Secrets.Exists(secrets.SMTPPassword) {
		t.Fatal("the mail password survived turning email off")
	}
	if view, _ := fixture.Supervisor.Email(); view.Email != nil {
		t.Fatalf("email = %+v", view.Email)
	}
}

func TestEmailChangeRefusesStaleRevisionAndInvalidInput(t *testing.T) {
	fixture := supervisortest.New(t)
	change := emailChange(t, fixture, "smtp.example.org", supervisor.PasswordKeep, "")
	change.Revision--
	if _, err := fixture.Supervisor.UpdateEmail(supervisor.Local("test"), change); !errors.Is(err, supervisor.ErrRevisionConflict) {
		t.Fatalf("stale = %v", err)
	}
	for name, change := range map[string]supervisor.EmailChange{
		"value with keep":     emailChange(t, fixture, "smtp.example.org", supervisor.PasswordKeep, "x"),
		"unknown action":      emailChange(t, fixture, "smtp.example.org", "show", ""),
		"multi-line password": emailChange(t, fixture, "smtp.example.org", supervisor.PasswordReplace, "a\nb"),
		"injected host":       emailChange(t, fixture, "smtp.example.org\nTILECAST_ENV=development", supervisor.PasswordKeep, ""),
	} {
		if _, err := fixture.Supervisor.UpdateEmail(supervisor.Local("test"), change); !errors.Is(err, deployment.ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if calls := fixture.Engine.CallList(); len(calls) != 0 {
		t.Fatalf("engine calls = %v", calls)
	}
}

// A change after which Tilecast does not become ready is rolled back: the
// previous password and the previous settings are restored and applied.
func TestEmailChangeRollsBackWhenTheServerFails(t *testing.T) {
	fixture := supervisortest.New(t)
	first, err := fixture.Supervisor.UpdateEmail(supervisor.Local("test"), emailChange(t, fixture, "good.example.org", supervisor.PasswordReplace, "good password"))
	if err != nil {
		t.Fatal(err)
	}
	fixture.WaitJob(t, first.ID)
	fixture.Engine.ApplyHook = func(project *types.Project) error {
		if host := project.Services["server"].Environment["TILECAST_SMTP_HOST"]; host != nil && *host == "bad.example.org" {
			return errors.New("server exited")
		}
		return nil
	}
	job, err := fixture.Supervisor.UpdateEmail(supervisor.Local("test"), emailChange(t, fixture, "bad.example.org", supervisor.PasswordReplace, "bad password"))
	if err != nil {
		t.Fatal(err)
	}
	finished := fixture.WaitJob(t, job.ID)
	if finished.Status != state.JobFailed || finished.Error == nil || finished.Error.Code != "change_rolled_back" || !finished.Reached(supervisor.CheckpointRolledBack) {
		t.Fatalf("job = %+v", finished)
	}
	if stored, _ := fixture.Secrets.Read(secrets.SMTPPassword); string(stored) != "good password" {
		t.Fatalf("password after rollback = %q", stored)
	}
	view, _ := fixture.Supervisor.Email()
	if view.Email == nil || view.Email.Host != "good.example.org" {
		t.Fatalf("email after rollback = %+v", view.Email)
	}
	pointers, _ := fixture.Store.Pointers()
	if pointers.KnownGood != pointers.Desired {
		t.Fatalf("pointers after rollback = %+v", pointers)
	}
}

func TestRotateServerCredential(t *testing.T) {
	fixture := supervisortest.New(t)
	job, err := fixture.Supervisor.Reconcile(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	fixture.WaitJob(t, job.ID)
	before, _ := fixture.Secrets.Read(secrets.ServerCredential)
	firstLabel := fixture.Engine.Projects[0].Services["server"].Labels[deployment.ServerSecretsLabel]
	job, err = fixture.Supervisor.RotateServerCredential(supervisor.Local("local uid 0 pid 1"))
	if err != nil {
		t.Fatal(err)
	}
	if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobSucceeded {
		t.Fatalf("job = %+v", finished)
	}
	after, _ := fixture.Secrets.Read(secrets.ServerCredential)
	if string(before) == string(after) || len(after) != 64 {
		t.Fatal("the credential did not change")
	}
	projects := fixture.Engine.Projects
	if label := projects[len(projects)-1].Services["server"].Labels[deployment.ServerSecretsLabel]; label == firstLabel {
		t.Fatal("the Server would not be recreated with the new credential")
	}
}
