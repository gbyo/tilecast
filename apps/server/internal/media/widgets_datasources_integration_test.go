package media

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/database"
)

// TestWidgetAndDataSourceSeparation exercises the core Widget/Data Source rules:
// provider-role validation, creation, compatible and incompatible connections,
// field-existence validation, and Data Source deletion protection.
func TestWidgetAndDataSourceSeparation(t *testing.T) {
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
		t.Fatal(err)
	}
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err := pool.Exec(ctx, `TRUNCATE data_source_refresh_states,data_sources,widgets,website_assets,asset_variants,assets,sessions,audit_logs,users,organization_settings CASCADE`); err != nil {
		t.Fatal(err)
	}
	owner, err := auth.NewService(pool, time.Hour).Setup(ctx, auth.SetupInput{OrganizationName: "Widgets", OwnerName: "Owner", Username: "owner", Password: "correct horse battery staple"})
	if err != nil {
		t.Fatal(err)
	}
	service := NewService(pool, nil, Config{Website: WebsitePolicy{DefaultTimeoutSeconds: 20, MaxTimeoutSeconds: 120, MinRefreshSeconds: 30, MaxAllowedHosts: 25, MaxWebsites: 500}, SourceFetch: SourceFetchPolicy{AllowPrivateNetworks: true, Timeout: 5 * time.Second, MaximumBytes: 1 << 20, MaximumRedirects: 3, MinimumRefresh: 5 * time.Minute, MaximumRefresh: 24 * time.Hour}})
	user := owner.User.ID

	// Provider-role validation: a data provider cannot be a Widget, and a widget
	// provider cannot be a Data Source.
	if _, err := service.CreateWidget(ctx, user, WidgetInput{Provider: "csv", Name: "Bad", Configuration: json.RawMessage(`{}`)}); err == nil {
		t.Fatal("expected csv to be rejected as a widget provider")
	}
	if _, err := service.CreateDataSource(ctx, user, DataSourceInput{Provider: "website", Name: "Bad", Configuration: json.RawMessage(`{}`)}); err == nil {
		t.Fatal("expected website to be rejected as a data source provider")
	}
	if _, err := service.CreateWidget(ctx, user, WidgetInput{Provider: "made_up", Name: "Bad", Configuration: json.RawMessage(`{}`)}); err == nil {
		t.Fatal("expected unknown provider to be rejected")
	}

	// Create a CSV Data Source with an uploaded payload and a couple of fields.
	csvConfig := StructuredSourceConfig{Uploaded: true, UploadedContent: "name,room\nLunch,Cafeteria\n", Presentation: "list", MaxItems: 10, Fields: StructuredFields{Title: true, Subtitle: true}, Sort: "source", Mapping: &StructuredMapping{Title: "name", Subtitle: "room"}, RefreshIntervalSeconds: 3600, StalenessLimitHours: 168, EmptyState: "No items"}
	csvRaw, _ := json.Marshal(csvConfig)
	dataSource, err := service.CreateDataSource(ctx, user, DataSourceInput{Provider: "csv", Name: "Lunch data", Configuration: csvRaw})
	if err != nil {
		t.Fatalf("create csv data source: %v", err)
	}

	// Compatible connection: a Menu Widget accepts a CSV Data Source with existing
	// fields. Menu Board validates through its Widgets V2 schema.
	menuRaw := json.RawMessage(`{"dataSourceId":"` + dataSource.ID.String() + `","titleField":"title","descriptionField":"subtitle","maximumItems":10,"foregroundColor":"#F5F7FA","backgroundColor":"#0E141B"}`)
	menu, err := service.CreateWidget(ctx, user, WidgetInput{Provider: "menu", Name: "Today's Lunch", Configuration: menuRaw})
	if err != nil {
		t.Fatalf("create menu widget: %v", err)
	}

	// Incompatible field: a selected field that the Data Source does not expose is rejected.
	badFieldsRaw := json.RawMessage(`{"dataSourceId":"` + dataSource.ID.String() + `","titleField":"nonexistent"}`)
	if _, err := service.CreateWidget(ctx, user, WidgetInput{Provider: "menu", Name: "Bad fields", Configuration: badFieldsRaw}); err == nil {
		t.Fatal("expected a nonexistent field to be rejected")
	}
	// A legacy key the Menu Board component no longer reads is refused rather
	// than silently kept.
	legacyRaw, _ := json.Marshal(DisplayWidgetConfig{DataSourceID: dataSource.ID, Fields: []string{"title"}, MaximumItems: 10})
	if _, err := service.CreateWidget(ctx, user, WidgetInput{Provider: "menu", Name: "Legacy fields", Configuration: legacyRaw}); err == nil || !strings.Contains(err.Error(), `unknown field "fields"`) {
		t.Fatalf("expected the legacy fields key to be refused, got %v", err)
	}

	// A field that goes away after the first check and before the save takes
	// its lock is refused too.
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	var before string
	if err := tx.QueryRow(ctx, `SELECT configuration::text FROM data_sources WHERE id=$1 FOR UPDATE`, dataSource.ID).Scan(&before); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `UPDATE data_sources SET configuration=jsonb_set(configuration,'{fields,subtitle}','false') #- '{mapping,subtitle}' WHERE id=$1`, dataSource.ID); err != nil {
		t.Fatal(err)
	}
	saved := make(chan error, 1)
	go func() {
		_, err := service.CreateWidget(ctx, user, WidgetInput{Provider: "menu", Name: "Racing", Configuration: menuRaw})
		saved <- err
	}()
	for waiting := false; !waiting; time.Sleep(10 * time.Millisecond) {
		select {
		case err := <-saved:
			t.Fatalf("the save did not wait for the lock: %v", err)
		default:
		}
		if err := pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FROM data_sources WHERE id=$1%FOR SHARE%')`).Scan(&waiting); err != nil {
			t.Fatal(err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	var invalid *ConfigurationError
	if err := <-saved; !errors.As(err, &invalid) {
		t.Fatalf("expected the removed field to be refused, got %v", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE data_sources SET configuration=$2::jsonb WHERE id=$1`, dataSource.ID, before); err != nil {
		t.Fatal(err)
	}

	// Agenda maps any records source by field; an unmapped start field is refused.
	rssRaw, _ := json.Marshal(StructuredSourceConfig{URL: "https://example.com/feed.xml", Presentation: "list", MaxItems: 10, Fields: StructuredFields{Title: true}, Sort: "source", RefreshIntervalSeconds: 3600, StalenessLimitHours: 168, EmptyState: "None"})
	rss, err := service.CreateDataSource(ctx, user, DataSourceInput{Provider: "rss", Name: "News", Configuration: rssRaw})
	if err != nil {
		t.Fatalf("create rss data source: %v", err)
	}
	agendaRaw := json.RawMessage(`{"dataSourceId":"` + rss.ID.String() + `","titleField":"title","startField":"nonexistent"}`)
	if _, err := service.CreateWidget(ctx, user, WidgetInput{Provider: "agenda", Name: "Bad agenda", Configuration: agendaRaw}); err == nil {
		t.Fatal("expected agenda to reject a start field the source does not expose")
	}

	// Data Source deletion protection: the CSV source is used by the Menu widget.
	err = service.DeleteDataSource(ctx, dataSource.ID, user)
	var dependency *DependencyError
	if !errors.As(err, &dependency) {
		t.Fatalf("expected DependencyError deleting an in-use data source, got %v", err)
	}
	// The unused RSS source deletes cleanly.
	if err := service.DeleteDataSource(ctx, rss.ID, user); err != nil {
		t.Fatalf("delete unused data source: %v", err)
	}
	// After removing the consuming widget, the CSV source can be deleted.
	if err := service.DeleteAsset(ctx, menu.ID, user); err != nil {
		t.Fatalf("delete menu widget: %v", err)
	}
	if err := service.DeleteDataSource(ctx, dataSource.ID, user); err != nil {
		t.Fatalf("delete now-unused data source: %v", err)
	}
}

// TestPreviewDataSourceByIDUsesUploadedCSV verifies that previewing a saved CSV
// Data Source by id resolves its uploaded payload into records, even though the
// detail API strips that payload. This is what lets a Menu Widget in a Layout
// preview show real items instead of the "No items available" empty state.
func TestPreviewDataSourceByIDUsesUploadedCSV(t *testing.T) {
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
		t.Fatal(err)
	}
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err := pool.Exec(ctx, `TRUNCATE data_source_refresh_states,data_sources,widgets,website_assets,asset_variants,assets,sessions,audit_logs,users,organization_settings CASCADE`); err != nil {
		t.Fatal(err)
	}
	owner, err := auth.NewService(pool, time.Hour).Setup(ctx, auth.SetupInput{OrganizationName: "Menu", OwnerName: "Owner", Username: "owner", Password: "correct horse battery staple"})
	if err != nil {
		t.Fatal(err)
	}
	service := NewService(pool, nil, Config{Website: WebsitePolicy{DefaultTimeoutSeconds: 20, MaxTimeoutSeconds: 120, MinRefreshSeconds: 30, MaxAllowedHosts: 25, MaxWebsites: 500}, SourceFetch: SourceFetchPolicy{AllowPrivateNetworks: true, Timeout: 5 * time.Second, MaximumBytes: 1 << 20, MaximumRedirects: 3, MinimumRefresh: 5 * time.Minute, MaximumRefresh: 24 * time.Hour}})
	user := owner.User.ID

	csvConfig := StructuredSourceConfig{Uploaded: true, UploadedContent: "title,option_2,price\nGrilled Cheese,Veggie Wrap,4.25\n", Presentation: "list", MaxItems: 10, Fields: StructuredFields{Title: true}, Sort: "source", Mapping: &StructuredMapping{Title: "title", ValueFields: map[string]string{"option_2": "option_2", "price": "price"}, ValueFieldTypes: map[string]string{"price": "number"}}, RefreshIntervalSeconds: 3600, StalenessLimitHours: 168, EmptyState: "No items available"}
	csvRaw, _ := json.Marshal(csvConfig)
	dataSource, err := service.CreateDataSource(ctx, user, DataSourceInput{Provider: "csv", Name: "Lunch data", Configuration: csvRaw})
	if err != nil {
		t.Fatalf("create csv data source: %v", err)
	}

	// The detail API strips the uploaded payload for size...
	detail, err := service.GetDataSourceDetail(ctx, dataSource.ID)
	if err != nil {
		t.Fatal(err)
	}
	var stripped StructuredSourceConfig
	if err := json.Unmarshal(detail.Configuration, &stripped); err != nil {
		t.Fatal(err)
	}
	if stripped.UploadedContent != "" {
		t.Fatal("expected detail response to strip uploaded content")
	}

	// ...but previewing the saved Source by id resolves the stored content.
	preview, err := service.PreviewDataSourceByID(ctx, dataSource.ID, "")
	if err != nil {
		t.Fatalf("preview by id: %v", err)
	}
	structured, ok := preview.(StructuredPreview)
	if !ok {
		t.Fatalf("expected StructuredPreview, got %T", preview)
	}
	records := structured.Configuration.Data.Records
	if len(records) != 1 || records[0].Title != "Grilled Cheese" || records[0].Values["option_2"] != "Veggie Wrap" || records[0].Values["price"] != "4.25" {
		t.Fatalf("records=%#v", records)
	}
	fieldTypes := map[string]string{}
	for _, field := range structured.FieldSchema {
		fieldTypes[field.Key] = field.Type
	}
	if fieldTypes["title"] != "text" || fieldTypes["option_2"] != "text" || fieldTypes["price"] != "number" {
		t.Fatalf("fieldSchema=%#v", structured.FieldSchema)
	}

	// Unsaved edits arrive without the file, so their preview reads the stored one too.
	stripped.Mapping.Title = "option_2"
	edited, _ := json.Marshal(stripped)
	draft, err := service.StructuredPreviewOfSaved(ctx, dataSource.ID, "csv", edited, "")
	if err != nil {
		t.Fatalf("preview of unsaved edits: %v", err)
	}
	if records := draft.Configuration.Data.Records; len(records) != 1 || records[0].Title != "Veggie Wrap" {
		t.Fatalf("edited records=%#v", records)
	}
	if _, err := service.StructuredPreviewOfSaved(ctx, dataSource.ID, "json", edited, ""); err == nil {
		t.Fatal("expected a preview to reject another provider's configuration")
	}
	if _, err := service.StructuredPreviewOfSaved(ctx, uuid.New(), "csv", edited, ""); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound for an unknown source, got %v", err)
	}
}
