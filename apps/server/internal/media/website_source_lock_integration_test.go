package media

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

// A Website save share-locks the Data Source it names, as any Widget save
// does. A removal that holds the row must finish first, and the save then
// refuses the removed source instead of writing a binding to it.
func TestWebsiteSaveWaitsForDataSourceRemoval(t *testing.T) {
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
	owner, err := auth.NewService(pool, time.Hour).Setup(ctx, auth.SetupInput{OrganizationName: "Website Lock", OwnerName: "Owner", Username: "owner", Password: "correct horse battery staple"})
	if err != nil {
		t.Fatal(err)
	}
	var org uuid.UUID
	if err = pool.QueryRow(ctx, `SELECT id FROM organization_settings`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	service := NewService(pool, nil, Config{Website: WebsitePolicy{DefaultTimeoutSeconds: 20, MaxTimeoutSeconds: 120, MinRefreshSeconds: 30, MaxAllowedHosts: 25, MaxWebsites: 500}})
	website, err := service.CreateWebsite(ctx, owner.User.ID, validWebsite())
	if err != nil {
		t.Fatal(err)
	}
	source := uuid.New()
	if _, err = pool.Exec(ctx, `INSERT INTO data_sources(id,organization_id,name,provider,configuration,created_by) VALUES($1,$2,'Room list','csv','{}'::jsonb,$3)`, source, org, owner.User.ID); err != nil {
		t.Fatal(err)
	}

	// The removal's transaction: it holds the row and has not committed.
	removal, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = removal.Exec(ctx, `SELECT 1 FROM data_sources WHERE id=$1 FOR UPDATE`, source); err != nil {
		_ = removal.Rollback(ctx)
		t.Fatal(err)
	}
	if _, err = removal.Exec(ctx, `UPDATE data_sources SET deleted_at=now() WHERE id=$1`, source); err != nil {
		_ = removal.Rollback(ctx)
		t.Fatal(err)
	}

	input := validWebsite()
	input.URL = "https://example.com/signage?room={data.room}"
	input.URLTemplatesEnabled = true
	input.DataSourceID = source.String()
	done := make(chan error, 1)
	go func() {
		_, err := service.UpdateWebsite(ctx, website.ID, owner.User.ID, input)
		done <- err
	}()
	select {
	case err := <-done:
		_ = removal.Rollback(ctx)
		t.Fatalf("the Website save finished while the removal held the Data Source: %v", err)
	case <-time.After(300 * time.Millisecond):
	}
	if err = removal.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		var configuration *ConfigurationError
		if !errors.As(err, &configuration) {
			t.Fatalf("Website save after the removal = %v, want a ConfigurationError", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the Website save did not resume after the removal committed")
	}
	var bound bool
	if err = pool.QueryRow(ctx, `SELECT COALESCE(configuration->>'dataSourceId' = $2, false) FROM widgets WHERE asset_id=$1`, website.ID, source.String()).Scan(&bound); err != nil {
		t.Fatal(err)
	}
	if bound {
		t.Fatal("the Website saved a binding to a removed Data Source")
	}
}
