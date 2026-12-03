package secrets

import (
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

func newStore(t *testing.T) (*Store, string) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "secrets")
	store, err := Create(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { store.Close() })
	return store, dir
}

func TestEnsureCreatesOnceAndNeverReplaces(t *testing.T) {
	store, dir := newStore(t)
	created, err := store.Ensure(PresentationNetworkKey, 32)
	if err != nil || !created {
		t.Fatalf("Ensure = %v, %v", created, err)
	}
	first, err := store.Read(PresentationNetworkKey)
	if err != nil || len(first) != 64 {
		t.Fatalf("Read = %d bytes, %v", len(first), err)
	}
	created, err = store.Ensure(PresentationNetworkKey, 32)
	if err != nil || created {
		t.Fatalf("second Ensure = %v, %v", created, err)
	}
	second, _ := store.Read(PresentationNetworkKey)
	if string(first) != string(second) {
		t.Fatal("Ensure replaced an existing secret")
	}
	info, err := os.Stat(filepath.Join(dir, PresentationNetworkKey))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("secret mode = %v, %v", info.Mode(), err)
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 1 {
		t.Fatalf("secret directory contains unexpected files: %v, %v", entries, err)
	}
}

func TestConcurrentEnsurePublishesOneCompleteSecret(t *testing.T) {
	store, dir := newStore(t)
	const writers = 24
	var wg sync.WaitGroup
	created := make(chan bool, writers)
	begin := make(chan struct{})
	for range writers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-begin
			writer, err := Open(dir)
			if err != nil {
				t.Error(err)
				return
			}
			defer writer.Close()
			won, err := writer.Ensure(PostgresPassword, 32)
			if err != nil {
				t.Error(err)
				return
			}
			created <- won
			if value, err := writer.Read(PostgresPassword); err != nil || len(value) != 64 {
				t.Errorf("secret read after Ensure: length = %d, error = %v", len(value), err)
			}
		}()
	}
	close(begin)
	wg.Wait()
	close(created)
	winners := 0
	for won := range created {
		if won {
			winners++
		}
	}
	if winners != 1 {
		t.Fatalf("successful creators = %d, want 1", winners)
	}
	if value, err := store.Read(PostgresPassword); err != nil || len(value) != 64 {
		t.Fatalf("final secret: length = %d, error = %v", len(value), err)
	}
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 1 {
		t.Fatalf("secret directory contains unexpected files: %v, %v", entries, err)
	}
}

