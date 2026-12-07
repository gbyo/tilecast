package media

import (
	"encoding/json"
	"errors"

	"github.com/tilecast/tilecast/apps/server/internal/contentdefs"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// packageFeedProvider is the provider behavior of a feed an installed package
// publishes. The effective content catalog holds its definition, so it comes
// and goes with the package.
type packageFeedProvider struct {
	definition contentdefs.DataSourceDefinition
}

var _ plugin.DataSourceProvider = packageFeedProvider{}

// packageFeed returns the provider of an installed package's feed.
func (s *Service) packageFeed(id string) (plugin.DataSourceProvider, bool) {
	if s == nil || s.definitions == nil {
		return nil, false
	}
	definition, ok := s.definitions.DataSource(id)
	if !ok || definition.AdapterID != contentdefs.FeedAdapterID {
		return nil, false
	}
	return packageFeedProvider{definition: definition}, true
}

func (p packageFeedProvider) ProviderID() string { return p.definition.ID }

func (p packageFeedProvider) Traits() plugin.DataSourceTraits {
	traits := plugin.DataSourceTraits{RecordBased: true, ProducesFields: true}
	for _, field := range p.definition.OutputSchema.Fields {
		switch field.Type {
		case "date", "datetime":
			traits.Temporal = true
		case "number", "integer":
			traits.Numeric = true
		}
	}
	return traits
}

func (p packageFeedProvider) NormalizeConfiguration(json.RawMessage) (json.RawMessage, error) {
	return nil, errors.New(p.ExternalMessage("edit"))
}

func (p packageFeedProvider) FieldsFromConfig(json.RawMessage) []plugin.DataSourceField {
	fields := make([]plugin.DataSourceField, 0, len(p.definition.OutputSchema.Fields))
	for _, field := range p.definition.OutputSchema.Fields {
		fields = append(fields, plugin.DataSourceField{Key: field.Key, Label: field.Label, Type: field.Type})
	}
	return fields
}

func (p packageFeedProvider) Catalog() (string, string, string) {
	return p.definition.Name, p.definition.Category, p.definition.Description
}

func (p packageFeedProvider) CanonicalEditor() string {
	return "/plugins/store/" + p.definition.Source.PackageID + "/feeds/:id"
}
func (p packageFeedProvider) CanonicalCreator() string { return "" }
func (p packageFeedProvider) ManagedExternally() bool  { return true }
func (p packageFeedProvider) HiddenFromGallery() bool  { return true }
func (p packageFeedProvider) PublishedByPlugin() bool  { return true }

func (p packageFeedProvider) ExternalMessage(action string) string {
	if action == "delete" {
		return p.definition.Category + " publishes this Data Source. It is deleted when the plugin is removed."
	}
	return p.definition.Category + " publishes this Data Source. Its records change only through the plugin."
}
