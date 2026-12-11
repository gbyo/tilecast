package auth_test

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/database"
)

// Setup stores the chosen timezone where both settings and schedules read
// it, so a new installation does not schedule in UTC.
func TestSetupStoresOrganizationTimezone(t *testing.T) {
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
	if _, err := lock.Exec(ctx, `SELECT pg_advisory_lock(7421999)`); err != nil {
		t.Fatal(err)
	}
	defer lock.Exec(ctx, `SELECT pg_advisory_unlock(7421999)`) //nolint:errcheck
	if err := database.Migrate(ctx, databaseURL); err != nil {
		t.Fatalf("apply migrations: %v", err)
	}
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	service := auth.NewService(pool, time.Hour)

	for _, tc := range []struct{ sent, stored, setting string }{
		{sent: "America/Chicago", stored: "America/Chicago", setting: "America/Chicago"},
		{sent: " UTC ", stored: "UTC", setting: "UTC"},
		{sent: "", stored: "UTC", setting: ""},
	} {
		if _, err := pool.Exec(ctx, "TRUNCATE sessions, audit_logs, users, organization_settings CASCADE"); err != nil {
			t.Fatal(err)
		}
		input := auth.SetupInput{
			OrganizationName: "Riverside Library", OwnerName: "Owner", Username: "owner",
			Password: "correct horse battery", Timezone: "Local",
		}
		if _, err := service.Setup(ctx, input); err == nil {
			t.Fatal("invalid timezone accepted")
		}
		if required, err := service.SetupRequired(ctx); err != nil || !required {
			t.Fatalf("invalid timezone closed setup: required=%v, err=%v", required, err)
		}
		input.Timezone = tc.sent
		if _, err := service.Setup(ctx, input); err != nil {
			t.Fatalf("setup with %q: %v", tc.sent, err)
		}
		input.Timezone = "Local"
		if _, err := service.Setup(ctx, input); !errors.Is(err, auth.ErrSetupComplete) {
			t.Fatalf("stale setup must report setup complete, got %v", err)
		}
		var stored string
		var setting *string
		if err := pool.QueryRow(ctx, `SELECT o.default_timezone, r.settings->>'organization.timezone' FROM organization_settings o LEFT JOIN organization_runtime_settings r ON r.organization_id=o.id`).Scan(&stored, &setting); err != nil {
			t.Fatal(err)
		}
		got := ""
		if setting != nil {
			got = *setting
		}
		if stored != tc.stored || got != tc.setting {
			t.Fatalf("sent %q: default_timezone=%q organization.timezone=%q", tc.sent, stored, got)
		}
	}
}
