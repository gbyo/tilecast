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

// Taking a screen out of the fleet ends the incidents that only its own
// reports could end. Before, archiving a dead screen left its outage in the
// active list for ever.
func TestIncidentsOfARetiredScreenAreResolved(t *testing.T) {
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
	organization := uuid.New()
	if _, err = pool.Exec(ctx, `INSERT INTO organization_settings(singleton,organization_name,id) VALUES(true,'Retired Test',$1)`, organization); err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		name, change, connectivity, storage, reason string
	}{
		{"kept", `UPDATE screens SET updated_at=now() WHERE id=$1`, "open", "open", ""},
		{"disabled", `UPDATE screens SET enabled=FALSE WHERE id=$1`, "resolved", "open", "The screen was disabled."},
		{"unpaired", `UPDATE device_credentials SET revoked_at=now() WHERE screen_id=$1`, "resolved", "open", "The screen was unpaired."},
		{"archived", `UPDATE screens SET enabled=FALSE,archived_at=now(),archived_reason='Replaced' WHERE id=$1`, "resolved", "resolved", "The screen was archived."},
	} {
		screen := uuid.New()
		for _, statement := range []struct {
			sql  string
			args []any
		}{
			{`INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone,last_heartbeat_at) VALUES($1,$2,$3,$4,'linux','Test','TV','14','1.0',1920,1080,1,'en-US','UTC',now()-interval '1 day')`, []any{screen, organization, uuid.NewString(), test.name}},
			{`INSERT INTO device_credentials(id,screen_id,public_id,secret_hash) VALUES($1,$2,$3,'\x00'::bytea)`, []any{uuid.New(), screen, uuid.NewString()}},
			{`INSERT INTO incidents(id,incident_type,severity,status,title,description,opened_at,last_seen_at,primary_screen_id,dedupe_key) VALUES($1,'storage','warning','open','Storage is nearly full','',now(),now(),$2,$3)`, []any{uuid.New(), screen, "storage:screen:" + screen.String()}},
		} {
			if _, err = pool.Exec(ctx, statement.sql, statement.args...); err != nil {
				t.Fatal(err)
			}
		}
		sweeper := NewSweeper(pool, nil)
		if err := sweeper.Sweep(ctx); err != nil {
			t.Fatal(err)
		}
		if _, err = pool.Exec(ctx, test.change, screen); err != nil {
			t.Fatal(err)
		}
		if err := sweeper.Sweep(ctx); err != nil {
			t.Fatal(err)
		}
		for incidentType, want := range map[string]string{IncidentType: test.connectivity, "storage": test.storage} {
			var status, reason string
			var closed bool
			if err := pool.QueryRow(ctx, `SELECT status,resolution_reason,resolved_at IS NOT NULL FROM incidents WHERE primary_screen_id=$1 AND incident_type=$2`, screen, incidentType).Scan(&status, &reason, &closed); err != nil {
				t.Fatalf("%s: %v", test.name, err)
			}
			if status != want || closed != (want == "resolved") || (closed && reason != test.reason) {
				t.Errorf("%s: %s incident = %s (resolved_at set: %t, reason %q), want %s with reason %q", test.name, incidentType, status, closed, reason, want, test.reason)
			}
		}
	}
}
