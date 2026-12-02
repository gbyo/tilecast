package state

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	bolt "go.etcd.io/bbolt"
)

// desired is a schema 1 state, as Phases 1 to 3 stored it.
func desired() deployment.DesiredState {
	return deployment.DesiredState{
		SchemaVersion: 1,
		ProjectName:   "tilecast",
		Channel:       deployment.ChannelStable,
		ServerVersion: "0.27.0",
		Images: deployment.Images{
			Server:   "ghcr.io/gbyo/tilecast-server:0.27.0@sha256:" + strings.Repeat("a", 64),
			Postgres: "docker.io/library/postgres:17-alpine@sha256:" + strings.Repeat("b", 64),
		},
		PublicURL: "http://127.0.0.1:8080",
		Bindings:  []deployment.Binding{{Address: "127.0.0.1", Port: 8080}},
	}
}

func open(t *testing.T, path string) *Store {
	t.Helper()
	store, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	return store
}

func TestGenerationsSurviveReopen(t *testing.T) {
	path := filepath.Join(t.TempDir(), "supervisor.db")
	store := open(t, path)
	if _, err := store.PutDesired(desired(), "first"); !errors.Is(err, ErrNotInitialized) {
		t.Fatalf("PutDesired before Initialize = %v", err)
	}
	first, created, err := store.Initialize("managed")
	if err != nil || !created {
		t.Fatalf("Initialize = %v, %v", created, err)
	}
	again, created, err := store.Initialize("managed")
	if err != nil || created || again.ID != first.ID {
		t.Fatal("Initialize is not idempotent")
	}
	one, err := store.PutDesired(desired(), "first")
	if err != nil {
		t.Fatal(err)
	}
	next := desired()
	next.ServerVersion = "0.28.0"
	two, err := store.PutDesired(next, "update")
	if err != nil {
		t.Fatal(err)
	}
	if one.Number != 1 || two.Number != 2 {
		t.Fatalf("generations = %d, %d", one.Number, two.Number)
	}
	if err := store.MarkApplied(one.Number, true); err != nil {
		t.Fatal(err)
	}
	if err := store.MarkApplied(two.Number, false); err != nil {
		t.Fatal(err)
	}
	if err := store.MarkApplied(99, true); !errors.Is(err, ErrNotFound) {
		t.Fatalf("MarkApplied(missing) = %v", err)
	}
	store.Close()

	store = open(t, path)
	defer store.Close()
	pointers, err := store.Pointers()
	if err != nil {
		t.Fatal(err)
	}
	if pointers != (Pointers{Desired: 2, Applied: 2, KnownGood: 1}) {
		t.Fatalf("pointers = %+v", pointers)
	}
	current, err := store.Desired()
	if err != nil || current.Desired.ServerVersion != "0.28.0" {
		t.Fatalf("Desired = %+v, %v", current, err)
	}
}

func TestPutDesiredRejectsInvalidState(t *testing.T) {
	store := open(t, filepath.Join(t.TempDir(), "supervisor.db"))
	defer store.Close()
	if _, _, err := store.Initialize("managed"); err != nil {
		t.Fatal(err)
	}
	invalid := desired()
	invalid.Images.Server = "ghcr.io/gbyo/tilecast-server:stable"
	if _, err := store.PutDesired(invalid, "bad"); !errors.Is(err, deployment.ErrInvalid) {
		t.Fatalf("PutDesired = %v", err)
	}
	if _, err := store.Desired(); !errors.Is(err, ErrNotFound) {
		t.Fatal("an invalid state became desired")
	}
}

