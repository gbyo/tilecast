package playlists

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/media"
)

func TestV2OnlyWidgetsCompileAndNeedTheirCapability(t *testing.T) {
	service := releaseService()
	source := "11111111-1111-4111-8111-111111111111"
	for _, test := range []struct {
		provider, config string
		sources          int
	}{
		{"calendar-grid", `{"dataSourceId":"` + source + `","titleField":"title","startField":"startTime","view":"week"}`, 1},
		{"calendar-grid", `{"view":"month"}`, 0},
		{"celebrations", `{"dataSourceId":"` + source + `","nameField":"name","dateField":"date"}`, 1},
		{"daily-quote", `{"collection":"facts"}`, 0},
		{"wifi", `{"network":"Guest","password":"bright-otter-42"}`, 0},
		{"word-clock", `{"language":"fr"}`, 0},
	} {
		raw := json.RawMessage(test.config)
		component, err := service.compileWidgetComponent(test.provider, raw)
		if err != nil || component == nil {
			t.Fatalf("compile %s: %+v, %v", test.provider, component, err)
		}
		capability := "widget.tilecast." + test.provider
		if component.RequiredCapabilities[capability] != 1 || len(component.Component.DataSources) != test.sources {
			t.Fatalf("%s requirements: %+v", test.provider, component)
		}
		fallback, err := service.compileWidgetPresentationForPreset(test.provider, nil, raw, false)
		if err != nil || fallback != nil {
			t.Fatalf("%s must have no legacy fallback: %+v, %v", test.provider, fallback, err)
		}
		for native, want := range map[string]bool{capability: true, "widget.tilecast.clock": false} {
			supported, _ := presentationSupported(component, playerPresentationCapabilities{Reported: true, SchemaVersions: []int32{3}, Native: map[string]int{native: 1}})
			if supported != want {
				t.Fatalf("%s on a Player with %s: supported=%v", test.provider, native, supported)
			}
		}
	}
}

// A space is a legal part of a network name and of a password, so saving and publishing
// must not remove it.
func TestWifiCredentialsReachTheScreenUnchanged(t *testing.T) {
	f := setupCapabilityFixture(t)
	const network, password = "Guest ", " two  words "
	configuration, _ := json.Marshal(map[string]any{"network": network, "password": password, "heading": " Visitors "})
	widget, err := f.media.CreateWidget(f.ctx, f.user, media.WidgetInput{Provider: "wifi", Name: "Guest Wi-Fi", Configuration: configuration})
	if err != nil {
		t.Fatal(err)
	}
	playlist, err := f.service.Create(f.ctx, f.user, "Lobby", "", "static")
	if err != nil {
		t.Fatal(err)
	}
	duration := int64(30_000)
	if _, err = f.service.AddItem(f.ctx, playlist.ID, f.user, ItemInput{AssetID: widget.ID, DurationMS: &duration, DeliveryPolicy: "stream"}); err != nil {
		t.Fatal(err)
	}
	publishDraftForTest(t, f.ctx, f.service, playlist.ID, f.user)
	f.reportCapabilities(t, "{1,2}", map[string]int{"widget.tilecast.wifi": 1})
	if _, err = f.service.Assign(f.ctx, f.screen, playlist.ID, f.user); err != nil {
		t.Fatal(err)
	}
	manifest, _, err := f.service.BuildManifest(f.ctx, f.screen)
	if err != nil {
		t.Fatal(err)
	}
	component := onlyWidget(t, manifest).Presentation.Component
	if component == nil {
		t.Fatal("the manifest has no Wi-Fi component")
	}
	encoded, _ := json.Marshal(component.Config)
	var config struct{ Network, Password, Heading string }
	if err := json.Unmarshal(encoded, &config); err != nil {
		t.Fatal(err)
	}
	if config.Network != network || config.Password != password || config.Heading != "Visitors" {
		t.Fatalf("config = %+v", config)
	}
}

