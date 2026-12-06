package playlists

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/database"
)

// Package removal and playlist deletion lock the playlist FOR UPDATE, count
// its uses, and delete it. An assignment that checked the playlist before
// that deletion committed must not commit a row that names the deleted
// playlist: it waits for the deletion and then answers not found.
func TestAssignmentWaitsForOpenPlaylistDeletion(t *testing.T) {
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
	if _, err = pool.Exec(ctx, `TRUNCATE organization_settings, users CASCADE`); err != nil {
		t.Fatal(err)
	}
	owner, err := auth.NewService(pool, time.Hour).Setup(ctx, auth.SetupInput{OrganizationName: "Deletion Lock", OwnerName: "Owner", Username: "owner", Password: "correct horse battery staple"})
	if err != nil {
		t.Fatal(err)
	}
	var org uuid.UUID
	if err = pool.QueryRow(ctx, `SELECT id FROM organization_settings`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	screen, group := uuid.New(), uuid.New()
	if _, err = pool.Exec(ctx, `INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone) VALUES($1,$2,$3,'Lobby TV','linux','Test','TV','none','1.0',1920,1080,1,'en-US','UTC')`, screen, org, uuid.NewString()); err != nil {
		t.Fatal(err)
	}
	if _, err = pool.Exec(ctx, `INSERT INTO screen_groups(id,organization_id,name,created_by) VALUES($1,$2,'Lobby',$3)`, group, org, owner.User.ID); err != nil {
		t.Fatal(err)
	}
	service := NewService(pool, nil)

	for _, target := range []struct {
		name   string
		assign func(playlist uuid.UUID) error
		count  string
		id     uuid.UUID
	}{
		{"screen", func(playlist uuid.UUID) error {
			_, err := service.AssignPresentation(ctx, screen, &playlist, nil, owner.User.ID)
			return err
		}, `SELECT count(*) FROM screen_playlist_assignments WHERE screen_id=$1`, screen},
		{"display group", func(playlist uuid.UUID) error {
			return service.AssignGroupPresentation(ctx, group, &playlist, nil, owner.User.ID)
		}, `SELECT count(*) FROM screen_group_playlist_assignments WHERE screen_group_id=$1`, group},
	} {
		t.Run(target.name, func(t *testing.T) {
			playlist := uuid.New()
			if _, err := pool.Exec(ctx, `INSERT INTO playlists(id,organization_id,name,description,source_type,created_by,system_managed)VALUES($1,$2,'Repository status','','static',$3,TRUE)`, playlist, org, owner.User.ID); err != nil {
				t.Fatal(err)
			}
			// A ready system-managed Widget, as a package's managed
			// presentation has, so the assignment passes every other check.
			widget := uuid.New()
			if _, err := pool.Exec(ctx, `INSERT INTO assets(id,organization_id,name,type,original_filename,detected_mime_type,sha256,original_size,processing_status,created_by,system_managed) VALUES($1,$2,'Clock','widget','','application/vnd.tilecast.widget+json',''::bytea,0,'ready',$3,TRUE)`, widget, org, owner.User.ID); err != nil {
				t.Fatal(err)
			}
			if _, err := pool.Exec(ctx, `INSERT INTO widgets(asset_id,provider,configuration) VALUES($1,'clock','{"timezone":"UTC","format":"24","showSeconds":true,"foregroundColor":"#ffffff","backgroundColor":"#111111"}'::jsonb)`, widget); err != nil {
				t.Fatal(err)
			}
			if _, err := pool.Exec(ctx, `INSERT INTO playlist_items(id,playlist_id,asset_id,position,fit_mode,transition,audio_enabled,volume,delivery_policy) VALUES($1,$2,$3,0,'contain','none',FALSE,0,'stream')`, uuid.New(), playlist, widget); err != nil {
				t.Fatal(err)
			}
			// The assignment is otherwise valid: without the deletion it
			// commits. This keeps the test about the race, not readiness.
			if err := target.assign(playlist); err != nil {
				t.Fatalf("assignment of a ready playlist = %v", err)
			}
			if _, err := pool.Exec(ctx, `DELETE FROM screen_playlist_assignments; DELETE FROM screen_group_playlist_assignments`); err != nil {
				t.Fatal(err)
			}
			// The removal's transaction: the playlist is locked, its uses
			// counted as none, and the playlist deleted, but not committed.
			removal, err := pool.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = removal.Exec(ctx, `SELECT 1 FROM playlists WHERE id=$1 FOR UPDATE`, playlist); err != nil {
				_ = removal.Rollback(ctx)
				t.Fatal(err)
			}
			if _, err = removal.Exec(ctx, `UPDATE playlists SET deleted_at=now() WHERE id=$1`, playlist); err != nil {
				_ = removal.Rollback(ctx)
				t.Fatal(err)
			}
			done := make(chan error, 1)
			go func() { done <- target.assign(playlist) }()
			select {
			case err := <-done:
				_ = removal.Rollback(ctx)
				t.Fatalf("assignment finished while the deletion was still open: %v", err)
			case <-time.After(300 * time.Millisecond):
			}
			if err = removal.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			select {
			case err := <-done:
				if !errors.Is(err, ErrNotFound) {
					t.Fatalf("assignment after the deletion = %v, want ErrNotFound", err)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("assignment did not resume after the deletion committed")
			}
			var rows int
			if err := pool.QueryRow(ctx, target.count, target.id).Scan(&rows); err != nil || rows != 0 {
				t.Fatalf("assignment rows after the deletion = %d %v", rows, err)
			}
		})
	}

	managed, err := service.SystemManaged(ctx, uuid.New())
	if err != nil || managed {
		t.Fatalf("SystemManaged(unknown) = %v %v", managed, err)
	}
	library := uuid.New()
	if _, err = pool.Exec(ctx, `INSERT INTO playlists(id,organization_id,name,description,source_type,created_by)VALUES($1,$2,'Announcements','','static',$3)`, library, org, owner.User.ID); err != nil {
		t.Fatal(err)
	}
	if managed, err = service.SystemManaged(ctx, library); err != nil || managed {
		t.Fatalf("SystemManaged(library) = %v %v", managed, err)
	}
	system := uuid.New()
	if _, err = pool.Exec(ctx, `INSERT INTO playlists(id,organization_id,name,description,source_type,created_by,system_managed)VALUES($1,$2,'Managed','','static',$3,TRUE)`, system, org, owner.User.ID); err != nil {
		t.Fatal(err)
	}
	if managed, err = service.SystemManaged(ctx, system); err != nil || !managed {
		t.Fatalf("SystemManaged(managed) = %v %v", managed, err)
	}
}
