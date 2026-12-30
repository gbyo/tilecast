package backup

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/database"
)

// An archive holds the job that made it, still running. A restored copy of
// that job must not start another backup, or block every later one.
func TestRestoreLeavesNoActiveJobBehind(t *testing.T) {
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
	root := t.TempDir()
	dirs := map[string]string{}
	for _, name := range []string{"media", "updates", "backups"} {
		dirs[name] = filepath.Join(root, name)
		if err := os.MkdirAll(dirs[name], 0o750); err != nil {
			t.Fatal(err)
		}
	}
	service, err := NewService(pool, dirs["backups"], NewGuard())
	if err != nil {
		t.Fatal(err)
	}
	worker := NewWorker(service, WorkerConfig{DatabaseURL: databaseURL, MediaRoot: dirs["media"], UpdatesRoot: dirs["updates"]}, slog.New(slog.DiscardHandler))
	archiveOf := func(kind Kind) Archive {
		t.Helper()
		archives, err := service.List(ctx)
		if err != nil {
			t.Fatal(err)
		}
		for _, archive := range archives {
			if archive.Kind == kind {
				return archive
			}
		}
		t.Fatalf("no %s archive in %+v", kind, archives)
		return Archive{}
	}
	restore := func(archive Archive) {
		t.Helper()
		job, err := service.EnqueueRestore(ctx, archive.ID, nil, false, false)
		if err != nil {
			t.Fatalf("queue restore of the %s archive: %v", archive.Kind, err)
		}
		worker.claimAndRun(ctx)
		if done, err := service.GetJob(ctx, job.ID); err != nil || done.Status != "succeeded" {
			t.Fatalf("restore of the %s archive = %+v, %v", archive.Kind, done, err)
		}
		if active, err := service.CurrentJob(ctx); err != nil || active != nil {
			t.Fatalf("active job after the restore of the %s archive = %+v, %v; want none", archive.Kind, active, err)
		}
	}

	if _, err := service.EnqueueBackup(ctx, "manual", nil); err != nil {
		t.Fatal(err)
	}
	worker.claimAndRun(ctx)
	restore(archiveOf(KindManual))
	// The safety archive that the restore above made holds that restore's own
	// job. Restoring it is how an operator undoes a restore.
	restore(archiveOf(KindPreRestore))
	if _, err := service.EnqueueBackup(ctx, "manual", nil); err != nil {
		t.Fatalf("queue a backup after both restores: %v", err)
	}
}

// A server that restarts within the lease finds the interrupted restore still
// inside it. Nothing claims a restore again, so the schedule tick ends it.
func TestInterruptedRestoreEndsWhenItsLeaseDoes(t *testing.T) {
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
	service, err := NewService(pool, t.TempDir(), NewGuard())
	if err != nil {
		t.Fatal(err)
	}
	worker := NewWorker(service, WorkerConfig{DatabaseURL: databaseURL}, slog.New(slog.DiscardHandler))
	status := func(lockedAt time.Time) string {
		t.Helper()
		job := uuid.New()
		if _, err := pool.Exec(ctx, `DELETE FROM backup_jobs`); err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, `INSERT INTO backup_jobs(id,kind,trigger,status,locked_at) VALUES($1,'restore','manual','running',$2)`, job, lockedAt); err != nil {
			t.Fatal(err)
		}
		worker.tickSchedule(ctx)
		found, err := service.GetJob(ctx, job)
		if err != nil {
			t.Fatal(err)
		}
		return found.Status
	}
	if got := status(time.Now().Add(-time.Minute)); got != "running" {
		t.Fatalf("a restore inside its lease is %s, want running", got)
	}
	if got := status(time.Now().Add(-2 * testLease)); got != "failed" {
		t.Fatalf("a restore past its lease is %s, want failed", got)
	}
}