// A feed picture is a private asset. A Widget gets it only from the Data Source that
// stored it.
func TestNewsPictureIsGrantedOnlyFromItsOwnSource(t *testing.T) {
	f := setupCapabilityFixture(t)
	insertPicture := func(owner uuid.UUID) (uuid.UUID, uuid.UUID) {
		assetID, variantID := uuid.New(), uuid.New()
		if _, err := f.pool.Exec(f.ctx, `INSERT INTO assets(id,organization_id,name,type,original_filename,detected_mime_type,sha256,original_size,width,height,processing_status,origin,owning_plugin)VALUES($1,$2,'feed-picture','image','feed-picture','image/png',$3,100,800,600,'ready','form_attachment','tilecast.data_sources')`, assetID, f.org, make([]byte, 32)); err != nil {
			t.Fatal(err)
		}
		if _, err := f.pool.Exec(f.ctx, `INSERT INTO asset_variants(id,asset_id,kind,storage_provider,storage_key,mime_type,file_size,sha256,width,height,player_compatible)VALUES($1,$2,'original','local',$3,'image/png',100,$4,800,600,TRUE)`, variantID, assetID, "variants/"+assetID.String(), make([]byte, 32)); err != nil {
			t.Fatal(err)
		}
		key := make([]byte, 32)
		copy(key, assetID[:])
		if _, err := f.pool.Exec(f.ctx, `INSERT INTO data_source_images(data_source_id,url_sha256,asset_id,byte_size)VALUES($1,$2,$3,100)`, owner, key, assetID); err != nil {
			t.Fatal(err)
		}
		return assetID, variantID
	}
	sourceID, otherID := uuid.New(), uuid.New()
	for _, id := range []uuid.UUID{sourceID, otherID} {
		if _, err := f.pool.Exec(f.ctx, `INSERT INTO data_sources(id,organization_id,name,provider,configuration,created_by)VALUES($1,$2,$3,'rss',$4::jsonb,$5)`, id, f.org, "News "+id.String(),
			`{"url":"https://news.example/feed.xml","maxItems":10,"fields":{"title":true},"sort":"source","refreshIntervalSeconds":3600,"stalenessLimitHours":168,"downloadImages":true}`, f.user); err != nil {
			t.Fatal(err)
		}
	}
	own, ownVariant := insertPicture(sourceID)
	foreign, _ := insertPicture(otherID)
	payload, _ := json.Marshal(media.StructuredPreparedData{CachedAt: time.Now(), StaleAt: time.Now().Add(time.Hour), Records: []media.StructuredRecord{
		{ID: "1", Title: "Trail reopens", ImageAssetID: own.String()}, {ID: "2", Title: "Another source", ImageAssetID: foreign.String()},
	}})
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO data_source_refresh_states(data_source_id,cached_payload,cache_updated_at,cache_expires_at,parse_status,available_item_count)VALUES($1,$2::jsonb,now(),now()+interval '1 hour','success',2)`, sourceID, payload); err != nil {
		t.Fatal(err)
	}
	configuration, _ := json.Marshal(map[string]any{"dataSourceId": sourceID.String(), "displayStyle": "pictures", "imageField": "picture"})
	widget, err := f.media.CreateWidget(f.ctx, f.user, media.WidgetInput{Provider: "news", Name: "Local news", Configuration: configuration})
	if err != nil {
		t.Fatal(err)
	}
	playlist, err := f.service.Create(f.ctx, f.user, "News", "", "static")
	if err != nil {
		t.Fatal(err)
	}
	duration := int64(30_000)
	if _, err = f.service.AddItem(f.ctx, playlist.ID, f.user, ItemInput{AssetID: widget.ID, DurationMS: &duration, DeliveryPolicy: "stream"}); err != nil {
		t.Fatal(err)
	}
	publishDraftForTest(t, f.ctx, f.service, playlist.ID, f.user)
	f.reportCapabilities(t, "{1,2}", map[string]int{"widget.tilecast.news": 2})
	if _, err = f.service.Assign(f.ctx, f.screen, playlist.ID, f.user); err != nil {
		t.Fatal(err)
	}
	manifest, _, err := f.service.BuildManifest(f.ctx, f.screen)
	if err != nil {
		t.Fatal(err)
	}
	component := onlyWidget(t, manifest).Presentation.Component
	if component == nil || len(component.Media) != 1 || component.Media[0] != (ComponentMediaRef{AssetID: own.String(), VariantID: ownVariant.String()}) {
		documents, _ := json.Marshal(manifest.DataSources)
		t.Fatalf("component = %+v, data %s", component, documents)
	}
}
