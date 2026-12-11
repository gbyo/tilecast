package playlists

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/contentdefs"
	"github.com/tilecast/tilecast/apps/server/internal/media"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

const feedProviderForTest = "acme.fleet-monitor.status"

// packageFeedSource puts a package feed in the catalog and returns the Data
// Source its activation created, published until expiry.
func (f *capabilityFixture) packageFeedSource(t *testing.T, expiry time.Time) uuid.UUID {
	t.Helper()
	manifest := packagemanifest.Manifest{APIVersion: 6, PackageID: "acme.fleet-monitor", Name: "Fleet Monitor"}
	definition := contentdefs.PackageFeedDefinition(manifest, packagemanifest.Feed{ID: "status", Version: 1, Title: "Status"},
		contentdefs.PackageSource("acme.fleet-monitor", "1.0.0", "sha256:"+strings.Repeat("a", 64)))
	definition.OutputSchema.Fields = []contentdefs.OutputField{{Key: "name", Label: "Name", Type: "text", Required: true}}
	if definition.ID != feedProviderForTest {
		t.Fatalf("provider = %s", definition.ID)
	}
	catalog, err := contentdefs.MustLoad().WithExternal(nil, []contentdefs.DataSourceDefinition{definition})
	if err != nil {
		t.Fatal(err)
	}
	f.service.SetContentDefinitions(catalog)
	f.media.SetContentDefinitions(catalog)
	id := uuid.New()
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO data_sources(id,organization_id,name,provider,config_version,configuration) VALUES($1,$2,'Fleet status',$3,1,'{}')`, id, f.org, feedProviderForTest); err != nil {
		t.Fatal(err)
	}
	payload, _ := json.Marshal(map[string]any{"datasets": []any{map[string]any{
		"id": "status", "kind": "records", "fields": []any{map[string]any{"key": "name", "label": "Name", "type": "text"}},
		"records":  []any{map[string]any{"id": "a", "values": map[string]any{"name": "Lobby screen"}}},
		"cachedAt": time.Now().UTC(), "staleAt": expiry, "expiresAt": expiry,
	}}})
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO data_source_refresh_states(data_source_id,next_refresh_at,last_success_at,cache_updated_at,cache_expires_at,cached_payload)
		VALUES($1,now()+interval '1 year',now(),now(),$2,$3)`, id, expiry, payload); err != nil {
		t.Fatal(err)
	}
	return id
}

