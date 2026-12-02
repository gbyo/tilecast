package supervisor_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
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
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor/supervisortest"
)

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

func TestConfigureOffsiteKeepsNoRecoveryRecordAfterCommit(t *testing.T) {
	fixture, root := offsiteFixture(t)
	job, err := fixture.Supervisor.ConfigureOffsite(supervisor.Local("test"), offsiteChange(root, "a long repository password"))
	if err != nil {
		t.Fatal(err)
	}
	if job = fixture.WaitJob(t, job.ID); job.Status != state.JobSucceeded {
		t.Fatalf("job = %+v", job.Error)
	}
	if fixture.Secrets.Exists(secrets.OffsiteRollback) {
		t.Fatal("a committed change left its recovery record")
	}
	if value, err := fixture.Secrets.Read(secrets.ResticPassword); err != nil || string(value) != "a long repository password" {
		t.Fatalf("password = %q, %v", value, err)
	}
}

// A crash after the credentials changed and before the destination was
// stored must give the old repository its old password back at startup.
func TestRecoverSettingsRestoresOffsiteCredentialsOfAnUncommittedChange(t *testing.T) {
	fixture := supervisortest.New(t)
	if err := fixture.Secrets.Put(secrets.ResticPassword, []byte("the new password, never committed")); err != nil {
		t.Fatal(err)
	}
	at := time.Now().UTC()
	record, _ := json.Marshal(map[string]any{
		"configuredAt": at,
		"previous":     map[string]any{secrets.ResticPassword: base64.StdEncoding.EncodeToString([]byte("the old password, still valid")), secrets.ResticS3: nil},
	})
	if err := fixture.Secrets.Put(secrets.OffsiteRollback, record); err != nil {
		t.Fatal(err)
	}
	if err := fixture.Supervisor.RecoverSettings(); err != nil {
		t.Fatal(err)
	}
	if value, err := fixture.Secrets.Read(secrets.ResticPassword); err != nil || string(value) != "the old password, still valid" {
		t.Fatalf("password = %q, %v", value, err)
	}
	if fixture.Secrets.Exists(secrets.OffsiteRollback) {
		t.Fatal("the recovery record remained")
	}
}

// A crash after the new destination was stored only needs the record
// removed: the new credentials are the committed ones.
func TestRecoverSettingsKeepsCommittedOffsiteCredentials(t *testing.T) {
	fixture := supervisortest.New(t)
	if err := fixture.Secrets.Put(secrets.ResticPassword, []byte("the new committed password")); err != nil {
		t.Fatal(err)
	}
	at := time.Now().UTC()
	config := supervisor.OffsiteConfig{Destination: restic.Destination{Type: restic.BackendLocal, Local: &restic.Local{Root: t.TempDir(), Directory: "repo"}}, ConfiguredAt: at}
	if err := fixture.Store.PutRecord(state.RecordBackupDestination, config); err != nil {
		t.Fatal(err)
	}
	record, _ := json.Marshal(map[string]any{"configuredAt": at, "previous": map[string]any{secrets.ResticPassword: base64.StdEncoding.EncodeToString([]byte("an older password"))}})
	if err := fixture.Secrets.Put(secrets.OffsiteRollback, record); err != nil {
		t.Fatal(err)
	}
	if err := fixture.Supervisor.RecoverSettings(); err != nil {
		t.Fatal(err)
	}
	if value, _ := fixture.Secrets.Read(secrets.ResticPassword); string(value) != "the new committed password" {
		t.Fatalf("password = %q", value)
	}
	if fixture.Secrets.Exists(secrets.OffsiteRollback) {
		t.Fatal("the recovery record remained")
	}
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
