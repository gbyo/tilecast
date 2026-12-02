package backup

import (
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/updates"
)

func TestBackupComponentsExcludePlayerUpdateArtifacts(t *testing.T) {
	components := backupComponents("/media")
	if len(components) != 3 {
		t.Fatalf("backup components = %d, want 3 durable media components", len(components))
	}
	for _, component := range components {
		if component.name == ComponentPlayerUpdates || component.prefix == updatesPrefix {
			t.Fatalf("cached Player updates must not be archived: %+v", component)
		}
	}
}

func TestArchiveDirectUploadRejectsMissingCorruptOrSymlinkedFile(t *testing.T) {
	root := t.TempDir()
	data := []byte("signed artifact")
	a := releaseArtifact{ID: uuid.New(), Family: updates.FamilyWindows, Size: int64(len(data)), SHA256: fmt.Sprintf("%x", sha256.Sum256(data))}
	path := filepath.Join(root, updates.ArtifactFileName(a.ID, a.Family))
	archive := func() error {
		_, err := archiveDirectUploads(context.Background(), newArchiveWriter(&bytes.Buffer{}), root, []releaseArtifact{a})
		return err
	}
	if err := archive(); err == nil {
		t.Fatal("missing direct upload was silently omitted")
	}
	if err := os.WriteFile(path, bytes.Repeat([]byte("x"), len(data)), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := archive(); err == nil {
		t.Fatal("corrupt direct upload was archived")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(t.TempDir(), "artifact")
	if err := os.WriteFile(target, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, path); err != nil {
		t.Fatal(err)
	}
	if err := archive(); err == nil {
		t.Fatal("symlinked direct upload was archived")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := archive(); err != nil {
		t.Fatalf("verified direct upload: %v", err)
	}
}