// A package feed reaches only a Player that removes its values at their
// expiry: through a generic Widget, a Playlist, a nested Layout, and a direct
// Layout binding.
func TestPackageFeedNeedsDataExpiry(t *testing.T) {
	f := setupCapabilityFixture(t)
	expiry := time.Now().Add(time.Hour).UTC().Truncate(time.Second)
	source := f.packageFeedSource(t, expiry)

	raw, _ := json.Marshal(map[string]any{"dataSourceId": source, "columns": []any{map[string]any{"field": "name", "label": "", "align": "auto"}}})
	widget, err := f.media.CreateWidget(f.ctx, f.user, media.WidgetInput{Provider: "table", Name: "Status table", Configuration: raw})
	if err != nil {
		t.Fatalf("a generic Widget on a package feed: %v", err)
	}
	playlist, err := f.service.Create(f.ctx, f.user, "Status", "", "static")
	if err != nil {
		t.Fatal(err)
	}
	duration := int64(30_000)
	if _, err := f.service.AddItem(f.ctx, playlist.ID, f.user, ItemInput{AssetID: widget.ID, DurationMS: &duration, DeliveryPolicy: "stream"}); err != nil {
		t.Fatal(err)
	}
	publishDraftForTest(t, f.ctx, f.service, playlist.ID, f.user)
	layout := f.createLayoutBoundToSource(t, source)
	nested, err := f.service.Create(f.ctx, f.user, "Nested", "", "static")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO playlist_items(id,playlist_id,layout_id,position,duration_ms) VALUES($1,$2,$3,0,10000)`, uuid.New(), nested.ID, layout); err != nil {
		t.Fatal(err)
	}

	f.reportCapabilities(t, "{1,2,3}", nil)
	refused := func(err error) bool {
		return errors.Is(err, ErrConflict) && strings.Contains(err.Error(), "data.expiry@1") && strings.Contains(err.Error(), "Fleet status")
	}
	if _, err := f.service.Assign(f.ctx, f.screen, playlist.ID, f.user); !refused(err) {
		t.Fatalf("assigning a Playlist to an older Player = %v", err)
	}
	if err := f.service.ValidatePresentationTargets(f.ctx, nil, &layout, []uuid.UUID{f.screen}, nil); !refused(err) {
		t.Fatalf("a Layout binding on an older Player = %v", err)
	}
	if err := f.service.ValidatePresentationTargets(f.ctx, &nested.ID, nil, []uuid.UUID{f.screen}, nil); !refused(err) {
		t.Fatalf("a nested Layout on an older Player = %v", err)
	}

	f.reportCapabilities(t, "{1,2,3}", map[string]int{"data.expiry": 1})
	if _, err := f.service.Assign(f.ctx, f.screen, playlist.ID, f.user); err != nil {
		t.Fatalf("assigning to a capable Player: %v", err)
	}
	dataset := func() DocumentDataset {
		t.Helper()
		manifest, _, err := f.service.BuildManifest(f.ctx, f.screen)
		if err != nil {
			t.Fatal(err)
		}
		if len(manifest.DataSources) != 1 || manifest.DataSources[0].DataDocument == nil || len(manifest.DataSources[0].DataDocument.Datasets) != 1 {
			t.Fatalf("Data Sources = %+v", manifest.DataSources)
		}
		return manifest.DataSources[0].DataDocument.Datasets[0]
	}
	if d := dataset(); len(d.Records) != 1 || d.Cache.UpstreamExpiry == nil || !d.Cache.UpstreamExpiry.Equal(expiry) || d.Cache.Unavailable {
		t.Fatalf("capable Player dataset = %+v", d)
	}

	// A Player that goes back to an older version keeps playing without the
	// values.
	f.reportCapabilities(t, "{1,2,3}", nil)
	d := dataset()
	if len(d.Records) != 0 || !d.Cache.Unavailable || len(d.Fields) != 1 {
		t.Fatalf("older Player dataset = %+v", d)
	}
	if encoded, _ := json.Marshal(d); strings.Contains(string(encoded), "Lobby screen") {
		t.Fatalf("an older Player received a value: %s", encoded)
	}
}

// A mixed-version Display Group is refused as a whole.
func TestPackageFeedNeedsDataExpiryOnEveryGroupMember(t *testing.T) {
	f := setupCapabilityFixture(t)
	source := f.packageFeedSource(t, time.Now().Add(time.Hour))
	layout := f.createLayoutBoundToSource(t, source)
	f.reportCapabilities(t, "{1,2,3}", map[string]int{"data.expiry": 1})
	older := uuid.New()
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone)VALUES($1,$2,$3,'Old wall','android-tv','Google','ADT-3','14','0.4.0',1920,1080,2,'en-US','UTC')`, older, f.org, uuid.NewString()); err != nil {
		t.Fatal(err)
	}
	if err := f.service.ValidatePresentationTargets(f.ctx, nil, &layout, []uuid.UUID{f.screen}, nil); err != nil {
		t.Fatalf("a capable Player: %v", err)
	}
	err := f.service.ValidatePresentationTargets(f.ctx, nil, &layout, []uuid.UUID{f.screen, older}, nil)
	if !errors.Is(err, ErrConflict) || !strings.Contains(err.Error(), "Old wall") {
		t.Fatalf("a mixed group = %v", err)
	}
}

// An ordinary Data Source needs no new Player capability and carries no
// expiry.
func TestOrdinaryDataSourceHasNoHardExpiry(t *testing.T) {
	f := setupCapabilityFixture(t)
	source := f.createSchoolStatusSource(t, "School status")
	layout := f.createLayoutBoundToSource(t, source)
	f.reportCapabilities(t, "{1,2,3}", nil)
	if _, err := f.service.AssignPresentation(f.ctx, f.screen, nil, &layout, f.user); err != nil {
		t.Fatal(err)
	}
	manifest, _, err := f.service.BuildManifest(f.ctx, f.screen)
	if err != nil {
		t.Fatal(err)
	}
	for _, source := range manifest.DataSources {
		for _, dataset := range source.DataDocument.Datasets {
			if dataset.Cache.UpstreamExpiry != nil || dataset.Cache.Unavailable {
				t.Fatalf("dataset = %+v", dataset)
			}
		}
	}
}

