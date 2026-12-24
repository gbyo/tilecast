package contentdefs

import (
	"github.com/tilecast/tilecast/packages/config-schema/go/configschema"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// FeedAdapterID is the adapter of a feed an installed package publishes. The
// feed host writes its records, so it has no configuration, and only the
// Server composes a definition that uses it.
const FeedAdapterID = "plugin_feed"

// PackageFeedDefinition composes the catalog definition of a declared feed.
func PackageFeedDefinition(manifest packagemanifest.Manifest, feed packagemanifest.Feed, source ExtensionSource) DataSourceDefinition {
	description := feed.Description
	if description == "" {
		description = "Records that " + manifest.Name + " publishes."
	}
	return DataSourceDefinition{
		ID: feed.ProviderID(manifest.PackageID), Version: int(feed.Version), Source: source,
		Name: feed.Title, Description: description, Category: manifest.Name, Icon: "feed",
		DefaultConfiguration: map[string]any{},
		OutputSchema:         OutputSchema{Kind: "records", Fields: feedOutputFields(feed.Fields)},
		AdapterID:            FeedAdapterID, RefreshBehavior: "managed", RequiresManifestV13: true,
	}
}

func feedOutputFields(declared []configschema.Field) []OutputField {
	fields := make([]OutputField, 0, len(declared))
	for _, field := range declared {
		fields = append(fields, OutputField{Key: field.Key, Label: field.Label,
			Type: plugin.FeedField{Field: field}.DocumentType(), Required: field.Required})
	}
	return fields
}

// PluginFeedDefinition describes a bundled plugin's feed to Studio, so its
// Widget editor offers the datasets of the feed. The Server serves it beside
// the catalog and never composes it into one: a bundled feed keeps its own
// provider, and only a package feed needs the expiry rules of FeedAdapterID
// at compilation.
func PluginFeedDefinition(pluginID, pluginName string, feed plugin.Feed) DataSourceDefinition {
	description := feed.Description
	if description == "" {
		description = "Records that " + pluginName + " publishes."
	}
	declared := make([]configschema.Field, 0, len(feed.Fields))
	for _, field := range feed.Fields {
		declared = append(declared, field.Field)
	}
	return DataSourceDefinition{
		ID: feed.ProviderID(pluginID), Version: feed.Version, Source: PluginSource(pluginID),
		Name: feed.Title, Description: description, Category: pluginName, Icon: "feed",
		DefaultConfiguration: map[string]any{},
		OutputSchema:         OutputSchema{Kind: "records", Fields: feedOutputFields(declared)},
		AdapterID:            FeedAdapterID, RefreshBehavior: "managed",
	}
}
