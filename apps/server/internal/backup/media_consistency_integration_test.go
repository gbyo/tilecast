package backup

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/database"
)

func TestMediaArchivePath(t *testing.T) {
	for key, want := range map[string]string{
		"originals/a/original.jpg": "media/originals/a/original.jpg",
		"variants/a/b.mp4":         "media/variants/a/b.mp4",
		"thumbnails/a/b.jpg":       "media/thumbnails/a/b.jpg",
		"updates/x":                "",
		"originals":                "",
	} {
		got, ok := mediaArchivePath(key)
		if got != want || ok != (want != "") {
			t.Errorf("mediaArchivePath(%q) = %q, %v; want %q", key, got, ok, want)
		}
	}
}

type mediaBackupEnv struct {
	ctx    context.Context
	pool   *pgxpool.Pool
	owner  uuid.UUID
	org    uuid.UUID
	media  string
	create func(progress func(string, int)) (CreateResult, error)
}

func newMediaBackupEnv(t *testing.T) *mediaBackupEnv {
	t.Helper()
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	lockPool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(lockPool.Close)
	lock, err := lockPool.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(lock.Release)
	if _, err = lock.Exec(ctx, `SELECT pg_advisory_lock(7421999)`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { lock.Exec(ctx, `SELECT pg_advisory_unlock(7421999)`) }) //nolint:errcheck
	if err = database.Migrate(ctx, databaseURL); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err = pool.Exec(ctx, `TRUNCATE organization_settings, users, backup_jobs, backup_archives CASCADE`); err != nil {
		t.Fatal(err)
	}
	owner, err := auth.NewService(pool, time.Hour).Setup(ctx, auth.SetupInput{OrganizationName: "Media Consistency", OwnerName: "Owner", Username: "owner", Password: "correct horse battery staple"})
	if err != nil {
		t.Fatal(err)
	}
	env := &mediaBackupEnv{ctx: ctx, pool: pool, owner: owner.User.ID}
	if err = pool.QueryRow(ctx, `SELECT id FROM organization_settings`).Scan(&env.org); err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	env.media = filepath.Join(root, "media")
	updates, backups := filepath.Join(root, "updates"), filepath.Join(root, "backups")
	for _, dir := range []string{env.media, updates, backups} {
		if err = os.MkdirAll(dir, 0o750); err != nil {
			t.Fatal(err)
		}
	}
	env.create = func(progress func(string, int)) (CreateResult, error) {
		return Create(ctx, CreateOptions{DB: pool, MediaRoot: env.media, UpdatesRoot: updates, BackupRoot: backups, Kind: KindManual, Progress: progress})
	}
	return env
}

// image adds a ready asset with an original variant and, when withFile is set,
// the file on disk. It returns the asset ID and the file's path.
func (e *mediaBackupEnv) image(t *testing.T, withFile bool) (uuid.UUID, string) {
	t.Helper()
	asset, variant := uuid.New(), uuid.New()
	key := "originals/" + asset.String() + "/original.jpg"
	if _, err := e.pool.Exec(e.ctx, `INSERT INTO assets(id,organization_id,name,type,original_filename,detected_mime_type,sha256,original_size,processing_status,created_by) VALUES($1,$2,'Photo','image','photo.jpg','image/jpeg',''::bytea,3,'ready',$3)`, asset, e.org, e.owner); err != nil {
		t.Fatal(err)
	}
	if _, err := e.pool.Exec(e.ctx, `INSERT INTO asset_variants(id,asset_id,kind,storage_provider,storage_key,mime_type,file_size,sha256) VALUES($1,$2,'original','local',$3,'image/jpeg',3,''::bytea)`, variant, asset, key); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(e.media, filepath.FromSlash(key))
	if withFile {
		if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("jpg"), 0o640); err != nil {
			t.Fatal(err)
		}
	}
	return asset, path
}

