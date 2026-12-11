package contentdefs

import (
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
	fields := make([]OutputField, 0, len(feed.Fields))
	for _, field := range feed.Fields {
		fields = append(fields, OutputField{Key: field.Key, Label: field.Label,
			Type: plugin.FeedField{Field: field}.DocumentType(), Required: field.Required})
	}
	return DataSourceDefinition{
		ID: feed.ProviderID(manifest.PackageID), Version: int(feed.Version), Source: source,
		Name: feed.Title, Description: description, Category: manifest.Name, Icon: "feed",
		DefaultConfiguration: map[string]any{},
		OutputSchema:         OutputSchema{Kind: "records", Fields: fields},
		AdapterID:            FeedAdapterID, RefreshBehavior: "managed", RequiresManifestV13: true,
	}
}
