package supervisor_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/release"
	"github.com/tilecast/tilecast/apps/supervisor/internal/restic"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/selfupdate"
	"github.com/tilecast/tilecast/apps/supervisor/internal/setupcode"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor/supervisortest"
)

// An installation from before the setup code, or a restart that ran without
// init, has no setup code document. Rendering creates one instead of failing.
func TestReconcileCreatesAMissingSetupCode(t *testing.T) {
	fixture := supervisortest.New(t)
	if err := os.Remove(filepath.Join(filepath.Dir(fixture.StateDir), "secrets", secrets.SetupCode)); err != nil {
		t.Fatal(err)
	}
	job, err := fixture.Supervisor.Reconcile(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	if job = fixture.WaitJob(t, job.ID); job.Status != state.JobSucceeded {
		t.Fatalf("reconcile = %+v", job.Error)
	}
	document, err := fixture.Secrets.Read(secrets.SetupCode)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := setupcode.Parse(document); err != nil {
		t.Fatal(err)
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

type packageHost struct{}

func (packageHost) Run(_ context.Context, _ string, args ...string) ([]byte, error) {
	file := filepath.Base(args[len(args)-1])
	version := strings.Split(file, "_")[1]
	return []byte("tilecast-supervisor\t" + version + "\tamd64\n"), nil
}

func (packageHost) Healthy(context.Context) (string, int, error) { return "", 0, errors.New("unused") }

// An executor that refuses the request writes its result while the
// Supervisor still runs. The job imports it instead of waiting for the
// handoff timeout.
func TestSupervisorUpdateImportsAnEarlyExecutorRefusal(t *testing.T) {
	previousVersion := supervisor.Version
	supervisor.Version = "0.27.0"
	t.Cleanup(func() { supervisor.Version = previousVersion })

	h := newUpdateHarness(t)
	bodies := map[string][]byte{}
	inventory := func(version string) (string, selfupdate.Package) {
		body := []byte("package " + version)
		sum := sha256.Sum256(body)
		url := "https://example.invalid/" + selfupdate.FileName(version, "amd64")
		bodies[url] = body
		return url, selfupdate.Package{SHA256: hex.EncodeToString(sum[:]), SizeBytes: int64(len(body))}
	}
	candidate := supervisortest.CandidateInventory()
	url, pkg := inventory("0.28.0")
	candidate.Supervisor.Packages[0].URL, candidate.Supervisor.Packages[0].SHA256, candidate.Supervisor.Packages[0].SizeBytes = url, pkg.SHA256, pkg.SizeBytes
	current := supervisortest.CandidateInventory()
	current.Version = "0.27.0"
	url, pkg = inventory("0.27.0")
	current.Supervisor.Packages[0].URL, current.Supervisor.Packages[0].SHA256, current.Supervisor.Packages[0].SizeBytes = url, pkg.SHA256, pkg.SizeBytes
	h.releases.Offered = candidate
	h.releases.Listed = map[string]release.Inventory{"0.27.0": current}

	h.Supervisor.SetPackageClient(&http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		body, ok := bodies[r.URL.String()]
		if !ok {
			return &http.Response{StatusCode: http.StatusNotFound, Body: io.NopCloser(bytes.NewReader(nil))}, nil
		}
		return &http.Response{StatusCode: http.StatusOK, ContentLength: int64(len(body)), Body: io.NopCloser(bytes.NewReader(body))}, nil
	})})
	h.Supervisor.SetPackageHost(packageHost{})
	h.Supervisor.SetExecutorPollInterval(10 * time.Millisecond)
	dir := selfupdate.Dir(filepath.Join(filepath.Dir(h.StateDir), "packages"))
	h.Supervisor.SetExecutorStarter(func(context.Context) error {
		request, err := dir.ReadRequest()
		if err != nil || request == nil {
			return fmt.Errorf("no request: %v", err)
		}
		return dir.WriteResult(selfupdate.Result{
			ID: request.ID, JobID: request.JobID, From: request.Previous.Version, To: request.Candidate.Version,
			Result: selfupdate.ResultRolledBack, Code: "package_invalid", Message: "The executor refused the package", FinishedAt: time.Now().UTC(),
		})
	})

	started, err := h.Supervisor.StartSupervisorUpdate(supervisor.Local("test"), "0.28.0")
	if err != nil {
		t.Fatal(err)
	}
	job := h.WaitJob(t, started.ID)
	if job.Status != state.JobFailed || job.Error == nil || job.Error.Code != "package_invalid" {
		t.Fatalf("job = %+v, error = %+v", job, job.Error)
	}
	if result, _ := dir.ReadResult(); result != nil {
		t.Fatal("the imported result was not removed")
	}
	if last := h.Supervisor.SupervisorUpdate().Last; last == nil || last.Code != "package_invalid" {
		t.Fatalf("last = %+v", last)
	}
}