// A deletion that finishes after the database snapshot removes the file before
// the walk. The first capture must be rejected and the next one must succeed
// without the deleted asset.
func TestBackupRecapturesWhenADeletionFinishesMidBackup(t *testing.T) {
	env := newMediaBackupEnv(t)
	kept, _ := env.image(t, true)
	deleted, deletedPath := env.image(t, true)
	snapshots := 0
	result, err := env.create(func(phase string, _ int) {
		if phase == "database_snapshot" {
			snapshots++
		}
		if phase == "archiving_"+ComponentMediaOriginals && snapshots == 1 {
			// What the media worker does once a deletion is queued.
			if _, err := env.pool.Exec(env.ctx, `DELETE FROM assets WHERE id=$1`, deleted); err != nil {
				t.Error(err)
			}
			if err := os.Remove(deletedPath); err != nil {
				t.Error(err)
			}
		}
	})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if snapshots != 2 {
		t.Fatalf("snapshots = %d, want a second capture after the deletion", snapshots)
	}
	listed, err := Verify(env.ctx, result.Path, Limits{})
	if err != nil {
		t.Fatalf("verify: %v", err)
	}
	var originals, sawDeleted bool
	for _, file := range listed.Manifest.Files {
		if strings.HasSuffix(file.Path, "/"+kept.String()+"/original.jpg") {
			originals = true
		}
		if strings.Contains(file.Path, deleted.String()) {
			sawDeleted = true
		}
	}
	if !originals || sawDeleted {
		t.Fatalf("archive holds kept=%v deleted=%v", originals, sawDeleted)
	}
}

func TestBackupFailsWhenDeletionsKeepRacingTheWalk(t *testing.T) {
	env := newMediaBackupEnv(t)
	type pending struct {
		asset uuid.UUID
		path  string
	}
	var queue []pending
	for range maxCaptureAttempts {
		asset, path := env.image(t, true)
		queue = append(queue, pending{asset, path})
	}
	_, err := env.create(func(phase string, _ int) {
		if phase == "archiving_"+ComponentMediaOriginals && len(queue) > 0 {
			next := queue[0]
			queue = queue[1:]
			if _, err := env.pool.Exec(env.ctx, `DELETE FROM assets WHERE id=$1`, next.asset); err != nil {
				t.Error(err)
			}
			_ = os.Remove(next.path)
		}
	})
	if err == nil || !errors.Is(err, errMediaChanged) {
		t.Fatalf("create = %v, want errMediaChanged", err)
	}
	if entries, _ := os.ReadDir(filepath.Join(filepath.Dir(env.media), "backups", "tmp")); len(entries) != 0 {
		t.Fatalf("a failed backup left %d file(s) in its workspace", len(entries))
	}
}

// A file that was already missing before the backup is not something another
// capture can fix, so it does not fail the backup.
func TestBackupToleratesAFileThatWasAlreadyMissing(t *testing.T) {
	env := newMediaBackupEnv(t)
	env.image(t, false)
	if _, err := env.create(nil); err != nil {
		t.Fatalf("create: %v", err)
	}
}

func TestArchiveDirectoryRetriesWhenEnumeratedFileDisappears(t *testing.T) {
	root := t.TempDir()
	file := filepath.Join(root, "media.jpg")
	if err := os.WriteFile(file, []byte("jpg"), 0o640); err != nil {
		t.Fatal(err)
	}
	// The exclusion callback runs after enumeration but before entry.Info.
	// No archive writer is needed because the walk fails before adding a file.
	component := fileComponent{
		name: "media",
		root: root,
		exclude: func(rel string) bool {
			if err := os.Remove(filepath.Join(root, rel)); err != nil {
				t.Fatal(err)
			}
			return false
		},
	}
	if _, err := archiveDirectory(context.Background(), nil, component); !errors.Is(err, errMediaChanged) {
		t.Fatalf("archiveDirectory = %v, want errMediaChanged", err)
	}
}

func TestBackupDoesNotTolerateNewlyUnlinkedActiveVariant(t *testing.T) {
	env := newMediaBackupEnv(t)
	asset, file := env.image(t, true)
	snapshots := 0
	_, err := env.create(func(phase string, _ int) {
		if phase == "database_snapshot" {
			snapshots++
			if snapshots == 2 {
				// The worker finishes recording the unlink before recapture.
				if _, err := env.pool.Exec(env.ctx, `UPDATE asset_variants SET deleted_at=now() WHERE asset_id=$1`, asset); err != nil {
					t.Error(err)
				}
			}
		}
		if phase == "archiving_"+ComponentMediaOriginals && snapshots == 1 {
			// The file is gone but its variant still appears active.
			if err := os.Remove(file); err != nil {
				t.Error(err)
			}
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	if snapshots != 2 {
		t.Fatalf("snapshots=%d, want recapture despite the still-active variant", snapshots)
	}
}
