package connectivity

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/database"
)

// A Player that reports again while the sweep runs must not leave an offline
// event without its incident: the incident step follows the state the sweep
// wrote, not the live heartbeat.
func TestIncidentFollowsTheSweptState(t *testing.T) {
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
		t.Fatal(err)
	}
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err = pool.Exec(ctx, `TRUNCATE organization_settings, users CASCADE`); err != nil {
		t.Fatal(err)
	}
	organization, screen := uuid.New(), uuid.New()
	for _, statement := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO organization_settings(singleton,organization_name,id) VALUES(true,'Connectivity Test',$1)`, []any{organization}},
		{`INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone,last_heartbeat_at) VALUES($1,$2,$3,'Lobby','linux','Test','TV','14','1.0',1920,1080,1,'en-US','UTC',now())`, []any{screen, organization, uuid.NewString()}},
		{`INSERT INTO device_credentials(id,screen_id,public_id,secret_hash) VALUES($1,$2,$3,'\x00'::bytea)`, []any{uuid.New(), screen, uuid.NewString()}},
		// The sweep wrote "offline"; the screen reported again before the
		// incident step read its heartbeat.
		{`INSERT INTO screen_connectivity(screen_id,state,changed_at) VALUES($1,'offline',now())`, []any{screen}},
	} {
		if _, err = pool.Exec(ctx, statement.sql, statement.args...); err != nil {
			t.Fatal(err)
		}
	}
	sweeper := NewSweeper(pool, nil)
	err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		return sweeper.syncIncidents(ctx, tx, time.Now().UTC(), 3*time.Minute)
	})
	if err != nil {
		t.Fatal(err)
	}
	count := func(status string) int {
		var n int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM incidents WHERE primary_screen_id=$1 AND incident_type=$2 AND status=$3`, screen, IncidentType, status).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if count("open") != 1 {
		t.Fatalf("open incidents = %d, want the one the offline state needs", count("open"))
	}
	// The next sweep sees the heartbeat: it reports reachable and recovers.
	if err := sweeper.Sweep(ctx); err != nil {
		t.Fatal(err)
	}
	if count("open") != 0 || count("recovered") != 1 {
		t.Fatalf("after the next sweep: open %d, recovered %d", count("open"), count("recovered"))
	}
}

// A sweep that runs while a screen is being archived must not open an incident
// for it: nothing would ever recover that incident.
func TestNoIncidentForAScreenBeingArchived(t *testing.T) {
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
		t.Fatal(err)
	}
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err = pool.Exec(ctx, `TRUNCATE organization_settings, users, incidents CASCADE`); err != nil {
		t.Fatal(err)
	}
	organization, screen := uuid.New(), uuid.New()
	for _, statement := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO organization_settings(singleton,organization_name,id) VALUES(true,'Connectivity Test',$1)`, []any{organization}},
		{`INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone,last_heartbeat_at) VALUES($1,$2,$3,'Lobby','linux','Test','TV','14','1.0',1920,1080,1,'en-US','UTC',now()-interval '1 hour')`, []any{screen, organization, uuid.NewString()}},
		{`INSERT INTO device_credentials(id,screen_id,public_id,secret_hash) VALUES($1,$2,$3,'\x00'::bytea)`, []any{uuid.New(), screen, uuid.NewString()}},
		{`INSERT INTO screen_connectivity(screen_id,state,changed_at) VALUES($1,'offline',now())`, []any{screen}},
	} {
		if _, err = pool.Exec(ctx, statement.sql, statement.args...); err != nil {
			t.Fatal(err)
		}
	}

	archive, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer archive.Rollback(ctx) //nolint:errcheck
	if _, err = archive.Exec(ctx, `SELECT 1 FROM screens WHERE id=$1 FOR UPDATE`, screen); err != nil {
		t.Fatal(err)
	}
	if _, err = archive.Exec(ctx, `UPDATE screens SET archived_at=now(),enabled=FALSE WHERE id=$1`, screen); err != nil {
		t.Fatal(err)
	}
	swept := make(chan error, 1)
	go func() {
		sweeper := NewSweeper(pool, nil)
		swept <- pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
			return sweeper.syncIncidents(ctx, tx, time.Now().UTC(), 3*time.Minute)
		})
	}()
	// Commit the archive only after the sweep waits for it.
	for waiting, deadline := false, time.Now().Add(5*time.Second); !waiting; {
		if err = pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock')`).Scan(&waiting); err != nil {
			t.Fatal(err)
		}
		if !waiting && time.Now().After(deadline) {
			t.Fatal("the sweep did not wait for the archive")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err = archive.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err = <-swept; err != nil {
		t.Fatal(err)
	}
	var count int
	if err = pool.QueryRow(ctx, `SELECT count(*) FROM incidents WHERE primary_screen_id=$1`, screen).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("incidents for the archived screen = %d, want 0", count)
	}
}