func TestInterruptUnfinishedAfterCrash(t *testing.T) {
	path := filepath.Join(t.TempDir(), "supervisor.db")
	store := open(t, path)
	running, err := store.CreateJob(Job{Kind: "reconcile"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.UpdateJob(running.ID, func(j *Job) {
		j.Status = JobRunning
		j.Phase = "apply"
		j.Checkpoints = append(j.Checkpoints, Checkpoint{Name: "rendered"})
	}); err != nil {
		t.Fatal(err)
	}
	done, _ := store.CreateJob(Job{Kind: "restart"})
	if _, err := store.UpdateJob(done.ID, func(j *Job) { j.Status = JobSucceeded }); err != nil {
		t.Fatal(err)
	}
	// Simulate an abrupt stop: the file is closed without finishing the job.
	store.Close()

	store = open(t, path)
	defer store.Close()
	interrupted, err := store.InterruptUnfinished()
	if err != nil {
		t.Fatal(err)
	}
	if len(interrupted) != 1 || interrupted[0].ID != running.ID {
		t.Fatalf("interrupted = %+v", interrupted)
	}
	job, _ := store.Job(running.ID)
	if job.Status != JobInterrupted || job.FinishedAt == nil || !job.Reached("rendered") || job.Phase != "apply" {
		t.Fatalf("job after recovery = %+v", job)
	}
	finished, _ := store.Job(done.ID)
	if finished.Status != JobSucceeded {
		t.Fatal("a finished job changed during recovery")
	}
}

func TestJobsArePrunedAndOrdered(t *testing.T) {
	store := open(t, filepath.Join(t.TempDir(), "supervisor.db"))
	defer store.Close()
	var last Job
	for i := 0; i < maxJobs+25; i++ {
		job, err := store.CreateJob(Job{Kind: "restart"})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := store.UpdateJob(job.ID, func(j *Job) { j.Status = JobSucceeded }); err != nil {
			t.Fatal(err)
		}
		last = job
	}
	list, err := store.Jobs(0)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) > maxJobs+1 {
		t.Fatalf("kept %d jobs", len(list))
	}
	if list[0].ID != last.ID {
		t.Fatal("jobs are not newest first")
	}
}

func TestNewerSchemaIsRefused(t *testing.T) {
	path := filepath.Join(t.TempDir(), "supervisor.db")
	store := open(t, path)
	if err := store.db.Update(func(tx *bolt.Tx) error {
		return tx.Bucket(bucketMeta).Put(keySchema, encodeUint(SchemaVersion+1))
	}); err != nil {
		t.Fatal(err)
	}
	store.Close()
	if _, err := Open(path); !errors.Is(err, ErrSchema) {
		t.Fatalf("Open = %v, want ErrSchema", err)
	}
}

func TestStateFileIsExclusive(t *testing.T) {
	path := filepath.Join(t.TempDir(), "supervisor.db")
	store := open(t, path)
	defer store.Close()
	if second, err := Open(path); err == nil {
		second.Close()
		t.Fatal("a second Supervisor opened the same state file")
	}
}

func TestIssuesKeepFirstDetection(t *testing.T) {
	store := open(t, filepath.Join(t.TempDir(), "supervisor.db"))
	defer store.Close()
	now := time.Date(2026, time.January, 1, 0, 0, 0, 0, time.UTC)
	store.now = func() time.Time { return now }
	first, err := store.RecordIssue("docker-unavailable")
	if err != nil {
		t.Fatal(err)
	}
	now = now.Add(time.Minute)
	second, err := store.RecordIssue("docker-unavailable")
	if err != nil || !first.Equal(second) {
		t.Fatal("detection time moved")
	}
	if err := store.ClearIssues(nil); err != nil {
		t.Fatal(err)
	}
	now = now.Add(time.Minute)
	third, err := store.RecordIssue("docker-unavailable")
	if err != nil || third.Equal(first) || !third.Equal(now) {
		t.Fatal("cleared issue kept its time")
	}
}

func TestPutDesiredAtRefusesStaleRevision(t *testing.T) {
	store := open(t, filepath.Join(t.TempDir(), "supervisor.db"))
	if _, _, err := store.Initialize("managed"); err != nil {
		t.Fatal(err)
	}
	first, err := store.PutDesired(desired(), "first")
	if err != nil {
		t.Fatal(err)
	}
	second, err := store.PutDesiredAt(first.Number, desired(), "second")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.PutDesiredAt(first.Number, desired(), "stale"); !errors.Is(err, ErrRevisionConflict) {
		t.Fatalf("stale write = %v", err)
	}
	if desired, _ := store.Desired(); desired.Number != second.Number {
		t.Fatalf("desired = %d, want %d", desired.Number, second.Number)
	}
}

// A schema 1 generation stays readable next to schema 2 generations, and
// the network settings survive a reopen.
func TestSchemaOneAndTwoGenerationsCoexist(t *testing.T) {
	path := filepath.Join(t.TempDir(), "supervisor.db")
	store := open(t, path)
	if _, _, err := store.Initialize("managed"); err != nil {
		t.Fatal(err)
	}
	legacy, err := store.PutDesired(desired(), "phase 3")
	if err != nil {
		t.Fatal(err)
	}
	network := deployment.LegacyNetwork(desired())
	network.Discovery = deployment.Discovery{}
	next := desired().WithNetwork(network)
	upgraded, err := store.PutDesiredAt(legacy.Number, next, "network settings changed")
	if err != nil {
		t.Fatal(err)
	}
	store.Close()
	store = open(t, path)
	defer store.Close()
	old, err := store.Generation(legacy.Number)
	if err != nil || old.Desired.SchemaVersion != 1 || old.Desired.Network != nil {
		t.Fatalf("schema 1 generation = %+v, %v", old.Desired, err)
	}
	current, err := store.Desired()
	if err != nil || current.Number != upgraded.Number || current.Desired.Network == nil || current.Desired.Network.RecoveryPort != 8080 {
		t.Fatalf("schema 2 generation = %+v, %v", current.Desired, err)
	}
}

func TestOutcomeAndTransactionRemovalAreAtomic(t *testing.T) {
	store := open(t, filepath.Join(t.TempDir(), "supervisor.db"))
	defer store.Close()
	if err := store.PutRecord(RecordUpdateTransaction, "pending"); err != nil {
		t.Fatal(err)
	}
	if err := store.PutRecordAndDelete(RecordUpdateHistory, make(chan int), RecordUpdateTransaction); err == nil {
		t.Fatal("an invalid outcome must not remove the transaction")
	}
	var pending string
	if err := store.Record(RecordUpdateTransaction, &pending); err != nil || pending != "pending" {
		t.Fatalf("transaction = %q, %v", pending, err)
	}
	if err := store.PutRecordAndDelete(RecordUpdateHistory, []string{"committed"}, RecordUpdateTransaction); err != nil {
		t.Fatal(err)
	}
	if err := store.Record(RecordUpdateTransaction, &pending); !errors.Is(err, ErrNotFound) {
		t.Fatalf("transaction survived commit: %v", err)
	}
	var history []string
	if err := store.Record(RecordUpdateHistory, &history); err != nil || len(history) != 1 || history[0] != "committed" {
		t.Fatalf("history = %v, %v", history, err)
	}
}
