package backup

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestActivationRollsBackBothTreesOnFailure(t *testing.T) {
	root := t.TempDir()
	media, updates := filepath.Join(root, "media"), filepath.Join(root, "updates")
	for _, dir := range []string{media, updates, media + stagingSuffix} {
		if err := os.Mkdir(dir, 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "file"), []byte(dir), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	// The updates staging tree is absent: media activates first, then the
	// updates swap fails after setting aside the live tree.
	if err := activateStagedFiles(media, updates); err == nil || errors.Is(err, ErrRollbackFailed) {
		t.Fatalf("expected an activation failure with successful rollback: %v", err)
	}
	for _, dir := range []string{media, updates} {
		data, err := os.ReadFile(filepath.Join(dir, "file"))
		if err != nil || string(data) != dir {
			t.Fatalf("%s not restored: %s, %v", dir, data, err)
		}
	}
}

func TestActivationReportsFileRollbackFailure(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root can remove read-only directories")
	}
	root := t.TempDir()
	media, updates := filepath.Join(root, "media"), filepath.Join(root, "updates")
	for _, dir := range []string{media, updates, media + stagingSuffix} {
		if err := os.Mkdir(dir, 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "file"), []byte(dir), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Chmod(media+stagingSuffix, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(media, 0o750); _ = os.Chmod(media+stagingSuffix, 0o750) })
	if err := activateStagedFiles(media, updates); !errors.Is(err, ErrRollbackFailed) {
		t.Fatalf("expected rollback failure, got %v", err)
	}
	if data, err := os.ReadFile(filepath.Join(media+preRestoreSuffix, "file")); err != nil || string(data) != media {
		t.Fatalf("previous tree not retained: %s, %v", data, err)
	}
	if err := os.Chmod(media, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := rollbackActivatedFiles(media, updates); err != nil {
		t.Fatal(err)
	}
}
