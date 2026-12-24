package layouts

import (
	"context"
	"errors"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/contentdefs"
	"github.com/tilecast/tilecast/apps/server/internal/database"
	"github.com/tilecast/tilecast/apps/server/internal/media"
)

func TestLayoutDraftPublishAndRestoreLifecycle(t *testing.T) {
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
	if _, err = pool.Exec(ctx, `TRUNCATE layouts, sessions, audit_logs, users, organization_settings CASCADE`); err != nil {
		t.Fatal(err)
	}
	owner, err := auth.NewService(pool, time.Hour).Setup(ctx, auth.SetupInput{OrganizationName: "Layout Test", OwnerName: "Owner", Username: "owner", Password: "correct horse battery staple"})
	if err != nil {
		t.Fatal(err)
	}
	service := NewService(pool)
	var organizationID uuid.UUID
	if err = pool.QueryRow(ctx, `SELECT id FROM organization_settings WHERE singleton=TRUE`).Scan(&organizationID); err != nil {
		t.Fatal(err)
	}
	assetID := uuid.New()
	if _, err = pool.Exec(ctx, `INSERT INTO assets(id,organization_id,name,type,original_filename,detected_mime_type,sha256,original_size,width,height,processing_status,created_by)VALUES($1,$2,'Logo','image','logo.png','image/png',$3,100,400,200,'ready',$4)`, assetID, organizationID, make([]byte, 32), owner.User.ID); err != nil {
		t.Fatal(err)
	}
	layout, err := service.Create(ctx, owner.User.ID, "Lobby board", "", "landscape", 1920, 1080)
	if err != nil {
		t.Fatal(err)
	}
	if err = service.StorePreviewImage(ctx, layout.ID, owner.User.ID, layout.DraftRevision, jpegPreview(t, 960, 540)); err != nil {
		t.Fatal(err)
	}
	assertTemplates(t, service, owner.User.ID, layout.ID)
	// A repeated request receives the Layout of the first one.
	if again, repeatErr := service.CreateWithID(ctx, layout.ID, owner.User.ID, "Lobby board", "", "landscape", 1920, 1080); repeatErr != nil || again.ID != layout.ID || !again.CreatedAt.Equal(layout.CreatedAt) {
		t.Fatalf("repeated creation = %#v err=%v", again, repeatErr)
	}
	if _, err = service.CreateWithID(ctx, layout.ID, uuid.New(), "Lobby board", "", "landscape", 1920, 1080); !errors.Is(err, ErrIDInUse) {
		t.Fatalf("creation with the ID of another user's Layout: %v", err)
	}
	listed, err := service.List(ctx, "Lobby", false, 1, 10)
	if err != nil || len(listed.Items) != 1 || listed.Items[0].PreviewImageURL == "" {
		t.Fatalf("listed Layout preview: %#v err=%v", listed, err)
	}
	if listed.Items[0].PreviewCaptureVersion == nil || *listed.Items[0].PreviewCaptureVersion != LayoutPreviewCaptureVersion {
		t.Fatalf("listed Layout preview generation: %#v", listed.Items[0].PreviewCaptureVersion)
	}
	detailed, err := service.Get(ctx, layout.ID)
	if err != nil || detailed.PreviewImageURL == "" || detailed.PreviewCaptureVersion == nil || *detailed.PreviewCaptureVersion != LayoutPreviewCaptureVersion {
		t.Fatalf("detailed Layout preview generation: %#v err=%v", detailed, err)
	}
	if preview, previewErr := service.PreviewImage(ctx, layout.ID); previewErr != nil || preview.Width != 960 || preview.Height != 540 {
		t.Fatalf("stored Layout preview: %#v err=%v", preview, previewErr)
	}
	document := validTestDocument()
	document.Placements = append(document.Placements, Placement{ID: uuid.New(), Type: "asset", Name: "Logo", X: 1200, Y: 40, Width: 400, Height: 200, Layer: 2, Opacity: 1, Visible: true, AssetID: &assetID})
	layout, err = service.SaveDraft(ctx, layout.ID, owner.User.ID, layout.DraftRevision, document)
	if err != nil {
		t.Fatal(err)
	}
	if err = service.StorePreviewImage(ctx, layout.ID, owner.User.ID, layout.DraftRevision-1, jpegPreview(t, 960, 540)); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale Layout preview revision was accepted: %v", err)
	}
	if _, err = service.PreviewImage(ctx, layout.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("draft change did not clear the stale Layout preview: %v", err)
	}
	cleared, err := service.Get(ctx, layout.ID)
	if err != nil || cleared.PreviewImageURL != "" || cleared.PreviewCaptureVersion != nil {
		t.Fatalf("draft change did not clear the preview generation: %#v err=%v", cleared, err)
	}
	if _, err = service.SaveDraft(ctx, layout.ID, owner.User.ID, 1, document); !errors.Is(err, ErrConflict) {
		t.Fatalf("expected conflict, got %v", err)
	}
	published, err := service.Publish(ctx, layout.ID, owner.User.ID, layout.DraftRevision)
	if err != nil {
		t.Fatal(err)
	}
	if published.Revision != 1 || published.DocumentSHA256 == "" {
		t.Fatalf("published=%#v", published)
	}
	listed, err = service.List(ctx, "Lobby", false, 1, 10)
	if err != nil || len(listed.Items) != 1 || listed.Items[0].HasUnpublishedChanges {
		t.Fatalf("published Layout was reported as having unpublished changes: %#v err=%v", listed, err)
	}
	if err = media.NewService(pool, nil, media.Config{}).DeleteAsset(ctx, assetID, owner.User.ID); err == nil || !strings.Contains(err.Error(), "Layout") {
		t.Fatalf("referenced asset deletion err=%v", err)
	}
	document.Placements[0].Primitive.Text = "Changed draft"
	layout, err = service.SaveDraft(ctx, layout.ID, owner.User.ID, layout.DraftRevision, document)
	if err != nil {
		t.Fatal(err)
	}
	listed, err = service.List(ctx, "Lobby", false, 1, 10)
	if err != nil || len(listed.Items) != 1 || !listed.Items[0].HasUnpublishedChanges {
		t.Fatalf("changed Layout was not reported as having unpublished changes: %#v err=%v", listed, err)
	}
	immutable, err := service.GetRevision(ctx, layout.ID, published.ID)
	if err != nil {
		t.Fatal(err)
	}
	if immutable.Document.Placements[0].Primitive.Text != "Welcome" {
		t.Fatal("published revision was mutated")
	}
	history, err := service.Revisions(ctx, layout.ID, 1, 10)
	if err != nil || len(history.Items) != 1 || history.Items[0].PublishedByName != "Owner" || immutable.PublishedByName != "Owner" {
		t.Fatalf("history does not name the publisher: %#v err=%v", history, err)
	}
	layout, err = service.Restore(ctx, layout.ID, published.ID, owner.User.ID, layout.DraftRevision)
	if err != nil {
		t.Fatal(err)
	}
	if layout.Draft.Placements[0].Primitive.Text != "Welcome" {
		t.Fatal("revision was not restored as draft")
	}
	videoA, videoB := uuid.New(), uuid.New()
	for _, videoID := range []uuid.UUID{videoA, videoB} {
		if _, err = pool.Exec(ctx, `INSERT INTO assets(id,organization_id,name,type,original_filename,detected_mime_type,sha256,original_size,processing_status,created_by)VALUES($1,$2,'Video','video','video.mp4','video/mp4',$3,100,'ready',$4)`, videoID, organizationID, make([]byte, 32), owner.User.ID); err != nil {
			t.Fatal(err)
		}
	}
	document = layout.Draft
	document.Placements = append(document.Placements,
		Placement{ID: uuid.New(), Type: "asset", Name: "Video A", X: 0, Y: 500, Width: 400, Height: 300, Layer: 4, Opacity: 1, Visible: true, AssetID: &videoA, Playback: &Playback{Muted: true}},
		Placement{ID: uuid.New(), Type: "asset", Name: "Video B", X: 500, Y: 500, Width: 400, Height: 300, Layer: 5, Opacity: 1, Visible: true, AssetID: &videoB, Playback: &Playback{Muted: true}},
	)
	layout, err = service.SaveDraft(ctx, layout.ID, owner.User.ID, layout.DraftRevision, document)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = service.Publish(ctx, layout.ID, owner.User.ID, layout.DraftRevision); err == nil || !strings.Contains(err.Error(), "one visible video-capable") {
		t.Fatalf("expected video capability validation, got %v", err)
	}

	widgetID, websiteID := uuid.New(), uuid.New()
	for _, fixture := range []struct {
		id       uuid.UUID
		provider string
	}{
		{widgetID, "clock"},
		{websiteID, "website"},
	} {
		if _, err = pool.Exec(ctx, `INSERT INTO assets(id,organization_id,name,type,original_filename,detected_mime_type,sha256,original_size,processing_status,created_by)VALUES($1,$2,$3,'widget','widget.json','application/json',$4,100,'ready',$5)`, fixture.id, organizationID, fixture.provider, make([]byte, 32), owner.User.ID); err != nil {
			t.Fatal(err)
		}
		if _, err = pool.Exec(ctx, `INSERT INTO widgets(asset_id,provider,config_version,configuration)VALUES($1,$2,1,'{}')`, fixture.id, fixture.provider); err != nil {
			t.Fatal(err)
		}
	}
	nestedLayout, err := service.Create(ctx, owner.User.ID, "Nested", "", "landscape", 1920, 1080)
	if err != nil {
		t.Fatal(err)
	}
	nestedLayout, err = service.SaveDraft(ctx, nestedLayout.ID, owner.User.ID, nestedLayout.DraftRevision, validTestDocument())
	if err != nil {
		t.Fatal(err)
	}
	if _, err = service.Publish(ctx, nestedLayout.ID, owner.User.ID, nestedLayout.DraftRevision); err != nil {
		t.Fatal(err)
	}

	for _, fixture := range []struct {
		name       string
		assetID    *uuid.UUID
		layoutID   *uuid.UUID
		shouldPass bool
		// listed is how the rejection names the offending item.
		listed string
	}{
		{name: "image", assetID: &assetID, shouldPass: true},
		{name: "video", assetID: &videoA, shouldPass: true},
		{name: "Widget", assetID: &widgetID, shouldPass: true},
		{name: "Website", assetID: &websiteID, shouldPass: true},
		{name: "nested Layout", layoutID: &nestedLayout.ID, listed: "Nested (Layout)"},
	} {
		playlistID := uuid.New()
		if _, err = pool.Exec(ctx, `INSERT INTO playlists(id,organization_id,name,created_by)VALUES($1,$2,$3,$4)`, playlistID, organizationID, fixture.name, owner.User.ID); err != nil {
			t.Fatal(err)
		}
		if _, err = pool.Exec(ctx, `INSERT INTO playlist_items(id,playlist_id,asset_id,layout_id,position)VALUES($1,$2,$3,$4,0)`, uuid.New(), playlistID, fixture.assetID, fixture.layoutID); err != nil {
			t.Fatal(err)
		}
		zoneLayout, createErr := service.Create(ctx, owner.User.ID, "Zone "+fixture.name, "", "landscape", 1920, 1080)
		if createErr != nil {
			t.Fatal(createErr)
		}
		zoneDocument := validTestDocument()
		zoneDocument.Placements = append(zoneDocument.Placements, Placement{ID: uuid.New(), Type: "playlistZone", Name: fixture.name, X: 0, Y: 500, Width: 400, Height: 300, Layer: 4, Opacity: 1, Visible: true, PlaylistID: &playlistID})
		zoneLayout, err = service.SaveDraft(ctx, zoneLayout.ID, owner.User.ID, zoneLayout.DraftRevision, zoneDocument)
		if err != nil {
			t.Fatal(err)
		}
		_, err = service.Publish(ctx, zoneLayout.ID, owner.User.ID, zoneLayout.DraftRevision)
		if fixture.shouldPass && err != nil {
			t.Fatalf("%s zone should publish: %v", fixture.name, err)
		}
		if fixture.shouldPass {
			// A Playlist that was valid when the Layout published can change
			// later; assignment readiness runs this same check and must catch it.
			if err = ValidatePlaylistZoneItems(ctx, pool, &playlistID); err != nil {
				t.Fatalf("%s zone playlist is still valid: %v", fixture.name, err)
			}
			if _, err = pool.Exec(ctx, `INSERT INTO playlist_items(id,playlist_id,layout_id,position)VALUES($1,$2,$3,1)`, uuid.New(), playlistID, nestedLayout.ID); err != nil {
				t.Fatal(err)
			}
			err = ValidatePlaylistZoneItems(ctx, pool, &playlistID)
			if err == nil || !strings.Contains(err.Error(), "Nested (Layout)") || !strings.Contains(err.Error(), `Playlist "`+fixture.name+`"`) {
				t.Fatalf("a nested Layout added to the %s zone playlist after publication should be reported by name, got %v", fixture.name, err)
			}
			err = nil
		}
		if !fixture.shouldPass && (err == nil || !strings.Contains(err.Error(), "nested Layouts are unsupported")) {
			t.Fatalf("%s zone should be rejected, got %v", fixture.name, err)
		}
		if !fixture.shouldPass {
			// The rejection names the Playlist and the offending item so the operator can act on it.
			var unsupported *PlaylistZoneUnsupportedError
			if !errors.As(err, &unsupported) {
				t.Fatalf("%s zone rejection should be a PlaylistZoneUnsupportedError, got %T", fixture.name, err)
			}
			for _, want := range []string{`Playlist "` + fixture.name + `"`, fixture.listed} {
				if !strings.Contains(err.Error(), want) {
					t.Fatalf("%s zone rejection %q should mention %q", fixture.name, err.Error(), want)
				}
			}
		}
	}
}

