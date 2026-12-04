package supervisor_test

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/restic"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor/supervisortest"
)

const (
	restoredServerID     = "7d1f0c2e-3a4b-4c5d-8e6f-112233445566"
	restoredSupervisorID = "0a0b0c0d-1e2f-4a3b-9c4d-5e6f7a8b9c0d"
	restoredKey          = "1111111111111111111111111111111111111111111111111111111111111111"
	restoredArchive      = "tilecast-backup-20261130T120000Z.tar"
)

type recoveryHarness struct {
	*supervisortest.Fixture
	maint  *supervisortest.Maintenance
	restic *supervisortest.Restic
}

// newRecoveryHarness is a fresh Managed installation waiting for first-run
// setup, with a Server release that can take a restored identity.
func newRecoveryHarness(t testing.TB) *recoveryHarness {
	t.Helper()
	f := supervisortest.New(t)
	job, err := f.Supervisor.Reconcile(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	if job = f.WaitJob(t, job.ID); job.Status != state.JobSucceeded {
		t.Fatalf("reconcile = %+v", job.Error)
	}
	maint := supervisortest.NewMaintenance()
	maint.CurrentInstallationID = "" // No organization row exists before setup.
	build := maint.Builds[supervisortest.Desired().Images.Server]
	build.Features = []string{deployment.FeatureExpectedIdentity, deployment.FeatureRestoreOutcome, deployment.FeatureStagedImport}
	maint.Builds[supervisortest.Desired().Images.Server] = build
	maint.Archives = map[string]string{restoredArchive: restoredServerID}
	maint.OnRestore = func(installation string) { f.Prober.SetInstallationID(installation) }
	f.Supervisor.SetMaintenance(maint)
	r := supervisortest.NewRestic()
	f.Supervisor.SetRestic(r)
	return &recoveryHarness{Fixture: f, maint: maint, restic: r}
}

func (h *recoveryHarness) restore(t testing.TB, request supervisor.InstallationRestoreRequest) state.Job {
	t.Helper()
	job, err := h.Supervisor.StartInstallationRestore(supervisor.Local("test"), request)
	if err != nil {
		t.Fatal(err)
	}
	return h.WaitJob(t, job.ID)
}

func TestRecoverySessionAuthorizesOnlyAFreshInstallation(t *testing.T) {
	h := newRecoveryHarness(t)
	session, err := h.Supervisor.IssueRecoverySession(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if err := h.Supervisor.AuthorizeRecovery(session.Token); err != nil {
		t.Fatalf("authorize = %v", err)
	}
	for _, wrong := range []string{"", "tc_recovery_" + strings.Repeat("0", 64), session.Token[:len(session.Token)-1]} {
		if err := h.Supervisor.AuthorizeRecovery(wrong); !errors.Is(err, supervisor.ErrRecoveryUnauthorized) {
			t.Fatalf("authorize(%q) = %v", wrong, err)
		}
	}
	// The Supervisor keeps only the hash.
	var stored map[string]any
	if err := h.Store.Record(state.RecordBootstrapRecovery, &stored); err != nil {
		t.Fatal(err)
	}
	if raw, _ := json.Marshal(stored); strings.Contains(string(raw), session.Token) {
		t.Fatal("the recovery token is stored")
	}
	// A second session replaces the first.
	second, _ := h.Supervisor.IssueRecoverySession(context.Background())
	if err := h.Supervisor.AuthorizeRecovery(session.Token); err == nil || h.Supervisor.AuthorizeRecovery(second.Token) != nil {
		t.Fatal("a new session did not replace the previous one")
	}
	// An installation that is set up cannot be replaced.
	h.Supervisor.SetSetupStateProbe(func(context.Context, string) (bool, error) { return false, nil })
	if err := h.Supervisor.AuthorizeRecovery(second.Token); !errors.Is(err, supervisor.ErrRecoveryUnauthorized) {
		t.Fatalf("existing token after setup = %v", err)
	}
	if _, err := h.Supervisor.IssueRecoverySession(context.Background()); !errors.Is(err, supervisor.ErrRecoveryUnavailable) {
		t.Fatalf("session after setup = %v", err)
	}
}

func TestLostRestoreResultFinishesWithRestoredKey(t *testing.T) {
	h := newRecoveryHarness(t)
	h.maint.Volume[restoredArchive] = []byte("archive schema=100")
	h.maint.LoseRestoreResult = true
	job := h.restore(t, supervisor.InstallationRestoreRequest{Source: supervisor.RestoreFromLocal, Archive: restoredArchive, PresentationNetworkKey: restoredKey})
	if job.Status != state.JobSucceeded {
		t.Fatalf("restore = %+v", job.Error)
	}
	key, _ := h.Secrets.Read(secrets.PresentationNetworkKey)
	if string(key) != restoredKey || h.maint.Restores != 1 {
		t.Fatal("the committed restore was not finished")
	}
}

func TestAmbiguousRestoreKeepsVaultUntilRecoveryCanVerifyDatabase(t *testing.T) {
	h := newRecoveryHarness(t)
	h.maint.Volume[restoredArchive] = []byte("archive schema=100")
	h.maint.LoseRestoreResult = true
	h.maint.Fail["maintenance recover-restore"] = "database_busy"
	job := h.restore(t, supervisor.InstallationRestoreRequest{Source: supervisor.RestoreFromLocal, Archive: restoredArchive, PresentationNetworkKey: restoredKey})
	if job.Error == nil || job.Error.Code != "commit_incomplete" {
		t.Fatalf("restore = %+v", job.Error)
	}
	if pending, err := h.Supervisor.PendingRecovery(); err != nil || pending == nil || !h.Secrets.Exists(secrets.RecoveryVault) {
		t.Fatalf("ambiguous outcome lost rollback evidence: %+v, %v", pending, err)
	}
	delete(h.maint.Fail, "maintenance recover-restore")
	recovery, err := h.Supervisor.RecoverInstallationRestoreNow(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	if job = h.WaitJob(t, recovery.ID); job.Status != state.JobSucceeded {
		t.Fatalf("resume = %+v", job.Error)
	}
	key, _ := h.Secrets.Read(secrets.PresentationNetworkKey)
	if string(key) != restoredKey || h.maint.Restores != 1 {
		t.Fatal("recovery failed to finish the committed restore")
	}
}

func TestImportRegistersVerifiedArchive(t *testing.T) {
	h := newRecoveryHarness(t)
	content := "archive schema=100"
	job, err := h.Supervisor.ImportArchive(context.Background(), supervisor.Local("test"), restoredArchive, int64(len(content)), strings.NewReader(content))
	if err != nil {
		t.Fatal(err)
	}
	if job = h.WaitJob(t, job.ID); job.Status != state.JobSucceeded {
		t.Fatalf("import = %+v", job.Error)
	}
	archives, err := h.Supervisor.LocalArchives(context.Background())
	if err != nil || len(archives) != 1 || archives[0].Status != "complete" || archives[0].Verification != "verified" {
		t.Fatalf("archives = %+v, %v", archives, err)
	}
}

func TestImportDoesNotReplaceExistingArchive(t *testing.T) {
	h := newRecoveryHarness(t)
	ctx := context.Background()
	original := "archive schema=100"
	job, err := h.Supervisor.ImportArchive(ctx, supervisor.Local("test"), restoredArchive, int64(len(original)), strings.NewReader(original))
	if err != nil {
		t.Fatal(err)
	}
	if job = h.WaitJob(t, job.ID); job.Status != state.JobSucceeded {
		t.Fatalf("initial import = %+v", job.Error)
	}
	before, err := h.Supervisor.LocalArchives(ctx)
	if err != nil || len(before) != 1 {
		t.Fatalf("catalog = %+v, %v", before, err)
	}
	for _, content := range []string{"not an archive", "archive schema=99"} {
		job, err := h.Supervisor.ImportArchive(ctx, supervisor.Local("test"), restoredArchive, int64(len(content)), strings.NewReader(content))
		if err != nil {
			t.Fatal(err)
		}
		if job = h.WaitJob(t, job.ID); job.Status != state.JobFailed {
			t.Fatalf("duplicate import = %+v", job)
		}
		if got := string(h.maint.Volume[restoredArchive]); got != original {
			t.Fatalf("existing backup was replaced: %q", got)
		}
		after, err := h.Supervisor.LocalArchives(ctx)
		if err != nil || !reflect.DeepEqual(after, before) {
			t.Fatalf("catalog changed: before=%+v, after=%+v, err=%v", before, after, err)
		}
		if len(h.maint.Volume) != 1 {
			t.Fatalf("staged import was not cleaned up: %+v", h.maint.Volume)
		}
	}
}

func TestRecoveryConnectionUsesDefaultRetention(t *testing.T) {
	h := newRecoveryHarness(t)
	ctx := context.Background()
	session, err := h.Supervisor.IssueRecoverySession(ctx)
	if err != nil {
		t.Fatal(err)
	}
	// The Server's Studio recovery request does not contain a retention policy.
	// Use a fake Restic repository with an approved local root.
	root := t.TempDir()
	if err := h.Store.PutRecord(state.RecordBackupRoots, []string{root}); err != nil {
		t.Fatal(err)
	}
	change := supervisor.OffsiteChange{
		Destination: restic.Destination{Type: restic.BackendLocal, Local: &restic.Local{Root: root, Directory: "repo"}},
		Password:    supervisor.CredentialReplace,
		NewPassword: "correct horse battery staple",
	}
	job, err := h.Supervisor.ConfigureRecoveryOffsite(supervisor.Origin{Requester: supervisor.RequesterServer}, change, session.Token)
	if err != nil {
		t.Fatal(err)
	}
	if job = h.WaitJob(t, job.ID); job.Status != state.JobSucceeded {
		t.Fatalf("connect = %+v", job.Error)
	}
	view, err := h.Supervisor.Offsite(ctx)
	if err != nil || !view.Configured || view.RepositoryID == "" || view.Retention != supervisor.DefaultRetention || view.AutomaticCopies {
		t.Fatalf("offsite = %+v, %v", view, err)
	}
	change.Create = true
	if _, err := h.Supervisor.ConfigureRecoveryOffsite(supervisor.Origin{Requester: supervisor.RequesterServer}, change, session.Token); !errors.Is(err, supervisor.ErrRecoveryUnauthorized) {
		t.Fatalf("recovery may not create a repository: %v", err)
	}
}

func TestRecoverySessionExpires(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := newRecoveryHarness(t)
		session, err := h.Supervisor.IssueRecoverySession(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		time.Sleep(supervisor.RecoverySessionTTL - time.Second)
		if err := h.Supervisor.AuthorizeRecovery(session.Token); err != nil {
			t.Fatalf("authorize before expiry = %v", err)
		}
		time.Sleep(2 * time.Second)
		if err := h.Supervisor.AuthorizeRecovery(session.Token); !errors.Is(err, supervisor.ErrRecoveryUnauthorized) {
			t.Fatalf("authorize after expiry = %v", err)
		}
	})
}

func TestFreshInstallationRestoresALocalArchive(t *testing.T) {
	h := newRecoveryHarness(t)
	h.maint.Volume[restoredArchive] = []byte("archive schema=100")
	session, _ := h.Supervisor.IssueRecoverySession(context.Background())
	job := h.restore(t, supervisor.InstallationRestoreRequest{Source: supervisor.RestoreFromLocal, Archive: restoredArchive, PresentationNetworkKey: restoredKey})
	if job.Status != state.JobSucceeded {
		t.Fatalf("restore = %+v", job.Error)
	}
	key, _ := h.Secrets.Read(secrets.PresentationNetworkKey)
	if string(key) != restoredKey {
		t.Fatal("the restored installation's key was not installed")
	}
	if h.maint.Restores != 1 {
		t.Fatalf("restores = %d", h.maint.Restores)
	}
	if !strings.Contains(strings.Join(h.maint.CallList(), "\n"), "restore apply") {
		t.Fatal("the restore did not run")
	}
	if err := h.Supervisor.AuthorizeRecovery(session.Token); err == nil {
		t.Fatal("the recovery session outlived the restore")
	}
	if pending, _ := h.Supervisor.PendingRecovery(); pending != nil {
		t.Fatalf("pending = %+v", pending)
	}
	history, _ := h.Supervisor.RecoveryHistory()
	if len(history) != 1 || history[0].Result != supervisor.ResultCommitted || history[0].InstallationID != restoredServerID {
		t.Fatalf("history = %+v", history)
	}
	if h.Secrets.Exists(secrets.RecoveryVault) {
		t.Fatal("the recovery vault remains")
	}
}

func TestRestoreRefusesAnInstallationInUse(t *testing.T) {
	h := newRecoveryHarness(t)
	h.maint.Volume[restoredArchive] = []byte("archive schema=100")
	before, _ := h.Secrets.Read(secrets.PresentationNetworkKey)
	// The Server finds accounts although the setup probe said none.
	h.maint.Accounts = true
	job := h.restore(t, supervisor.InstallationRestoreRequest{Source: supervisor.RestoreFromLocal, Archive: restoredArchive, PresentationNetworkKey: restoredKey})
	if job.Status != state.JobFailed || job.Error == nil || job.Error.Code != "restore_failed" {
		t.Fatalf("restore = %+v", job.Error)
	}
	after, _ := h.Secrets.Read(secrets.PresentationNetworkKey)
	if string(after) != string(before) {
		t.Fatal("a refused restore changed the key")
	}
	if pending, _ := h.Supervisor.PendingRecovery(); pending != nil {
		t.Fatalf("pending = %+v", pending)
	}
	// Set up installations are refused before anything runs.
	h.Supervisor.SetSetupStateProbe(func(context.Context, string) (bool, error) { return false, nil })
	job = h.restore(t, supervisor.InstallationRestoreRequest{Source: supervisor.RestoreFromLocal, Archive: restoredArchive})
	if job.Error == nil || job.Error.Code != "recovery_unavailable" || h.maint.Restores != 0 {
		t.Fatalf("restore after setup = %+v", job.Error)
	}
}

func TestRestoreNeedsAServerThatKnowsExpectedIdentities(t *testing.T) {
	h := newRecoveryHarness(t)
	h.maint.Volume[restoredArchive] = []byte("archive schema=100")
	build := h.maint.Builds[supervisortest.Desired().Images.Server]
	build.Features = nil
	h.maint.Builds[supervisortest.Desired().Images.Server] = build
	job := h.restore(t, supervisor.InstallationRestoreRequest{Source: supervisor.RestoreFromLocal, Archive: restoredArchive})
	if job.Error == nil || job.Error.Code != "server_update_required" {
		t.Fatalf("restore = %+v", job.Error)
	}
}

func recoveryDocument(t testing.TB) []byte {
	t.Helper()
	desired := supervisortest.Desired()
	material := supervisor.RecoveryMaterial{
		Format: supervisor.RecoveryMaterialFormat, CreatedAt: time.Date(2026, 11, 30, 12, 5, 0, 0, time.UTC),
		Installation:       state.Installation{ID: restoredSupervisorID, Method: state.MethodManaged},
		ServerInstallation: restoredServerID, Generation: 7, Deployment: desired, Archive: restoredArchive,
		PresentationNetwork: restoredKey, ReenterCredentials: []string{"smtp-password"},
	}
	raw, err := json.Marshal(material)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

// A replacement host restores the newest archive of an installation from
// its encrypted repository, with the key and identity of its recovery
// document.
func TestReplacementHostRestoresFromTheRepository(t *testing.T) {
	h := newRecoveryHarness(t)
	if err := h.Secrets.Put(secrets.ResticPassword, []byte("correct horse battery staple")); err != nil {
		t.Fatal(err)
	}
	config := supervisor.OffsiteConfig{Destination: restic.Destination{Type: restic.BackendLocal, Local: &restic.Local{Root: t.TempDir(), Directory: "repo"}}}
	if err := h.Store.PutRecord(state.RecordBackupDestination, config); err != nil {
		t.Fatal(err)
	}
	short := strings.ReplaceAll(restoredSupervisorID, "-", "")[:12]
	host, tag := "tilecast-"+short, "tilecast-installation:"+short
	archive := []byte("archive schema=100")
	h.restic.Add(host, restoredArchive, []string{"tilecast", "tilecast-archive", tag}, time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC), archive)
	h.restic.Add(host, "tilecast-recovery.json", []string{"tilecast", "tilecast-recovery", tag}, time.Date(2026, 11, 30, 12, 5, 0, 0, time.UTC), recoveryDocument(t))
	// A document that does not parse is skipped, not trusted.
	h.restic.Add("tilecast-ffffffff", "tilecast-recovery.json", []string{"tilecast", "tilecast-recovery", "tilecast-installation:ffffffff"}, time.Now(), []byte(`{"format":"tilecast-managed-recovery/1","presentationNetworkKey":"x"}`))

	found, err := h.Supervisor.RecoverableInstallations(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(found) != 1 || found[0].InstallationID != restoredSupervisorID || found[0].ServerInstallationID != restoredServerID || found[0].Archive != restoredArchive {
		t.Fatalf("found = %+v", found)
	}
	if raw, _ := json.Marshal(found); strings.Contains(string(raw), restoredKey) {
		t.Fatal("the listing shows the key")
	}
	job := h.restore(t, supervisor.InstallationRestoreRequest{Source: supervisor.RestoreFromOffsite, InstallationID: restoredSupervisorID})
	if job.Status != state.JobSucceeded {
		t.Fatalf("restore = %+v", job.Error)
	}
	installation, _ := h.Store.Installation()
	if installation.ID != restoredSupervisorID {
		t.Fatalf("installation = %s", installation.ID)
	}
	key, _ := h.Secrets.Read(secrets.PresentationNetworkKey)
	if string(key) != restoredKey {
		t.Fatal("the key of the recovery document was not installed")
	}
	if string(h.maint.Volume[restoredArchive]) != string(archive) {
		t.Fatal("the archive was not staged")
	}
	history, _ := h.Supervisor.RecoveryHistory()
	if len(history) != 1 || !strings.Contains(history[0].Message, "smtp-password") {
		t.Fatalf("history = %+v", history)
	}
}

func FuzzParseRecoveryMaterial(f *testing.F) {
	f.Add(recoveryDocument(f))
	f.Add([]byte(`{}`))
	f.Add([]byte(`{"format":"tilecast-managed-recovery/1"} {}`))
	f.Fuzz(func(t *testing.T, raw []byte) {
		material, err := supervisor.ParseRecoveryMaterial(raw)
		if err != nil {
			return
		}
		if material.Format != supervisor.RecoveryMaterialFormat || !deployment.ValidArchiveName(material.Archive) || len(material.PresentationNetwork) != 64 {
			t.Fatalf("accepted %+v", material)
		}
		if material.Deployment.Validate() != nil {
			t.Fatal("accepted an invalid deployment")
		}
	})
}

// Plugin secret keys never leave the old host. A replacement host restores
// the installation and names the plugin secrets as values to enter again.
func TestRestoreOntoAReplacementHostAcceptsPluginSecretsToEnterAgain(t *testing.T) {
	h := newRecoveryHarness(t)
	build := h.maint.Builds[supervisortest.Desired().Images.Server]
	build.Features = append(build.Features, deployment.FeatureUnreadableSecrets)
	h.maint.Builds[supervisortest.Desired().Images.Server] = build
	h.maint.MissingSecretKeys = []string{"kek-old-host"}
	h.maint.Volume[restoredArchive] = []byte("archive schema=100")
	job := h.restore(t, supervisor.InstallationRestoreRequest{Source: supervisor.RestoreFromLocal, Archive: restoredArchive, PresentationNetworkKey: restoredKey})
	if job.Status != state.JobSucceeded {
		t.Fatalf("restore = %+v", job.Error)
	}
	if !slices.Contains(h.maint.RestoreArgs, "--confirm-unreadable-secrets") {
		t.Fatalf("restore args = %v", h.maint.RestoreArgs)
	}
	history, _ := h.Supervisor.RecoveryHistory()
	if len(history) == 0 || !strings.Contains(history[0].Message, supervisor.ReenterPluginSecrets) {
		t.Fatalf("history = %+v", history)
	}
}

// Without missing keys the restore never accepts unreadable secrets.
func TestRestoreOntoAReplacementHostWithItsKeysConfirmsNothing(t *testing.T) {
	h := newRecoveryHarness(t)
	build := h.maint.Builds[supervisortest.Desired().Images.Server]
	build.Features = append(build.Features, deployment.FeatureUnreadableSecrets)
	h.maint.Builds[supervisortest.Desired().Images.Server] = build
	h.maint.Volume[restoredArchive] = []byte("archive schema=100")
	job := h.restore(t, supervisor.InstallationRestoreRequest{Source: supervisor.RestoreFromLocal, Archive: restoredArchive, PresentationNetworkKey: restoredKey})
	if job.Status != state.JobSucceeded {
		t.Fatalf("restore = %+v", job.Error)
	}
	if slices.Contains(h.maint.RestoreArgs, "--confirm-unreadable-secrets") {
		t.Fatalf("restore args = %v", h.maint.RestoreArgs)
	}
}
