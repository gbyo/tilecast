package playlists

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/media"
)

// A News Widget reaches the screen together with the stories of its feed.
func TestNewsWidgetProjectsItsFeed(t *testing.T) {
	f := setupCapabilityFixture(t)
	source := uuid.New()
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO data_sources(id,organization_id,name,provider,configuration,created_by)VALUES($1,$2,'School news','rss','{"url":"https://example.com/feed.xml","maxItems":10,"fields":{"title":true}}',$3)`, source, f.org, f.user); err != nil {
		t.Fatal(err)
	}
	payload, _ := json.Marshal(map[string]any{"records": []any{map[string]any{"id": "a", "title": "Library reopens"}}})
	if _, err := f.pool.Exec(f.ctx, `INSERT INTO data_source_refresh_states(data_source_id,cached_payload,cache_expires_at,parse_status,available_item_count)VALUES($1,$2::jsonb,$3,'ok',1)`, source, payload, time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	configuration, _ := json.Marshal(map[string]any{"dataSourceId": source.String()})
	widget, err := f.media.CreateWidget(f.ctx, f.user, media.WidgetInput{Provider: "news", Name: "News", Configuration: configuration})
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
	f.reportCapabilities(t, "{1,2}", map[string]int{"widget.tilecast.news": 1})
	if _, err = f.service.Assign(f.ctx, f.screen, playlist.ID, f.user); err != nil {
		t.Fatal(err)
	}
	manifest, _, err := f.service.BuildManifest(f.ctx, f.screen)
	if err != nil {
		t.Fatal(err)
	}
	if len(manifest.DataSources) != 1 || manifest.DataSources[0].DataDocument == nil {
		t.Fatalf("the News manifest has no feed: %+v", manifest.DataSources)
	}
	records := manifest.DataSources[0].DataDocument.Datasets[0].Records
	if len(records) != 1 {
		t.Fatalf("records = %+v", records)
	}
	if headline := records[0].Values["title"]; headline.Text == nil || *headline.Text != "Library reopens" {
		t.Fatalf("headline = %+v", headline)
	}
}
