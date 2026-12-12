package scheduling_test

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/database"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
	"github.com/tilecast/tilecast/apps/server/internal/scheduling"
)

type referenceLockEnv struct {
	ctx    context.Context
	pool   *pgxpool.Pool
	owner  uuid.UUID
	org    uuid.UUID
	screen uuid.UUID
}

func newReferenceLockEnv(t *testing.T) *referenceLockEnv {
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
	if _, err = pool.Exec(ctx, `TRUNCATE organization_settings, users CASCADE`); err != nil {
		t.Fatal(err)
	}
	owner, err := auth.NewService(pool, time.Hour).Setup(ctx, auth.SetupInput{OrganizationName: "Reference Locks", OwnerName: "Owner", Username: "owner", Password: "correct horse battery staple"})
	if err != nil {
		t.Fatal(err)
	}
	env := &referenceLockEnv{ctx: ctx, pool: pool, owner: owner.User.ID, screen: uuid.New()}
	if err = pool.QueryRow(ctx, `SELECT id FROM organization_settings`).Scan(&env.org); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, `INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone) VALUES($1,$2,$3,'Lobby TV','linux','Test','TV','none','1.0',1920,1080,1,'en-US','UTC')`, env.screen, env.org, uuid.NewString()); err != nil {
		t.Fatal(err)
	}
	return env
}

func (e *referenceLockEnv) input(layout *uuid.UUID, playlist uuid.UUID) scheduling.Input {
	start, end := "07:00", "08:00"
	return scheduling.Input{Name: "Morning", PlaylistID: playlist, LayoutID: layout, Type: scheduling.Weekly, Timezone: "UTC", Enabled: true,
		DailyStart: &start, DailyEnd: &end, DaysOfWeek: []int{1}, Targets: []scheduling.Target{{Type: "screen", ID: e.screen}}}
}

func (e *referenceLockEnv) publishedLayout(t *testing.T) uuid.UUID {
	t.Helper()
	layout, revision := uuid.New(), uuid.New()
	for _, statement := range []struct {
		query string
		args  []any
	}{
		{`INSERT INTO layouts(id,organization_id,name,orientation,canvas_width,canvas_height,draft_document,created_by)VALUES($1,$2,'Visit us','landscape',1920,1080,'{}'::jsonb,$3)`, []any{layout, e.org, e.owner}},
		{`INSERT INTO layout_revisions(id,layout_id,revision,document,document_sha256,published_by)VALUES($1,$2,1,'{}'::jsonb,repeat('0',64),$3)`, []any{revision, layout, e.owner}},
		{`UPDATE layouts SET published_revision_id=$2 WHERE id=$1`, []any{layout, revision}},
	} {
		if _, err := e.pool.Exec(e.ctx, statement.query, statement.args...); err != nil {
			t.Fatal(err)
		}
	}
	return layout
}

