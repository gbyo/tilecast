package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/contentdefs"
	"github.com/tilecast/tilecast/apps/server/internal/media"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
)

// The effective catalog is a Provider, which does not serialize. The route
// must answer the Provider's snapshot, or Studio sees an empty catalog and
// every Widget reads as an unavailable type.
func TestContentDefinitionsServesTheEffectiveCatalog(t *testing.T) {
	release := contentdefs.MustLoad()
	service := media.NewService(nil, nil, media.Config{})
	service.SetContentDefinitions(contentdefs.NewProvider(release))
	s := &server{media: service}

	response := httptest.NewRecorder()
	s.contentDefinitions(response, httptest.NewRequest(http.MethodGet, "/api/v1/content-definitions", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	var served struct {
		Data struct {
			Widgets     []json.RawMessage `json:"widgets"`
			DataSources []json.RawMessage `json:"dataSources"`
		} `json:"data"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &served); err != nil {
		t.Fatal(err)
	}
	if len(served.Data.Widgets) != len(release.Widgets) || len(served.Data.Widgets) == 0 {
		t.Fatalf("served %d Widgets, release catalog has %d", len(served.Data.Widgets), len(release.Widgets))
	}
	if len(served.Data.DataSources) != len(release.DataSources) || len(served.Data.DataSources) == 0 {
		t.Fatalf("served %d Data Sources, release catalog has %d", len(served.Data.DataSources), len(release.DataSources))
	}
}

// Studio matches a Data Source to a Widget by its definition. A bundled
// plugin's feed has none in the compiled catalog, so the route adds it, or
// the Widget editor says that no compatible data exists.
func TestContentDefinitionsDescribeBundledPluginFeeds(t *testing.T) {
	provider := contentdefs.NewProvider(contentdefs.MustLoad())
	service := media.NewService(nil, nil, media.Config{})
	service.SetContentDefinitions(provider)
	s := &server{media: service, plugins: plugins.NewService(nil, nil)}
	before := len(provider.Snapshot().DataSources)

	response := httptest.NewRecorder()
	s.contentDefinitions(response, httptest.NewRequest(http.MethodGet, "/api/v1/content-definitions", nil))
	var served struct {
		Data struct {
			DataSources []contentdefs.DataSourceDefinition `json:"dataSources"`
		} `json:"data"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &served); err != nil {
		t.Fatal(err)
	}
	found := map[string]contentdefs.DataSourceDefinition{}
	for _, definition := range served.Data.DataSources {
		found[definition.ID] = definition
	}
	feeds := s.plugins.FeedDefinitions()
	if len(feeds) == 0 || len(found) != before+len(feeds) {
		t.Fatalf("served %d definitions, want %d and %d feeds", len(found), before, len(feeds))
	}
	for _, feed := range feeds {
		served, ok := found[feed.ID]
		if !ok || served.OutputSchema.Kind != "records" || len(served.OutputSchema.Fields) == 0 || served.RefreshBehavior != "managed" {
			t.Fatalf("feed %s is served as %+v", feed.ID, served)
		}
	}
	if len(provider.Snapshot().DataSources) != before {
		t.Fatal("serving the feeds changed the shared catalog")
	}
}
