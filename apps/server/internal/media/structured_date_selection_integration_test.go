package media

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/database"
)

// A refresh of a date-aware Source caches every day of a two-month menu. The typed
// projection carries them all with the maximum item count the Player applies after
// selection; the v11 projection carries only the records nearest to today.
func TestDateAwareSourceProjectsCachedDaysAndPlayerLimit(t *testing.T) {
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
	owner, err := auth.NewService(pool, time.Hour).Setup(ctx, auth.SetupInput{OrganizationName: "Date Selection", OwnerName: "Owner", Username: "owner", Password: "correct horse battery staple"})
	if err != nil {
		t.Fatal(err)
	}
	service := NewService(pool, nil, Config{SourceFetch: SourceFetchPolicy{MaximumBytes: 1 << 20, MinimumRefresh: 5 * time.Minute, MaximumRefresh: 24 * time.Hour}})

	project := func(t *testing.T, selection DateSelection) (StructuredPlayerConfig, TypedRecordData) {
		t.Helper()
		raw, _ := json.Marshal(StructuredSourceConfig{
			UploadedContent: dailyMenuCSV(60), MaxItems: 20, Sort: "newest",
			Mapping: &StructuredMapping{Title: "title", Date: "date"}, DateSelection: selection,
		})
		source, err := service.CreateDataSource(ctx, owner.User.ID, DataSourceInput{Provider: "csv", Name: "Lunch menu", Configuration: raw})
		if err != nil {
			t.Fatal(err)
		}
		if worked, err := NewDataSourceRefreshWorker(service, nil).runOne(ctx); err != nil || !worked {
			t.Fatalf("refresh worked=%t err=%v", worked, err)
		}
		legacyRaw, err := service.PlayerDataSourceConfiguration(ctx, source.ID, "csv", source.Configuration)
		if err != nil {
			t.Fatal(err)
		}
		typedRaw, err := service.PlayerTypedDataSourceConfiguration(ctx, source.ID, "csv", source.Configuration)
		if err != nil {
			t.Fatal(err)
		}
		var legacy StructuredPlayerConfig
		var typed TypedRecordData
		if err := json.Unmarshal(legacyRaw, &legacy); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(typedRaw, &typed); err != nil {
			t.Fatal(err)
		}
		return legacy, typed
	}

	legacy, typed := project(t, DateSelection{Enabled: true, DateFormat: "iso_date", Timezone: "UTC", Mode: "today", NoMatchBehavior: "empty"})
	// A v11 Player may predate maxItems, so its projection carries only the 20 records
	// nearest to today.
	if len(legacy.Data.Records) != 20 || legacy.MaxItems != 20 {
		t.Fatalf("v11 projection carried %d records and maxItems %d", len(legacy.Data.Records), legacy.MaxItems)
	}
	if len(typed.Records) != 60 || typed.MaxItems != 20 || typed.DateSelection == nil {
		t.Fatalf("typed projection carried %d records and maxItems %d", len(typed.Records), typed.MaxItems)
	}

	legacy, typed = project(t, DateSelection{})
	if len(legacy.Data.Records) != 20 || legacy.MaxItems != 0 || len(typed.Records) != 20 || typed.MaxItems != 0 {
		t.Fatalf("a Source without date selection projected %d and %d records, maxItems %d and %d", len(legacy.Data.Records), len(typed.Records), legacy.MaxItems, typed.MaxItems)
	}
}