// An update checks every screen that shows a Data Source before a feed takes
// it over: a screen whose Player cannot remove expired values is named.
func TestScreensWithoutDataExpiryNamesTheScreensThatShowASource(t *testing.T) {
	f := setupCapabilityFixture(t)
	source := f.packageFeedSource(t, time.Now().Add(time.Hour))
	raw, _ := json.Marshal(map[string]any{"dataSourceId": source, "columns": []any{map[string]any{"field": "name", "label": "", "align": "auto"}}})
	widget, err := f.media.CreateWidget(f.ctx, f.user, media.WidgetInput{Provider: "table", Name: "Status table", Configuration: raw})
	if err != nil {
		t.Fatal(err)
	}
	playlist, err := f.service.Create(f.ctx, f.user, "Status", "", "static")
	if err != nil {
		t.Fatal(err)
	}
	duration := int64(30_000)
	if _, err := f.service.AddItem(f.ctx, playlist.ID, f.user, ItemInput{AssetID: widget.ID, DurationMS: &duration, DeliveryPolicy: "stream"}); err != nil {
		t.Fatal(err)
	}
	publishDraftForTest(t, f.ctx, f.service, playlist.ID, f.user)

	blocked := func() []string {
		t.Helper()
		tx, err := f.pool.Begin(f.ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(f.ctx) //nolint:errcheck
		names, err := f.service.ScreensWithoutDataExpiryInTx(f.ctx, tx, source)
		if err != nil {
			t.Fatal(err)
		}
		return names
	}
	if names := blocked(); len(names) != 0 {
		t.Fatalf("no screen shows the source yet, got %v", names)
	}
	f.reportCapabilities(t, "{1,2,3}", map[string]int{"data.expiry": 1})
	if _, err := f.service.Assign(f.ctx, f.screen, playlist.ID, f.user); err != nil {
		t.Fatal(err)
	}
	if names := blocked(); len(names) != 0 {
		t.Fatalf("a capable Player is blocked: %v", names)
	}
	f.reportCapabilities(t, "{1,2,3}", nil)
	if names := blocked(); len(names) != 1 {
		t.Fatalf("an older Player is not named: %v", names)
	}
}

// The check follows a source only to the content that shows it. A screen
// whose Playlist shares an unrelated image with the feed's Playlist is not
// named; the same screen is named once it presents the Widget directly.
func TestScreensWithoutDataExpiryIgnoresSharedUnrelatedContent(t *testing.T) {
	f := setupCapabilityFixture(t)
	source := f.packageFeedSource(t, time.Now().Add(time.Hour))
	raw, _ := json.Marshal(map[string]any{"dataSourceId": source, "columns": []any{map[string]any{"field": "name", "label": "", "align": "auto"}}})
	widget, err := f.media.CreateWidget(f.ctx, f.user, media.WidgetInput{Provider: "table", Name: "Status table", Configuration: raw})
	if err != nil {
		t.Fatal(err)
	}
	lobby, err := f.service.Create(f.ctx, f.user, "Lobby", "", "static")
	if err != nil {
		t.Fatal(err)
	}
	duration := int64(30_000)
	if _, err := f.service.AddItem(f.ctx, lobby.ID, f.user, ItemInput{AssetID: widget.ID, DurationMS: &duration, DeliveryPolicy: "stream"}); err != nil {
		t.Fatal(err)
	}
	f.addReadyImageToPlaylist(t, lobby.ID)
	var image uuid.UUID
	if err := f.pool.QueryRow(f.ctx, `SELECT asset_id FROM playlist_items WHERE playlist_id=$1 AND asset_id<>$2`, lobby.ID, widget.ID).Scan(&image); err != nil {
		t.Fatal(err)
	}
	hallway, err := f.service.Create(f.ctx, f.user, "Hallway", "", "static")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO playlist_items(id,playlist_id,asset_id,position,duration_ms) VALUES($1,$2,$3,0,10000)`, uuid.New(), hallway.ID, image); err != nil {
		t.Fatal(err)
	}
	f.reportCapabilities(t, "{1,2,3}", nil)
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO screen_playlist_assignments(id,screen_id,playlist_id) VALUES($1,$2,$3)`, uuid.New(), f.screen, hallway.ID); err != nil {
		t.Fatal(err)
	}

	blocked := func() []string {
		t.Helper()
		tx, err := f.pool.Begin(f.ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(f.ctx) //nolint:errcheck
		names, err := f.service.ScreensWithoutDataExpiryInTx(f.ctx, tx, source)
		if err != nil {
			t.Fatal(err)
		}
		return names
	}
	if names := blocked(); len(names) != 0 {
		t.Fatalf("a screen that never shows the source is named: %v", names)
	}
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO presentation_overrides(id,organization_id,target_type,target_id,content_type,content_id,duration_seconds)
		VALUES($1,$2,'screen',$3,'asset',$4,0)`, uuid.New(), f.org, f.screen, widget.ID); err != nil {
		t.Fatal(err)
	}
	if names := blocked(); len(names) != 1 {
		t.Fatalf("a screen presenting the Widget directly is not named: %v", names)
	}
}