// TestLayoutDataSourceBindingAndPlacementRules verifies that a text primitive may bind
// directly to a Data Source field, and that a Data Source can never be a widget placement.
func TestLayoutDataSourceBindingAndPlacementRules(t *testing.T) {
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
	if _, err = pool.Exec(ctx, `TRUNCATE layouts, data_sources, widgets, assets, sessions, audit_logs, users, organization_settings CASCADE`); err != nil {
		t.Fatal(err)
	}
	owner, err := auth.NewService(pool, time.Hour).Setup(ctx, auth.SetupInput{OrganizationName: "Binding Test", OwnerName: "Owner", Username: "owner", Password: "correct horse battery staple"})
	if err != nil {
		t.Fatal(err)
	}
	service := NewService(pool)
	var organizationID uuid.UUID
	if err = pool.QueryRow(ctx, `SELECT id FROM organization_settings WHERE singleton=TRUE`).Scan(&organizationID); err != nil {
		t.Fatal(err)
	}
	dataSourceID := uuid.New()
	if _, err = pool.Exec(ctx, `INSERT INTO data_sources(id,organization_id,name,provider,configuration,created_by)VALUES($1,$2,'Lunch data','csv',jsonb_build_object('presentation','list'),$3)`, dataSourceID, organizationID, owner.User.ID); err != nil {
		t.Fatal(err)
	}

	layout, err := service.Create(ctx, owner.User.ID, "Binding board", "", "landscape", 1920, 1080)
	if err != nil {
		t.Fatal(err)
	}
	rev := layout.DraftRevision

	// A widget placement that points at a Data Source id (not a widget asset) is rejected:
	// Data Sources can never be placed in a Layout as visual content. A failed draft save
	// rolls back, so the draft revision is unchanged for the next attempt.
	rejected := validTestDocument()
	rejected.Placements = append(rejected.Placements, Placement{ID: uuid.New(), Type: "widget", Name: "Bad", X: 0, Y: 0, Width: 200, Height: 100, Layer: 3, Opacity: 1, Visible: true, WidgetID: &dataSourceID})
	if _, err = service.SaveDraft(ctx, layout.ID, owner.User.ID, rev, rejected); err == nil {
		t.Fatal("expected a Data Source placed as a widget to be rejected")
	}

	// A binding to an unknown Data Source is rejected.
	missing := validTestDocument()
	missing.Placements[0].Primitive.Binding = &Binding{DataSourceID: uuid.New(), Field: "title"}
	if _, err = service.SaveDraft(ctx, layout.ID, owner.User.ID, rev, missing); err == nil {
		t.Fatal("expected a binding to an unknown Data Source to be rejected")
	}

	// A text primitive that binds directly to a CSV Data Source field publishes cleanly.
	document := validTestDocument()
	document.Placements[0].Primitive.Binding = &Binding{DataSourceID: dataSourceID, Field: "title"}
	layout, err = service.SaveDraft(ctx, layout.ID, owner.User.ID, rev, document)
	if err != nil {
		t.Fatalf("save draft with data source binding: %v", err)
	}
	if _, err = service.Publish(ctx, layout.ID, owner.User.ID, layout.DraftRevision); err != nil {
		t.Fatalf("publish with data source binding: %v", err)
	}

	// So does a binding to a source of another kind, with or without records. A
	// source whose plugin is missing cannot supply a value.
	for provider, accepted := range map[string]bool{"weather": true, "calendar": true, "air_quality": true, "school-status": true, "missing.plugin": false} {
		id := uuid.New()
		if _, err = pool.Exec(ctx, `INSERT INTO data_sources(id,organization_id,name,provider,configuration,created_by)VALUES($1,$2,$3,$3,'{}',$4)`, id, organizationID, provider, owner.User.ID); err != nil {
			t.Fatal(err)
		}
		document.Placements[0].Primitive.Binding = &Binding{DataSourceID: id, Field: "temperature"}
		layout, err = service.SaveDraft(ctx, layout.ID, owner.User.ID, layout.DraftRevision, document)
		if err != nil {
			t.Fatalf("save draft with %s binding: %v", provider, err)
		}
		if _, err = service.Publish(ctx, layout.ID, owner.User.ID, layout.DraftRevision); (err == nil) != accepted {
			t.Fatalf("publish with %s binding: %v", provider, err)
		}
	}

	// A bundled plugin's feed is usable while its plugin is installed.
	feed := uuid.New()
	if _, err = pool.Exec(ctx, `INSERT INTO data_sources(id,organization_id,name,provider,configuration,created_by)VALUES($1,$2,'Periods','bell_schedule.periods','{}',$3)`, feed, organizationID, owner.User.ID); err != nil {
		t.Fatal(err)
	}
	document.Placements[0].Primitive.Binding = &Binding{DataSourceID: feed, Field: "name"}
	layout, err = service.SaveDraft(ctx, layout.ID, owner.User.ID, layout.DraftRevision, document)
	if err != nil {
		t.Fatalf("save draft with feed binding: %v", err)
	}
	if _, err = service.Publish(ctx, layout.ID, owner.User.ID, layout.DraftRevision); err == nil {
		t.Fatal("expected the feed of a plugin that is not installed to be rejected")
	}
	if _, err = pool.Exec(ctx, `INSERT INTO plugin_installations(organization_id,plugin_id,installed_by)VALUES($1,'bell_schedule',$2) ON CONFLICT DO NOTHING`, organizationID, owner.User.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = service.Publish(ctx, layout.ID, owner.User.ID, layout.DraftRevision); err != nil {
		t.Fatalf("publish with feed binding: %v", err)
	}
}

// TestLayoutYouTubePlacementRules verifies the server-side YouTube constraints
// that mirror the shared Player Runtime: a visible YouTube placement must be
// at least 200x200 pixels, and a layout may contain only one visible YouTube
// placement. The runtime refuses the same layouts with typed errors, so
// authoring rejects them first.
func TestLayoutYouTubePlacementRules(t *testing.T) {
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
	if _, err = pool.Exec(ctx, `TRUNCATE layouts, data_sources, widgets, assets, sessions, audit_logs, users, organization_settings CASCADE`); err != nil {
		t.Fatal(err)
	}
	owner, err := auth.NewService(pool, time.Hour).Setup(ctx, auth.SetupInput{OrganizationName: "YouTube Test", OwnerName: "Owner", Username: "owner", Password: "correct horse battery staple"})
	if err != nil {
		t.Fatal(err)
	}
	service := NewService(pool)
	var organizationID uuid.UUID
	if err = pool.QueryRow(ctx, `SELECT id FROM organization_settings WHERE singleton=TRUE`).Scan(&organizationID); err != nil {
		t.Fatal(err)
	}
	youtubeA, youtubeB := uuid.New(), uuid.New()
	for _, widgetID := range []uuid.UUID{youtubeA, youtubeB} {
		if _, err = pool.Exec(ctx, `INSERT INTO assets(id,organization_id,name,type,original_filename,detected_mime_type,sha256,original_size,processing_status,created_by)VALUES($1,$2,'YouTube','widget','youtube.json','application/json',$3,100,'ready',$4)`, widgetID, organizationID, make([]byte, 32), owner.User.ID); err != nil {
			t.Fatal(err)
		}
		if _, err = pool.Exec(ctx, `INSERT INTO widgets(asset_id,provider,config_version,configuration)VALUES($1,'youtube',1,'{}')`, widgetID); err != nil {
			t.Fatal(err)
		}
	}
	layout, err := service.Create(ctx, owner.User.ID, "YouTube board", "", "landscape", 1920, 1080)
	if err != nil {
		t.Fatal(err)
	}
	small := validTestDocument()
	small.Placements = append(small.Placements, Placement{ID: uuid.New(), Type: "widget", Name: "Trailer", X: 0, Y: 0, Width: 100, Height: 100, Layer: 2, Opacity: 1, Visible: true, WidgetID: &youtubeA})
	layout, err = service.SaveDraft(ctx, layout.ID, owner.User.ID, layout.DraftRevision, small)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = service.Publish(ctx, layout.ID, owner.User.ID, layout.DraftRevision); err == nil || !strings.Contains(err.Error(), "200 by 200") {
		t.Fatalf("expected youtube size validation, got %v", err)
	}
	sized := validTestDocument()
	sized.Placements = append(sized.Placements, Placement{ID: uuid.New(), Type: "widget", Name: "Trailer", X: 0, Y: 0, Width: 400, Height: 300, Layer: 2, Opacity: 1, Visible: true, WidgetID: &youtubeA})
	layout, err = service.SaveDraft(ctx, layout.ID, owner.User.ID, layout.DraftRevision, sized)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = service.Publish(ctx, layout.ID, owner.User.ID, layout.DraftRevision); err != nil {
		t.Fatalf("a 400x300 youtube placement should publish: %v", err)
	}
	pair := sized
	pair.Placements = append(pair.Placements, Placement{ID: uuid.New(), Type: "widget", Name: "Encore", X: 500, Y: 0, Width: 400, Height: 300, Layer: 3, Opacity: 1, Visible: true, WidgetID: &youtubeB})
	layout, err = service.SaveDraft(ctx, layout.ID, owner.User.ID, layout.DraftRevision, pair)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = service.Publish(ctx, layout.ID, owner.User.ID, layout.DraftRevision); err == nil || !strings.Contains(err.Error(), "only one visible youtube") {
		t.Fatalf("expected single youtube validation, got %v", err)
	}
	playlistID := uuid.New()
	if _, err = pool.Exec(ctx, `INSERT INTO playlists(id,organization_id,name,created_by) VALUES($1,$2,'YouTube rotation',$3)`, playlistID, organizationID, owner.User.ID); err != nil {
		t.Fatal(err)
	}
	for index, id := range []uuid.UUID{youtubeA, youtubeB} {
		if _, err = pool.Exec(ctx, `INSERT INTO playlist_items(id,playlist_id,asset_id,position,duration_ms) VALUES($1,$2,$3,$4,10000)`, uuid.New(), playlistID, id, index); err != nil {
			t.Fatal(err)
		}
	}
	zone := validTestDocument()
	zone.Placements = append(zone.Placements, Placement{ID: uuid.New(), Type: "playlistZone", Name: "Rotating YouTube", Width: 400, Height: 300, Opacity: 1, Visible: true, PlaylistID: &playlistID})
	if err = ValidatePlaybackLimits(ctx, pool, zone, contentdefs.MustLoad()); err != nil {
		t.Fatalf("sequential YouTube items treated as concurrent: %v", err)
	}
	zone.Placements[len(zone.Placements)-1].Width = 199
	if err = ValidatePlaybackLimits(ctx, pool, zone, contentdefs.MustLoad()); err == nil || !strings.Contains(err.Error(), "200 by 200") {
		t.Fatalf("small YouTube zone accepted: %v", err)
	}
	zone.Placements[len(zone.Placements)-1].Width = 400
	zone.Placements = append(zone.Placements, sized.Placements[len(sized.Placements)-1])
	if err = ValidatePlaybackLimits(ctx, pool, zone, contentdefs.MustLoad()); err == nil || !strings.Contains(err.Error(), "only one visible youtube") {
		t.Fatalf("simultaneous placement and zone accepted: %v", err)
	}
}

// A template is a copy that lists and publication leave alone.
func assertTemplates(t *testing.T, service *Service, user, layoutID uuid.UUID) {
	t.Helper()
	ctx := context.Background()
	yes, no := true, false
	template, err := service.Duplicate(ctx, layoutID, user, Copy{Name: "Lobby template", Template: &yes})
	if err != nil || !template.IsTemplate || template.Name != "Lobby template" || template.PreviewImageURL == "" {
		t.Fatalf("template = %#v err=%v", template, err)
	}
	if again, err := service.Duplicate(ctx, template.ID, user, Copy{}); err != nil || !again.IsTemplate || again.Name != "Lobby template copy" {
		t.Fatalf("copy of a template = %#v err=%v", again, err)
	} else if err = service.Delete(ctx, again.ID, user); err != nil {
		t.Fatal(err)
	}
	names := func(items []Summary) (names []string) {
		for _, item := range items {
			names = append(names, item.Name)
		}
		return names
	}
	saved, err := service.List(ctx, "", true, 1, 10)
	if err != nil || saved.Total != 1 || !slices.Equal(names(saved.Items), []string{"Lobby template"}) || !saved.Items[0].IsTemplate {
		t.Fatalf("templates = %#v err=%v", saved, err)
	}
	listed, err := service.List(ctx, "", false, 1, 10)
	if err != nil || listed.Total != 1 || !slices.Equal(names(listed.Items), []string{"Lobby board"}) {
		t.Fatalf("Layouts beside a template = %#v err=%v", listed, err)
	}
	if first, err := service.ListPublishedFirst(ctx, "", 10); err != nil || !slices.Equal(names(first), []string{"Lobby board"}) {
		t.Fatalf("operations list = %v err=%v", names(first), err)
	}
	if after, err := service.ListAfter(ctx, "", nil, 10); err != nil || !slices.Equal(names(after), []string{"Lobby board"}) {
		t.Fatalf("list after = %v err=%v", names(after), err)
	}
	if _, err = service.Publish(ctx, template.ID, user, template.DraftRevision); !errors.Is(err, ErrTemplate) {
		t.Fatalf("publication of a template: %v", err)
	}
	board, err := service.Duplicate(ctx, template.ID, user, Copy{Name: "Front desk", Template: &no})
	if err != nil || board.IsTemplate {
		t.Fatalf("Layout from a template = %#v err=%v", board, err)
	}
	if _, err = service.Publish(ctx, board.ID, user, board.DraftRevision); err != nil {
		t.Fatalf("publication of a Layout from a template: %v", err)
	}
	for _, id := range []uuid.UUID{board.ID, template.ID} {
		if err = service.Delete(ctx, id, user); err != nil {
			t.Fatal(err)
		}
	}
}