// A failed restore whose rollback did not complete leaves the Server
// stopped. A failed restore that reports the previous state intact
// restarts it.
func TestFailedRestoreStartsTheServerOnlyWhenThePreviousStateIsIntact(t *testing.T) {
	const archive = "tilecast-backup-20261201T000000Z.tar"
	for _, tc := range []struct {
		code     string
		wantCode string
		starts   bool
	}{
		{"restore_failed", "restore_failed", true},
		{"unreadable_secrets", "unreadable_secrets", true},
		{"restore_rollback_failed", "restore_state_unknown", false},
		{"maintenance_failed", "restore_state_unknown", false},
	} {
		t.Run(tc.code, func(t *testing.T) {
			h := newUpdateHarness(t)
			h.maint.Volume[archive] = []byte("archive schema=100")
			h.maint.SetFailure("restore apply", tc.code)
			applies := func() (n int) {
				for _, call := range h.Engine.CallList() {
					if call == "apply" {
						n++
					}
				}
				return n
			}
			before := applies()
			job, err := h.Supervisor.RestoreLocalArchive(supervisor.Local("test"), archive)
			if err != nil {
				t.Fatal(err)
			}
			job = h.WaitJob(t, job.ID)
			if job.Status != state.JobFailed || job.Error == nil || job.Error.Code != tc.wantCode {
				t.Fatalf("job = %+v, error = %+v", job.Status, job.Error)
			}
			if started := applies() > before; started != tc.starts {
				t.Fatalf("Server started = %v, want %v", started, tc.starts)
			}
			_, recordErr := h.Store.RawRecord(state.RecordLocalRestore)
			if tc.starts {
				if !errors.Is(recordErr, state.ErrNotFound) {
					t.Fatalf("completed rollback left a restore record: %v", recordErr)
				}
				return
			}
			if recordErr != nil {
				t.Fatalf("unknown outcome not recorded: %v", recordErr)
			}
			h.Fixture = h.Fixture.Restart(t)
			h.wire()
			h.maint.SetFailure("maintenance recover-restore", "restore_recovery_failed")
			// Startup uses the same reconcile job as repair.
			before = applies()
			h.Supervisor.Recover(context.Background())
			if applies() != before {
				t.Fatal("startup started Server without successful recovery")
			}
			if _, err := h.Store.RawRecord(state.RecordLocalRestore); err != nil {
				t.Fatalf("failed recovery lost its record: %v", err)
			}
			h.maint.SetFailure("maintenance recover-restore", "")
			job, err = h.Supervisor.Reconcile(supervisor.Local("test"))
			if err != nil {
				t.Fatal(err)
			}
			if job = h.WaitJob(t, job.ID); job.Status != state.JobSucceeded {
				t.Fatalf("repair failed: %+v", job.Error)
			}
			if applies() == before {
				t.Fatal("repair did not start the recovered Server")
			}
			if _, err = h.Store.RawRecord(state.RecordLocalRestore); !errors.Is(err, state.ErrNotFound) {
				t.Fatalf("successful recovery left a record: %v", err)
			}
		})
	}
}

func offsiteChange(root, password string) supervisor.OffsiteChange {
	return supervisor.OffsiteChange{
		Destination: restic.Destination{Type: restic.BackendLocal, Local: &restic.Local{Root: root, Directory: "repo"}},
		Retention:   supervisor.DefaultRetention,
		Password:    supervisor.CredentialReplace, NewPassword: password,
	}
}

func offsiteFixture(t *testing.T) (*supervisortest.Fixture, string) {
	t.Helper()
	fixture := supervisortest.New(t)
	fixture.Supervisor.SetRestic(supervisortest.NewRestic())
	root := t.TempDir()
	if _, err := fixture.Supervisor.ApproveRoot(root); err != nil {
		t.Skipf("the test directory cannot be an approved root: %v", err)
	}
	return fixture, root
}