// A Layout deletion locks the Layout FOR UPDATE, counts its uses, and deletes
// it. A schedule write that checked the Layout before that deletion committed
// must wait for it and answer not found, not commit a schedule that names a
// deleted Layout.
func TestScheduleWaitsForOpenLayoutDeletion(t *testing.T) {
	env := newReferenceLockEnv(t)
	service := scheduling.NewService(env.pool, nil, scheduling.Limits{MaxSchedules: 10, MaxTargetsPerSchedule: 10, MaxGroupsPerScreen: 10, PrefetchDays: 1})
	layout := env.publishedLayout(t)
	if _, err := service.Create(env.ctx, env.owner, env.input(&layout, uuid.Nil)); err != nil {
		t.Fatalf("a schedule for a published Layout must commit when nothing deletes it: %v", err)
	}
	if _, err := env.pool.Exec(env.ctx, `DELETE FROM schedules`); err != nil {
		t.Fatal(err)
	}
	deletion, err := env.pool.Begin(env.ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = deletion.Exec(env.ctx, `SELECT 1 FROM layouts WHERE id=$1 FOR UPDATE`, layout); err != nil {
		_ = deletion.Rollback(env.ctx)
		t.Fatal(err)
	}
	if _, err = deletion.Exec(env.ctx, `UPDATE layouts SET deleted_at=now() WHERE id=$1`, layout); err != nil {
		_ = deletion.Rollback(env.ctx)
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := service.Create(env.ctx, env.owner, env.input(&layout, uuid.Nil))
		done <- err
	}()
	select {
	case err := <-done:
		_ = deletion.Rollback(env.ctx)
		t.Fatalf("the schedule finished while the Layout deletion was open: %v", err)
	case <-time.After(300 * time.Millisecond):
	}
	if err = deletion.Commit(env.ctx); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if !errors.Is(err, scheduling.ErrNotFound) {
			t.Fatalf("schedule after the deletion = %v, want ErrNotFound", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the schedule did not resume after the deletion committed")
	}
	var rows int
	if err = env.pool.QueryRow(env.ctx, `SELECT count(*) FROM schedules WHERE layout_id=$1`, layout).Scan(&rows); err != nil || rows != 0 {
		t.Fatalf("schedules naming the deleted Layout = %d %v", rows, err)
	}
}

func TestConcurrentScheduleCreatesRespectTheLimit(t *testing.T) {
	env := newReferenceLockEnv(t)
	service := scheduling.NewService(env.pool, nil, scheduling.Limits{MaxSchedules: 2, MaxTargetsPerSchedule: 10, MaxGroupsPerScreen: 10, PrefetchDays: 1})
	playlist := uuid.New()
	if _, err := env.pool.Exec(env.ctx, `INSERT INTO playlists(id,organization_id,name,description,source_type,created_by)VALUES($1,$2,'Announcements','','static',$3)`, playlist, env.org, env.owner); err != nil {
		t.Fatal(err)
	}
	const attempts = 6
	results := make(chan error, attempts)
	var wg sync.WaitGroup
	for range attempts {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := service.Create(env.ctx, env.owner, env.input(nil, playlist))
			results <- err
		}()
	}
	wg.Wait()
	close(results)
	created := 0
	for err := range results {
		switch {
		case err == nil:
			created++
		case !errors.Is(err, scheduling.ErrLimit):
			t.Fatalf("unexpected error: %v", err)
		}
	}
	var stored int
	if err := env.pool.QueryRow(env.ctx, `SELECT count(*) FROM schedules WHERE deleted_at IS NULL`).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if created != 2 || stored != 2 {
		t.Fatalf("created=%d stored=%d, want exactly the limit of 2", created, stored)
	}
}

func TestPlaylistValidationDoesNotBlockRelatedLayoutDraftWrite(t *testing.T) {
	env := newReferenceLockEnv(t)
	layout := env.publishedLayout(t)
	playlist := uuid.New()
	if _, err := env.pool.Exec(env.ctx, `INSERT INTO playlists(id,organization_id,name,description,source_type,created_by)VALUES($1,$2,'Announcements','','static',$3)`, playlist, env.org, env.owner); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(map[string]any{
		"name": "Announcements", "sourceType": "static", "tagMatch": "any",
		"tagImageDurationMs": 10000, "items": []map[string]any{
			{"id": uuid.New(), "layoutId": layout, "durationMs": 10000},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	// Reproduce the two transactions at their lock boundary. SaveDraft
	// first validates its playlist dependency; publication then validates
	// the referenced Layout before attempting to lock the playlist.
	draft, err := env.pool.Begin(env.ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer draft.Rollback(env.ctx) //nolint:errcheck
	if _, err := draft.Exec(env.ctx, `SELECT id FROM playlists WHERE id=$1 FOR SHARE`, playlist); err != nil {
		t.Fatal(err)
	}
	publication, err := env.pool.Begin(env.ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer publication.Rollback(env.ctx) //nolint:errcheck
	service := playlists.NewService(env.pool, nil)
	if err := service.ValidateSnapshotTx(env.ctx, publication, playlist, raw); err != nil {
		t.Fatal(err)
	}
	if _, err := draft.Exec(env.ctx, `SET LOCAL lock_timeout='1s'`); err != nil {
		t.Fatal(err)
	}
	if _, err := draft.Exec(env.ctx, `UPDATE layouts SET draft_revision=draft_revision+1 WHERE id=$1`, layout); err != nil {
		t.Fatalf("reference validation blocked a non-key Layout draft write: %v", err)
	}
	if err := draft.Commit(env.ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := publication.Exec(env.ctx, `SELECT revision FROM playlists WHERE id=$1 FOR UPDATE`, playlist); err != nil {
		t.Fatal(err)
	}
	// A true deletion must still wait for the reference transaction.
	deletion, err := env.pool.Begin(env.ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer deletion.Rollback(env.ctx) //nolint:errcheck
	if _, err := deletion.Exec(env.ctx, `SELECT id FROM layouts WHERE id=$1 FOR UPDATE NOWAIT`, layout); err == nil {
		t.Fatal("reference validation failed to fence Layout deletion")
	}
}
