package restic

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// These tests run the real Restic program. They skip when it is not
// installed; CI installs it.

func testRunner(t *testing.T) *Runner {
	t.Helper()
	binary, err := exec.LookPath("restic")
	if err != nil {
		t.Skip("restic is not installed")
	}
	dir := shortTemp(t)
	runner := &Runner{Binary: binary, SSH: "/usr/bin/ssh", Home: dir + "/home", CacheDir: dir + "/cache", TempDir: dir + "/tmp", Resolve: DefaultResolver}
	if _, err := runner.Version(context.Background()); err != nil {
		t.Skipf("restic: %v", err)
	}
	return runner
}

// shortTemp returns a temporary directory whose path Restic's argument
// splitter keeps whole.
func shortTemp(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "tcrestic")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	resolved, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatal(err)
	}
	return resolved
}

func localRepository(t *testing.T, password string) (Repository, string) {
	t.Helper()
	root := shortTemp(t)
	passwordFile := root + "/password"
	if err := os.WriteFile(passwordFile, []byte(password), 0o600); err != nil {
		t.Fatal(err)
	}
	return Repository{Destination: Destination{Type: BackendLocal, Local: &Local{Root: root, Directory: "repo"}}, PasswordFile: passwordFile}, root
}

func archiveBytes(t *testing.T, size int) []byte {
	t.Helper()
	data := make([]byte, size)
	if _, err := rand.Read(data); err != nil {
		t.Fatal(err)
	}
	return data
}

const testArchive = "tilecast-backup-20261201T120000Z.tar"

func TestLocalRepositoryRoundTrip(t *testing.T) {
	runner := testRunner(t)
	ctx := context.Background()
	repo, _ := localRepository(t, "correct horse battery staple")
	if _, err := runner.RepositoryID(ctx, repo); !errors.Is(err, ErrNoRepository) {
		t.Fatalf("an empty location = %v, want ErrNoRepository", err)
	}
	id, err := runner.Init(ctx, repo)
	if err != nil || id == "" {
		t.Fatalf("Init = %q, %v", id, err)
	}
	if again, err := runner.RepositoryID(ctx, repo); err != nil || again != id {
		t.Fatalf("RepositoryID = %q, %v", again, err)
	}
	data := archiveBytes(t, 3<<20)
	var progress int
	summary, err := runner.Backup(ctx, repo, bytes.NewReader(data), testArchive, "tilecast-abc", []string{"tilecast", "tilecast-installation:abc"}, func(BackupStatus) { progress++ })
	if err != nil {
		t.Fatalf("Backup: %v", err)
	}
	if summary.SnapshotID == "" || summary.TotalBytesProcessed != int64(len(data)) {
		t.Fatalf("summary = %+v", summary)
	}
	snapshots, err := runner.Snapshots(ctx, repo, "tilecast-abc", []string{"tilecast-installation:abc"})
	if err != nil || len(snapshots) != 1 || snapshots[0].ID != summary.SnapshotID {
		t.Fatalf("Snapshots = %+v, %v", snapshots, err)
	}
	// A successful snapshot is not proof of recoverability: read it back.
	var restored bytes.Buffer
	if err := runner.Dump(ctx, repo, summary.SnapshotID, testArchive, &restored); err != nil {
		t.Fatalf("Dump: %v", err)
	}
	if !bytes.Equal(restored.Bytes(), data) {
		t.Fatal("the restored archive differs from the original")
	}
	if err := runner.Check(ctx, repo, true); err != nil {
		t.Fatalf("full Check: %v", err)
	}
	// The same archive again adds almost nothing.
	second, err := runner.Backup(ctx, repo, bytes.NewReader(data), testArchive, "tilecast-abc", []string{"tilecast", "tilecast-installation:abc"}, nil)
	if err != nil || second.DataAdded > 64<<10 {
		t.Fatalf("second backup added %d bytes, %v", second.DataAdded, err)
	}
}