// A staged off-site snapshot is copied under its partial name and becomes
// an archive only after the Server verified it. A copy that does not verify
// leaves the local archive of the same name unchanged; one that verifies is
// registered, so Studio can restore it without a second verification.
func TestStagedSnapshotIsFinalizedAndRegisteredOnlyAfterVerification(t *testing.T) {
	const archive = "tilecast-backup-20261201T000000Z.tar"
	h := newUpdateHarness(t)
	installed := supervisortest.Desired().Images.Server
	build := h.maint.Builds[installed]
	build.Features = append(build.Features, deployment.FeatureArchiveFinalize)
	h.maint.Builds[installed] = build
	repository := supervisortest.NewRestic()
	h.Supervisor.SetRestic(repository)
	root := t.TempDir()
	if _, err := h.Supervisor.ApproveRoot(root); err != nil {
		t.Skipf("the test directory cannot be an approved root: %v", err)
	}
	job, err := h.Supervisor.ConfigureOffsite(supervisor.Local("test"), offsiteChange(root, "a long repository password"))
	if err != nil {
		t.Fatal(err)
	}
	if job = h.WaitJob(t, job.ID); job.Status != state.JobSucceeded {
		t.Fatalf("configure = %+v", job.Error)
	}
	h.maint.Volume[archive] = []byte("archive schema=100")
	if job, err = h.Supervisor.Replicate(supervisor.Local("test"), archive); err != nil {
		t.Fatal(err)
	}
	if job = h.WaitJob(t, job.ID); job.Status != state.JobSucceeded {
		t.Fatalf("replicate = %+v", job.Error)
	}
	snapshots, err := h.Supervisor.OffsiteSnapshots(context.Background())
	if err != nil || len(snapshots) != 1 {
		t.Fatalf("snapshots = %+v, %v", snapshots, err)
	}
	stage := func() state.Job {
		t.Helper()
		job, err := h.Supervisor.StageSnapshot(supervisor.Local("test"), snapshots[0].ID)
		if err != nil {
			t.Fatal(err)
		}
		return h.WaitJob(t, job.ID)
	}

	// The off-site copy is corrupt: the local archive stays as it was.
	h.maint.Volume[archive] = []byte("the local archive")
	repository.Replace(snapshots[0].ID, []byte("corrupt schema=100"))
	if job := stage(); job.Status != state.JobFailed || job.Error == nil || job.Error.Code != "archive_corrupt" {
		t.Fatalf("stage of a corrupt copy = %+v, %+v", job.Status, job.Error)
	}
	if got := string(h.maint.Volume[archive]); got != "the local archive" {
		t.Fatalf("the local archive changed to %q", got)
	}
	if len(h.maint.Registered) != 0 {
		t.Fatalf("a corrupt copy was registered: %v", h.maint.Registered)
	}

	repository.Replace(snapshots[0].ID, []byte("archive schema=100"))
	if job := stage(); job.Status != state.JobSucceeded {
		t.Fatalf("stage = %+v", job.Error)
	}
	if got := string(h.maint.Volume[archive]); got != "archive schema=100" {
		t.Fatalf("staged archive = %q", got)
	}
	if !slices.Equal(h.maint.Registered, []string{archive}) {
		t.Fatalf("registered = %v", h.maint.Registered)
	}
	for name := range h.maint.Volume {
		if strings.HasSuffix(name, deployment.PartialSuffix) {
			t.Fatalf("a partial archive was left in the volume: %s", name)
		}
	}
}

// An archive whose plugin secrets need keys this Server does not hold is
// refused from the plan, before the Server stops or any record is written.
func TestLocalRestoreRefusesMissingSecretKeysBeforeStoppingTheServer(t *testing.T) {
	const archive = "tilecast-backup-20261201T000000Z.tar"
	h := newUpdateHarness(t)
	h.maint.Volume[archive] = []byte("archive schema=100")
	build := h.maint.Builds[supervisortest.Desired().Images.Server]
	build.Features = append(build.Features, deployment.FeatureUnreadableSecrets)
	h.maint.Builds[supervisortest.Desired().Images.Server] = build
	h.maint.MissingSecretKeys = []string{"kek-old"}
	plan, err := h.Supervisor.PlanLocalRestore(context.Background(), archive)
	if err != nil {
		t.Fatal(err)
	}
	if plan.Restorable || !slices.Equal(plan.MissingSecretKeys, []string{"kek-old"}) {
		t.Fatalf("plan = %+v", plan)
	}
	stops := func() (n int) {
		for _, call := range h.Engine.CallList() {
			if call != "apply" {
				n++
			}
		}
		return
	}
	before := stops()
	job, err := h.Supervisor.RestoreLocalArchive(supervisor.Local("test"), archive)
	if err != nil {
		t.Fatal(err)
	}
	job = h.WaitJob(t, job.ID)
	if job.Status != state.JobFailed || job.Error == nil || job.Error.Code != "unreadable_secrets" {
		t.Fatalf("job = %+v, error = %+v", job.Status, job.Error)
	}
	if h.maint.RestoreArgs != nil {
		t.Fatalf("the restore ran: %v", h.maint.RestoreArgs)
	}
	if after := stops(); after != before {
		t.Fatalf("the Server was touched: %v", h.Engine.CallList())
	}
	if _, err := h.Store.RawRecord(state.RecordLocalRestore); !errors.Is(err, state.ErrNotFound) {
		t.Fatalf("a refused restore left a record: %v", err)
	}
}

