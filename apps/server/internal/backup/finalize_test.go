package backup

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/tilecast/tilecast/apps/server/internal/database"
)

func TestFinalizePartialRenamesOnlyAPartialArchive(t *testing.T) {
	dir := t.TempDir()
	partial := filepath.Join(dir, "tilecast-backup-20261201T000000Z.tar"+PartialSuffix)
	if err := os.WriteFile(partial, []byte("archive"), 0o640); err != nil {
		t.Fatal(err)
	}
	final, err := FinalizePartial(partial)
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Base(final) != "tilecast-backup-20261201T000000Z.tar" {
		t.Fatalf("final = %s", final)
	}
	if _, err := os.Stat(partial); !os.IsNotExist(err) {
		t.Fatalf("the partial file remains: %v", err)
	}
	if _, err := os.Stat(final); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"tilecast-backup-20261201T000000Z.tar", "other.partial"} {
		if _, err := FinalizePartial(filepath.Join(dir, name)); err == nil {
			t.Fatalf("%s was finalized", name)
		}
	}
}

// A verified archive that the Supervisor stages is registered as complete,
// so Studio lists it as restorable instead of "unrecognized".
func TestRegisterVerifiedListsTheArchiveAsVerified(t *testing.T) {
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	if err := database.Migrate(ctx, databaseURL); err != nil {
		t.Fatal(err)
	}
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	root := t.TempDir()
	const name = "tilecast-backup-20261201T000000Z.tar"
	if err := os.WriteFile(filepath.Join(root, name), []byte("archive"), 0o640); err != nil {
		t.Fatal(err)
	}
	service, err := NewService(pool, root, nil)
	if err != nil {
		t.Fatal(err)
	}
	result := VerifyResult{
		Manifest:      Manifest{TilecastVersion: "0.28.0", SchemaVersion: 101, InstallationID: "7c0f4f4e-0000-4000-8000-000000000001", OrganizationName: "Test", CreatedAt: time.Now().UTC()},
		ArchiveSHA256: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		SizeBytes:     7,
	}
	if err := service.RegisterVerified(ctx, name, result); err != nil {
		t.Fatal(err)
	}
	// Reconciling the root must keep the registered metadata through its
	// sidecar, not replace it with an unrecognized placeholder.
	if err := service.ReconcileDisk(ctx); err != nil {
		t.Fatal(err)
	}
	archives, err := service.List(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, archive := range archives {
		if archive.FileName != name {
			continue
		}
		if archive.Status != "complete" || archive.Verification != "verified" || archive.Kind != KindImported || archive.InstallationID != result.Manifest.InstallationID {
			t.Fatalf("archive = %+v", archive)
		}
		return
	}
	t.Fatal("the archive is not listed")
}