func TestWrongPasswordIsClassifiedAndNotPrinted(t *testing.T) {
	runner := testRunner(t)
	ctx := context.Background()
	repo, root := localRepository(t, "the original repository password")
	if _, err := runner.Init(ctx, repo); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(root+"/password", []byte("a wrong password value"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := runner.RepositoryID(ctx, repo)
	if !errors.Is(err, ErrWrongKey) {
		t.Fatalf("wrong password = %v", err)
	}
	if strings.Contains(err.Error(), "wrong password value") || strings.Contains(err.Error(), "original repository password") {
		t.Fatalf("the error contains a password: %v", err)
	}
	// Restic exits before it reads a large input; the runner must not wait
	// on a full pipe.
	done := make(chan error, 1)
	go func() {
		_, err := runner.Backup(ctx, repo, bytes.NewReader(archiveBytes(t, 8<<20)), testArchive, "tilecast-abc", []string{"tilecast"}, nil)
		done <- err
	}()
	select {
	case err := <-done:
		if !errors.Is(err, ErrWrongKey) {
			t.Fatalf("backup with a wrong password = %v", err)
		}
	case <-time.After(60 * time.Second):
		t.Fatal("the backup did not end after Restic refused the password")
	}
}

func TestInterruptedUploadIsNotASnapshot(t *testing.T) {
	runner := testRunner(t)
	ctx := context.Background()
	repo, _ := localRepository(t, "correct horse battery staple")
	if _, err := runner.Init(ctx, repo); err != nil {
		t.Fatal(err)
	}
	broken := io.MultiReader(bytes.NewReader(archiveBytes(t, 1<<20)), &failingReader{})
	if _, err := runner.Backup(ctx, repo, broken, testArchive, "tilecast-abc", []string{"tilecast"}, nil); err == nil {
		t.Fatal("an interrupted upload was reported as a backup")
	}
	snapshots, err := runner.Snapshots(ctx, repo, "tilecast-abc", nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, snapshot := range snapshots {
		if !hasTag(snapshot.Tags, "partial") {
			// Restic stores a stdin snapshot only after the input ends
			// cleanly; a failed read leaves none.
			t.Fatalf("a snapshot exists after a failed upload: %+v", snapshot)
		}
	}
}

func TestRetentionNeverSelectsOtherSnapshots(t *testing.T) {
	runner := testRunner(t)
	ctx := context.Background()
	repo, _ := localRepository(t, "correct horse battery staple")
	if _, err := runner.Init(ctx, repo); err != nil {
		t.Fatal(err)
	}
	data := archiveBytes(t, 64<<10)
	for i := 0; i < 3; i++ {
		if _, err := runner.Backup(ctx, repo, bytes.NewReader(data), testArchive, "tilecast-abc", []string{"tilecast", "tilecast-installation:abc"}, nil); err != nil {
			t.Fatal(err)
		}
	}
	// A snapshot of another installation and one of other software.
	if _, err := runner.Backup(ctx, repo, bytes.NewReader(data), testArchive, "tilecast-def", []string{"tilecast", "tilecast-installation:def"}, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := runner.Backup(ctx, repo, bytes.NewReader(data), "documents.tar", "office-nas", []string{"nightly"}, nil); err != nil {
		t.Fatal(err)
	}
	protected, err := runner.Backup(ctx, repo, bytes.NewReader(data), testArchive, "tilecast-abc", []string{"tilecast", "tilecast-installation:abc", "tilecast-protected"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	removed, err := runner.Forget(ctx, repo, "tilecast-abc", "tilecast-installation:abc", "tilecast-protected", Retention{KeepDaily: 1})
	if err != nil {
		t.Fatalf("Forget: %v", err)
	}
	if removed != 2 {
		t.Fatalf("removed %d snapshots, want 2", removed)
	}
	for host, want := range map[string]int{"tilecast-abc": 2, "tilecast-def": 1, "office-nas": 1} {
		snapshots, err := runner.Snapshots(ctx, repo, host, nil)
		if err != nil || len(snapshots) != want {
			t.Fatalf("%s has %d snapshots, want %d (%v)", host, len(snapshots), want, err)
		}
	}
	remaining, _ := runner.Snapshots(ctx, repo, "tilecast-abc", []string{"tilecast-protected"})
	if len(remaining) != 1 || remaining[0].ID != protected.SnapshotID {
		t.Fatal("retention removed a protected snapshot")
	}
	if err := runner.Prune(ctx, repo); err != nil {
		t.Fatalf("Prune: %v", err)
	}
}

func TestCorruptionIsFoundByAFullCheck(t *testing.T) {
	runner := testRunner(t)
	ctx := context.Background()
	repo, root := localRepository(t, "correct horse battery staple")
	if _, err := runner.Init(ctx, repo); err != nil {
		t.Fatal(err)
	}
	if _, err := runner.Backup(ctx, repo, bytes.NewReader(archiveBytes(t, 2<<20)), testArchive, "tilecast-abc", []string{"tilecast"}, nil); err != nil {
		t.Fatal(err)
	}
	// Flip bytes in every pack file.
	err := filepath.WalkDir(filepath.Join(root, "repo", "data"), func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		if err := os.Chmod(path, 0o600); err != nil {
			return err
		}
		file, err := os.OpenFile(path, os.O_RDWR, 0)
		if err != nil {
			return err
		}
		defer file.Close()
		_, err = file.WriteAt([]byte("corrupt"), 100)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := runner.Check(ctx, repo, true); !errors.Is(err, ErrCorrupt) {
		t.Fatalf("full check of a corrupt repository = %v", err)
	}
}

func TestUnavailableRepositoryAndBinary(t *testing.T) {
	runner := testRunner(t)
	ctx := context.Background()
	repo := Repository{Destination: Destination{Type: BackendLocal, Local: &Local{Root: "/nonexistent-tilecast-root", Directory: "repo"}}, PasswordFile: "/nonexistent-tilecast-root/password"}
	if _, err := runner.RepositoryID(ctx, repo); err == nil {
		t.Fatal("a missing repository answered")
	}
	missing := *runner
	missing.Binary = "/nonexistent/restic"
	if _, err := missing.Version(ctx); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("missing binary = %v", err)
	}
}

func TestInvocationIsFixedAndCarriesNoSecrets(t *testing.T) {
	runner := &Runner{Binary: "/usr/bin/restic", SSH: "/usr/bin/ssh", Home: "/var/lib/tilecast/restic", CacheDir: "/var/lib/tilecast/restic/cache", TempDir: "/var/lib/tilecast/restic/tmp",
		Resolve: func(string) ([]netipAddr, error) { return []netipAddr{mustAddr("192.168.1.20")}, nil }}
	repo := Repository{
		Destination:  Destination{Type: BackendS3, S3: &S3{Endpoint: "https://s3.example.org", Bucket: "signage", Prefix: "tilecast"}},
		PasswordFile: "/etc/tilecast/secrets/restic_password", S3AccessKeyID: "AKIDEXAMPLE", S3SecretAccessKey: "wJalrXUtnFEMI/K7MDENG",
	}
	cmd, err := runner.command(context.Background(), repo, "snapshots", "--json")
	if err != nil {
		t.Fatal(err)
	}
	for _, arg := range cmd.Args {
		if strings.Contains(arg, "wJalrXUtnFEMI") || strings.Contains(arg, "AKIDEXAMPLE") {
			t.Fatalf("a credential is on the command line: %v", cmd.Args)
		}
	}
	for _, variable := range cmd.Env {
		name := strings.SplitN(variable, "=", 2)[0]
		switch name {
		case "PATH", "HOME", "TMPDIR", "LC_ALL", "RESTIC_PASSWORD_FILE", "RESTIC_CACHE_DIR", "RESTIC_PROGRESS_FPS", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY":
		default:
			t.Fatalf("unexpected environment variable %s", name)
		}
	}
	if cmd.Args[2] != "s3:https://s3.example.org/signage/tilecast" {
		t.Fatalf("repository = %q", cmd.Args[2])
	}
	// The metadata service and this host are refused before Restic runs.
	for _, address := range []string{"169.254.169.254", "127.0.0.1", "::1", "0.0.0.0", "224.0.0.1"} {
		runner.Resolve = func(string) ([]netipAddr, error) { return []netipAddr{mustAddr(address)}, nil }
		if _, err := runner.command(context.Background(), repo, "snapshots"); !errors.Is(err, ErrInvalid) {
			t.Errorf("%s was not refused: %v", address, err)
		}
	}
}

func TestDestinationValidation(t *testing.T) {
	roots := []string{"/mnt/backup"}
	valid := []Destination{
		{Type: BackendLocal, Local: &Local{Root: "/mnt/backup", Directory: "tilecast"}},
		{Type: BackendS3, S3: &S3{Endpoint: "https://s3.us-east-1.amazonaws.com", Bucket: "signage-backups", Region: "us-east-1"}},
	}
	for _, destination := range valid {
		if err := destination.Validate(roots); err != nil {
			t.Errorf("%+v: %v", destination, err)
		}
	}
	invalid := []Destination{
		{Type: BackendLocal, Local: &Local{Root: "/etc", Directory: "tilecast"}},
		{Type: BackendLocal, Local: &Local{Root: "/mnt/backup", Directory: "../etc"}},
		{Type: BackendS3, S3: &S3{Endpoint: "http://s3.example.org", Bucket: "signage"}},
		{Type: BackendS3, S3: &S3{Endpoint: "https://169.254.169.254", Bucket: "signage"}},
		{Type: BackendS3, S3: &S3{Endpoint: "https://s3.example.org/path", Bucket: "signage"}},
		{Type: BackendS3, S3: &S3{Endpoint: "https://s3.example.org", Bucket: "signage", Prefix: "../../x"}},
		{Type: BackendSFTP, SFTP: &SFTP{Host: "localhost", Port: 22, User: "backup", Path: "/srv", HostKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl"}},
		{Type: BackendSFTP, SFTP: &SFTP{Host: "nas.example.org", Port: 22, User: "backup;rm", Path: "/srv", HostKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl"}},
		{Type: BackendSFTP, SFTP: &SFTP{Host: "nas.example.org", Port: 22, User: "backup", Path: "/srv", HostKey: "not a key"}},
		{Type: "rclone"},
	}
	for _, destination := range invalid {
		if err := destination.Validate(roots); !errors.Is(err, ErrInvalid) {
			t.Errorf("%+v was accepted", destination)
		}
	}
	for _, root := range []string{"/", "/etc/tilecast", "/var/lib/docker/volumes", "relative", "/mnt/../etc"} {
		if err := CheckRoot(root); err == nil {
			t.Errorf("root %q was accepted", root)
		}
	}
}

type failingReader struct{}

func (*failingReader) Read([]byte) (int, error) {
	return 0, errors.New("the Server volume disappeared")
}

func hasTag(tags []string, tag string) bool {
	for _, value := range tags {
		if value == tag {
			return true
		}
	}
	return false
}

// A replacement host lists the snapshots of every host to find the
// installations a repository holds.
func TestSnapshotsOfEveryHost(t *testing.T) {
	runner := testRunner(t)
	ctx := context.Background()
	repo, _ := localRepository(t, "correct horse battery staple")
	if _, err := runner.Init(ctx, repo); err != nil {
		t.Fatal(err)
	}
	for _, host := range []string{"tilecast-abc", "tilecast-def"} {
		if _, err := runner.Backup(ctx, repo, bytes.NewReader([]byte(host)), "tilecast-recovery.json", host, []string{"tilecast", "tilecast-recovery"}, nil); err != nil {
			t.Fatal(err)
		}
	}
	every, err := runner.Snapshots(ctx, repo, "", []string{"tilecast-recovery"})
	if err != nil || len(every) != 2 {
		t.Fatalf("every host = %+v, %v", every, err)
	}
	one, err := runner.Snapshots(ctx, repo, "tilecast-def", []string{"tilecast-recovery"})
	if err != nil || len(one) != 1 || one[0].Hostname != "tilecast-def" {
		t.Fatalf("one host = %+v, %v", one, err)
	}
	if _, err := runner.Snapshots(ctx, repo, "Not A Host", nil); !errors.Is(err, ErrInvalid) {
		t.Fatalf("invalid host = %v", err)
	}
}
