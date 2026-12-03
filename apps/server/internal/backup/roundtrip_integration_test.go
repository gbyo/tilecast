package backup

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/database"
)

// A backup of an installation restores onto the same installation. The
// rebuilt schema already holds the rows that migrations seed, so the
// restore must replace them with the archived rows.
func TestBackupRestoresOntoTheSameInstallation(t *testing.T) {
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	ctx := context.Background()
	lockPool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer lockPool.Close()
	lock, err := lockPool.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Release()
	if _, err = lock.Exec(ctx, `SELECT pg_advisory_lock(7421999)`); err != nil {
		t.Fatal(err)
	}
	defer lock.Exec(ctx, `SELECT pg_advisory_unlock(7421999)`) //nolint:errcheck
	if err = database.Migrate(ctx, databaseURL); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err = pool.Exec(ctx, `TRUNCATE organization_settings, users, backup_jobs, backup_archives CASCADE`); err != nil {
		t.Fatal(err)
	}
	if _, err = auth.NewService(pool, time.Hour).Setup(ctx, auth.SetupInput{OrganizationName: "Round Trip", OwnerName: "Owner", Username: "owner", Password: "correct horse battery staple"}); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, `INSERT INTO activity_retention_settings(singleton, raw_event_days) VALUES (TRUE, 45)
		ON CONFLICT (singleton) DO UPDATE SET raw_event_days = 45`); err != nil {
		t.Fatal(err)
	}

	root := t.TempDir()
	dirs := map[string]string{}
	for _, name := range []string{"media", "updates", "backups"} {
		dirs[name] = filepath.Join(root, name)
		if err := os.MkdirAll(dirs[name], 0o750); err != nil {
			t.Fatal(err)
		}
	}
	created, err := Create(ctx, CreateOptions{DB: pool, MediaRoot: dirs["media"], UpdatesRoot: dirs["updates"], BackupRoot: dirs["backups"], Kind: KindManual})
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if _, err = pool.Exec(ctx, `UPDATE activity_retention_settings SET raw_event_days = 90 WHERE singleton`); err != nil {
		t.Fatal(err)
	}
	pool.Close()

	if _, err := Apply(ctx, ApplyOptions{
		DatabaseURL: databaseURL, MediaRoot: dirs["media"], UpdatesRoot: dirs["updates"], BackupRoot: dirs["backups"],
		ArchivePath: created.Path, SkipPreRestoreBackup: true,
	}); err != nil {
		t.Fatalf("restore: %v", err)
	}
	after, err := database.Open(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer after.Close()
	var days, users int
	if err := after.QueryRow(ctx, `SELECT raw_event_days, (SELECT count(*) FROM users) FROM activity_retention_settings WHERE singleton`).Scan(&days, &users); err != nil {
		t.Fatal(err)
	}
	if days != 45 || users != 1 {
		t.Fatalf("after restore: raw_event_days %d, users %d; want the archived 45 and 1", days, users)
	}
}