// Docker may still be running the restore when the Supervisor restarts.
// Startup must retry the busy lock without losing the record or starting
// the live Server, and must finish recovery once the lock clears.
func TestStartupRetriesAnInterruptedRestoreWithBusyDatabase(t *testing.T) {
	const archive = "tilecast-backup-20261201T000000Z.tar"
	h := newUpdateHarness(t)
	h.maint.Volume[archive] = []byte("archive schema=100")
	h.maint.SetFailure("restore apply", "maintenance_failed")
	job, err := h.Supervisor.RestoreLocalArchive(supervisor.Local("test"), archive)
	if err != nil {
		t.Fatal(err)
	}
	if job = h.WaitJob(t, job.ID); job.Status != state.JobFailed || job.Error == nil || job.Error.Code != "restore_state_unknown" {
		t.Fatalf("restore job = %+v", job)
	}
	h.Fixture = h.Fixture.Restart(t)
	h.wire()
	h.maint.SetFailure("maintenance recover-restore", "database_busy")
	applies := func() (n int) {
		for _, call := range h.Engine.CallList() {
			if call == "apply" {
				n++
			}
		}
		return
	}
	before := applies()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	done := make(chan struct{})
	go func() {
		defer close(done)
		h.Supervisor.Recover(ctx)
	}()
	defer func() { cancel(); <-done }()
	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	for {
		list, err := h.Store.Jobs(1)
		if err != nil {
			t.Fatal(err)
		}
		if len(list) == 1 && list[0].Kind == supervisor.JobReconcile && list[0].Status == state.JobFailed {
			if list[0].Error == nil || list[0].Error.Code != "database_busy" {
				t.Fatalf("startup recovery = %+v", list[0])
			}
			break
		}
		select {
		case <-ticker.C:
		case <-done:
			t.Fatal("startup recovery stopped retrying")
		case <-ctx.Done():
			t.Fatal("startup did not try restore recovery")
		}
	}
	if applies() != before {
		t.Fatal("startup started Server while the database lock was held")
	}
	if _, err := h.Store.RawRecord(state.RecordLocalRestore); err != nil {
		t.Fatalf("busy recovery lost its record: %v", err)
	}

	h.maint.SetFailure("maintenance recover-restore", "")
	select {
	case <-done:
	case <-ctx.Done():
		t.Fatal("startup did not retry after the lock cleared")
	}
	list, err := h.Store.Jobs(1)
	if err != nil || len(list) != 1 || list[0].Status != state.JobSucceeded {
		t.Fatalf("recovery jobs = %+v, %v", list, err)
	}
	if applies() == before {
		t.Fatal("startup did not start the recovered Server")
	}
	if _, err := h.Store.RawRecord(state.RecordLocalRestore); !errors.Is(err, state.ErrNotFound) {
		t.Fatalf("completed recovery left its record: %v", err)
	}
}

// Neither a candidate nor the rollback package may cross the executor
// boundary without the independent provenance check.
func TestSupervisorUpdateRejectsUnattestedPackage(t *testing.T) {
	previousVersion := supervisor.Version
	supervisor.Version = "0.27.0"
	t.Cleanup(func() { supervisor.Version = previousVersion })
	for _, tc := range []struct{ version, code string }{
		{"0.28.0", "provenance_failed"}, {"0.27.0", "previous_package_unavailable"},
	} {
		t.Run(tc.version, func(t *testing.T) {
			h := newUpdateHarness(t)
			candidate := supervisortest.CandidateInventory()
			previous := supervisortest.CandidateInventory()
			previous.Version = "0.27.0"
			h.releases.Offered = candidate
			h.releases.Listed = map[string]release.Inventory{"0.27.0": previous}
			h.releases.PackageVerifyErrors = map[string]error{tc.version: errors.New("invalid attestation")}
			h.Supervisor.SetExecutorStarter(func(context.Context) error {
				t.Error("unattested package reached the executor")
				return errors.New("unexpected handoff")
			})
			h.Supervisor.SetPackageClient(&http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				t.Error("unattested package reached the downloader")
				return nil, errors.New("unexpected download")
			})})
			job, err := h.Supervisor.StartSupervisorUpdate(supervisor.Local("test"), "0.28.0")
			if err != nil {
				t.Fatal(err)
			}
			finished := h.WaitJob(t, job.ID)
			if finished.Status != state.JobFailed || finished.Error == nil || finished.Error.Code != tc.code {
				t.Fatalf("job = %+v, error = %+v", finished, finished.Error)
			}
		})
	}
}
