package backup

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/database"
	"github.com/tilecast/tilecast/apps/server/internal/updates"
)

func TestRestorePlayerUpdatesAndPreRestoreSafetyArchive(t *testing.T) {
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	// TestMain provisions an isolated package database; do not retain rows
	// from other backup tests in the archives.
	if _, err := pool.Exec(ctx, `TRUNCATE organization_settings,users,player_releases,backup_jobs CASCADE`); err != nil {
		t.Fatal(err)
	}
	if _, err := auth.NewService(pool, time.Hour).Setup(ctx, auth.SetupInput{OrganizationName: "Update Restore", OwnerName: "Owner", Username: "owner", Password: "correct horse battery staple"}); err != nil {
		t.Fatal(err)
	}

	root := t.TempDir()
	mediaRoot, updatesRoot, backupRoot := filepath.Join(root, "media"), filepath.Join(root, "updates"), filepath.Join(root, "backups")
	if err := os.MkdirAll(mediaRoot, 0o750); err != nil {
		t.Fatal(err)
	}
	publicKey, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	service, err := updates.NewService(pool, nil, updates.Config{
		Root: updatesRoot, TrustedPublicKey: base64.StdEncoding.EncodeToString(publicKey), MaxAPKBytes: 1024,
	})
	if err != nil {
		t.Fatal(err)
	}
	clock := time.Now().UTC().Add(-time.Hour)
	create := func() CreateResult {
		t.Helper()
		clock = clock.Add(time.Minute)
		result, err := Create(ctx, CreateOptions{
			DB: pool, MediaRoot: mediaRoot, UpdatesRoot: updatesRoot, BackupRoot: backupRoot,
			Kind: KindManual, Clock: func() time.Time { return clock },
		})
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	apply := func(path string, skipSafety bool) ApplyResult {
		t.Helper()
		result, err := Apply(ctx, ApplyOptions{
			DB: pool, DatabaseURL: databaseURL, MediaRoot: mediaRoot, UpdatesRoot: updatesRoot,
			BackupRoot: backupRoot, ArchivePath: path, SkipPreRestoreBackup: skipSafety,
		})
		pool.Reset()
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	upload := func(version string, code int64) (updates.ImportedRelease, []byte, []byte, string) {
		t.Helper()
		artifact := []byte("appimage " + version)
		manifest := updates.Manifest{
			SchemaVersion: 1, Product: "tilecast-player", Platform: updates.PlatformLinux,
			VersionName: version, VersionCode: code, Channel: "stable",
			ArtifactAssetName: updates.LinuxArtifactName, ArtifactSizeBytes: int64(len(artifact)),
			ArtifactSHA256: fmt.Sprintf("%x", sha256.Sum256(artifact)),
		}
		raw, err := json.MarshalIndent(manifest, "", "  ")
		if err != nil {
			t.Fatal(err)
		}
		signature := []byte(base64.StdEncoding.EncodeToString(ed25519.Sign(privateKey, raw)))
		path := filepath.Join(t.TempDir(), updates.LinuxArtifactName)
		if err := os.WriteFile(path, artifact, 0o600); err != nil {
			t.Fatal(err)
		}
		result, err := service.ImportUpload(ctx, path, updates.LinuxArtifactName, raw, signature, nil)
		if err != nil {
			t.Fatal(err)
		}
		return result, raw, signature, path
	}

	// The first archive predates the directly uploaded release.
	providerRelease, _, _, _ := upload("0.12.0", 12)
	if _, err := pool.Exec(ctx, `UPDATE player_releases SET source='github',github_release_id=123,github_tag='v0.12.0',apk_download_url='https://example.com/release' WHERE id=$1`, providerRelease.ID); err != nil {
		t.Fatal(err)
	}
	baseline := create()
	direct, raw, sig, uploadPath := upload("0.13.0", 13)
	// Migration 00105 left pre-existing Linux and Android rows with a NULL
	// manifest_bytes value. Preserve their original detached signature.
	if _, err := pool.Exec(ctx, `UPDATE player_releases SET manifest_bytes=NULL WHERE id=$1`, direct.ID); err != nil {
		t.Fatal(err)
	}
	deploymentID := uuid.New()
	if _, err := pool.Exec(ctx, `INSERT INTO update_deployments(id,release_id,name,mode) VALUES($1,$2,'Direct update','download_only')`, deploymentID, direct.ID); err != nil {
		t.Fatal(err)
	}
	regular := create()
	if regular.Manifest.FormatVersion != 2 {
		t.Fatal("changed restore semantics must not produce a format-v1 archive")
	}
	if c, _ := regular.Manifest.Component(ComponentPlayerUpdates); c.FileCount != 0 {
		t.Fatal("regular backup must omit all update artifacts")
	}
	checkRelease := func(id uuid.UUID, cache, verification string) {
		t.Helper()
		var gotCache, gotVerification string
		var downloaded int64
		if err := pool.QueryRow(ctx, `SELECT cache_status,verification_status,cache_downloaded_bytes FROM player_releases WHERE id=$1`, id).Scan(&gotCache, &gotVerification, &downloaded); err != nil {
			t.Fatal(err)
		}
		if gotCache != cache || gotVerification != verification || (cache == "missing" && downloaded != 0) {
			t.Fatalf("release %s: cache=%s verification=%s bytes=%d; want %s/%s", id, gotCache, gotVerification, downloaded, cache, verification)
		}
	}
	checkDeployment := func() {
		t.Helper()
		var releaseID uuid.UUID
		if err := pool.QueryRow(ctx, `SELECT release_id FROM update_deployments WHERE id=$1`, deploymentID).Scan(&releaseID); err != nil || releaseID != direct.ID {
			t.Fatalf("deployment release ID=%s, err=%v", releaseID, err)
		}
	}
	// Verify regular backup did not mutate live rows. Apply must reset both.
	checkRelease(direct.ID, "cached", "verified")
	checkRelease(providerRelease.ID, "cached", "verified")
	result := apply(regular.Path, false)
	checkRelease(direct.ID, "missing", "verified_manifest")
	checkRelease(providerRelease.ID, "missing", "verified_manifest")
	checkDeployment()
	directPath := filepath.Join(updatesRoot, updates.ArtifactFileName(direct.ID, updates.FamilyElectronLinux))
	if _, err := os.Stat(directPath); !os.IsNotExist(err) {
		t.Fatalf("regular restore left direct artifact: %v", err)
	}
	safetyPath := filepath.Join(backupRoot, result.PreRestoreBackup)
	safety, err := Verify(ctx, safetyPath, Limits{})
	if err != nil {
		t.Fatal(err)
	}
	component, _ := safety.Manifest.Component(ComponentPlayerUpdates)
	if component.FileCount != 1 {
		t.Fatalf("safety archive must include only the direct upload, got %d files", component.FileCount)
	}

	// A differently signed manifest with the same artifact must not recover
	// a legacy row. The original bytes/signature recover it in place.
	changed := append(bytes.Clone(raw), '\n')
	changedSig := []byte(base64.StdEncoding.EncodeToString(ed25519.Sign(privateKey, changed)))
	if _, err := service.ImportUpload(ctx, uploadPath, updates.LinuxArtifactName, changed, changedSig, nil); err == nil {
		t.Fatal("different signed manifest recovered legacy release")
	}
	recovered, err := service.ImportUpload(ctx, uploadPath, updates.LinuxArtifactName, raw, sig, nil)
	if err != nil || recovered.ID != direct.ID || recovered.Duplicate {
		t.Fatalf("legacy upload recovery: %+v %v", recovered, err)
	}
	var stored []byte
	if err := pool.QueryRow(ctx, `SELECT manifest_bytes FROM player_releases WHERE id=$1`, direct.ID).Scan(&stored); err != nil || !bytes.Equal(stored, raw) {
		t.Fatalf("recovered signed bytes not persisted: %v", err)
	}
	checkRelease(direct.ID, "cached", "verified")
	checkDeployment()

	// Restore a point before the direct upload, then restore the safety
	// archive. It must bring the original package and deployment back,
	// while the omitted provider-backed release remains missing.
	apply(baseline.Path, true)
	var exists bool
	if err := pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM player_releases WHERE id=$1)`, direct.ID).Scan(&exists); err != nil || exists {
		t.Fatalf("pre-upload restore retained the direct row: %v %v", exists, err)
	}
	apply(safetyPath, true)
	checkRelease(direct.ID, "cached", "verified")
	checkRelease(providerRelease.ID, "missing", "verified_manifest")
	checkDeployment()
	data, err := os.ReadFile(directPath)
	if err != nil || string(data) != "appimage 0.13.0" {
		t.Fatalf("safety restore lost direct artifact: %q %v", data, err)
	}
}
