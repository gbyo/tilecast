package supervisor_test

import (
	"encoding/json"
	"sync"
	"testing"

	"github.com/tilecast/tilecast/apps/supervisor/internal/restic"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

const (
	passwordA = "repository A password, kept by the Owner"
	passwordB = "repository B password, kept by the Owner"
)

func localChange(root, directory, password string) supervisor.OffsiteChange {
	return supervisor.OffsiteChange{
		Destination: restic.Destination{Type: restic.BackendLocal, Local: &restic.Local{Root: root, Directory: directory}},
		Retention:   supervisor.DefaultRetention,
		Password:    supervisor.CredentialReplace,
		NewPassword: password,
	}
}

func requireDestination(t *testing.T, h *recoveryHarness, directory, password string) {
	t.Helper()
	var config supervisor.OffsiteConfig
	if err := h.Store.Record(state.RecordBackupDestination, &config); err != nil || config.Destination.Local == nil || config.Destination.Local.Directory != directory {
		t.Fatalf("destination = %+v, %v; want directory %s", config.Destination.Local, err, directory)
	}
	if stored, err := h.Secrets.Read(secrets.ResticPassword); err != nil || string(stored) != password {
		t.Fatalf("the stored password does not belong to %s: %v", directory, err)
	}
	if h.Secrets.Exists(secrets.OffsiteTransaction) {
		t.Fatal("the destination change record was not removed")
	}
}

func configureDestination(t *testing.T, h *recoveryHarness, change supervisor.OffsiteChange) state.Job {
	t.Helper()
	job, err := h.Supervisor.ConfigureOffsite(supervisor.Local("test"), change)
	if err != nil {
		t.Fatal(err)
	}
	return job
}

// A crash after the new credentials replace the old ones and before the
// new destination is stored must not leave the old destination with the
// new credentials.
func TestInterruptedDestinationChangeRestoresCredentials(t *testing.T) {
	h := newRecoveryHarness(t)
	root := t.TempDir()
	if err := h.Store.PutRecord(state.RecordBackupRoots, []string{root}); err != nil {
		t.Fatal(err)
	}
	if job := h.WaitJob(t, configureDestination(t, h, localChange(root, "repo-a", passwordA)).ID); job.Status != state.JobSucceeded {
		t.Fatalf("configure A = %+v", job.Error)
	}
	requireDestination(t, h, "repo-a", passwordA)

	entered, gate := make(chan struct{}), make(chan struct{})
	var once sync.Once
	h.restic.OnRepositoryID = func() {
		once.Do(func() { close(entered) })
		<-gate
	}
	configureDestination(t, h, localChange(root, "repo-b", passwordB))
	<-entered
	if stored, _ := h.Secrets.Read(secrets.ResticPassword); string(stored) != passwordB {
		t.Fatal("the test did not stop after the credentials were replaced")
	}
	// The process dies while it opens repository B.
	restarted := &recoveryHarness{Fixture: h.Fixture.Restart(t), maint: h.maint, restic: h.restic}
	close(gate)
	if err := restarted.Supervisor.RecoverOffsite(); err != nil {
		t.Fatal(err)
	}
	requireDestination(t, restarted, "repo-a", passwordA)
}

// After the commit decision, recovery stores the new destination and keeps
// the new credentials.
func TestCommittedDestinationChangeRollsForward(t *testing.T) {
	h := newRecoveryHarness(t)
	root := t.TempDir()
	if err := h.Store.PutRecord(state.RecordBackupRoots, []string{root}); err != nil {
		t.Fatal(err)
	}
	if job := h.WaitJob(t, configureDestination(t, h, localChange(root, "repo-a", passwordA)).ID); job.Status != state.JobSucceeded {
		t.Fatalf("configure A = %+v", job.Error)
	}
	candidate := supervisor.OffsiteConfig{Destination: localChange(root, "repo-b", passwordB).Destination, Retention: supervisor.DefaultRetention, RepositoryID: "b"}
	record, _ := json.Marshal(map[string]any{
		"id": "job", "kind": "offsite", "phase": "commit", "decision": "commit",
		"previous":  map[string][]byte{secrets.ResticPassword: []byte(passwordA)},
		"candidate": candidate,
	})
	if err := h.Secrets.Put(secrets.OffsiteTransaction, record); err != nil {
		t.Fatal(err)
	}
	if err := h.Secrets.Replace(secrets.ResticPassword, []byte(passwordB)); err != nil {
		t.Fatal(err)
	}
	// A pending change blocks replication until it is resolved.
	if _, err := h.Supervisor.Replicate(supervisor.Local("test"), restoredArchive); err == nil {
		if job := h.WaitJob(t, mustLatestJob(t, h).ID); job.Status == state.JobSucceeded {
			t.Fatal("replication ran while a destination change was pending")
		}
	}
	if err := h.Supervisor.RecoverOffsite(); err != nil {
		t.Fatal(err)
	}
	requireDestination(t, h, "repo-b", passwordB)
}

func mustLatestJob(t *testing.T, h *recoveryHarness) state.Job {
	t.Helper()
	jobs, err := h.Store.Jobs(1)
	if err != nil || len(jobs) == 0 {
		t.Fatalf("jobs = %v, %v", jobs, err)
	}
	return jobs[0]
}