func TestOpenRefusesUnsafeDirectories(t *testing.T) {
	parent := t.TempDir()
	open := filepath.Join(parent, "open")
	if err := os.Mkdir(open, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(open, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(open); !errors.Is(err, ErrUnsafeDirectory) {
		t.Fatalf("Open(0755) = %v", err)
	}
	private := filepath.Join(parent, "private")
	if err := os.Mkdir(private, 0o700); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(parent, "link")
	if err := os.Symlink(private, link); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(link); !errors.Is(err, ErrUnsafeDirectory) {
		t.Fatalf("Open(symlink) = %v", err)
	}
}

func TestReadRefusesSymlinksAndLooseFiles(t *testing.T) {
	store, dir := newStore(t)
	outside := filepath.Join(t.TempDir(), "outside")
	if err := os.WriteFile(outside, []byte("stolen"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, PostgresPassword)); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Read(PostgresPassword); !errors.Is(err, ErrUnsafeFile) {
		t.Fatalf("Read(symlink) = %v", err)
	}
	// Ensure must not follow the link and must not replace it.
	if _, err := store.Ensure(PostgresPassword, 32); !errors.Is(err, ErrUnsafeFile) {
		t.Fatalf("Ensure(symlink) = %v", err)
	}
	if content, _ := os.ReadFile(outside); string(content) != "stolen" {
		t.Fatal("Ensure wrote through a symbolic link")
	}

	loose := filepath.Join(dir, "loose")
	if err := os.WriteFile(loose, []byte("value"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(loose, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Read("loose"); !errors.Is(err, ErrUnsafeFile) {
		t.Fatalf("Read(0644) = %v", err)
	}
}

func TestNamesCannotTraverse(t *testing.T) {
	store, _ := newStore(t)
	for _, name := range []string{"../passwd", "a/b", "", ".hidden", "UPPER"} {
		if _, err := store.Read(name); err == nil {
			t.Fatalf("Read(%q) succeeded", name)
		}
		if _, err := store.Ensure(name, 32); err == nil {
			t.Fatalf("Ensure(%q) succeeded", name)
		}
	}
}

func TestReplaceIsLimitedToTheSetupCode(t *testing.T) {
	store, dir := newStore(t)
	if err := store.Put(SetupCode, []byte("first")); err != nil {
		t.Fatal(err)
	}
	if err := store.Put(SetupCode, []byte("again")); !errors.Is(err, os.ErrExist) {
		t.Fatalf("Put over an existing secret: %v", err)
	}
	if err := store.Replace(SetupCode, []byte("second")); err != nil {
		t.Fatal(err)
	}
	if value, err := store.Read(SetupCode); err != nil || string(value) != "second" {
		t.Fatalf("Read = %q, %v", value, err)
	}
	info, err := os.Stat(filepath.Join(dir, SetupCode))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("mode = %v, %v", info.Mode(), err)
	}
	if _, err := store.Ensure(PostgresPassword, 32); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{PostgresPassword, PresentationNetworkKey, "../escape"} {
		if err := store.Replace(name, []byte("x")); err == nil {
			t.Errorf("Replace(%s) succeeded", name)
		}
	}
	// A symbolic link in place of the secret is not followed or replaced.
	if err := os.Remove(filepath.Join(dir, SetupCode)); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/etc/passwd", filepath.Join(dir, SetupCode)); err != nil {
		t.Fatal(err)
	}
	if err := store.Replace(SetupCode, []byte("x")); !errors.Is(err, ErrUnsafeFile) {
		t.Fatalf("Replace over a symlink: %v", err)
	}
}

func TestOffsiteCredentialsCanBeReplacedAndRolledBack(t *testing.T) {
	store, _ := newStore(t)
	for _, name := range []string{ResticPassword, ResticKnownHosts, ResticS3} {
		if err := store.Replace(name, []byte("initial")); err != nil {
			t.Fatalf("create %s: %v", name, err)
		}
		if err := store.Replace(name, []byte("updated")); err != nil {
			t.Fatalf("replace %s: %v", name, err)
		}
		if value, err := store.Read(name); err != nil || string(value) != "updated" {
			t.Fatalf("read %s: %v", name, err)
		}
		if err := store.Remove(name); err != nil || store.Exists(name) {
			t.Fatalf("remove %s: %v", name, err)
		}
	}
	// The SFTP client identity is created once and not rotated by a
	// repository configuration change.
	if err := store.Replace(ResticSSHKey, []byte("new identity")); err == nil {
		t.Fatal("the restic SSH private key can be replaced")
	}
	if err := store.Remove(ResticSSHKey); err == nil {
		t.Fatal("the restic SSH private key can be removed")
	}
}

// Writers racing to create the same secret each use their own temporary
// file: exactly one wins, every reader sees its value, and nothing is left
// behind.
func TestConcurrentEnsureKeepsOneValue(t *testing.T) {
	store, dir := newStore(t)
	const writers = 16
	var wg sync.WaitGroup
	created := make(chan bool, writers)
	for range writers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			ok, err := store.Ensure(ServerCredential, 32)
			if err != nil {
				t.Error(err)
			}
			created <- ok
		}()
	}
	wg.Wait()
	close(created)
	count := 0
	for ok := range created {
		if ok {
			count++
		}
	}
	if count != 1 {
		t.Fatalf("%d writers created the secret, want 1", count)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Name() != ServerCredential {
		t.Fatalf("directory holds %v", entries)
	}
}

func TestRemoveOnlyOptionalSecrets(t *testing.T) {
	store, _ := newStore(t)
	if err := store.Put(SMTPPassword, []byte("mail")); err != nil {
		t.Fatal(err)
	}
	if err := store.Remove(SMTPPassword); err != nil {
		t.Fatal(err)
	}
	if store.Exists(SMTPPassword) {
		t.Fatal("mail password still exists")
	}
	if err := store.Remove(SMTPPassword); err != nil {
		t.Fatalf("removing an absent optional secret = %v", err)
	}
	if _, err := store.Ensure(PostgresPassword, 32); err != nil {
		t.Fatal(err)
	}
	if err := store.Remove(PostgresPassword); err == nil {
		t.Fatal("the database password was removable")
	}
}
