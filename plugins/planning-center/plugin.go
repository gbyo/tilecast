// Package planningcenter is the Planning Center plugin: a church's events and
// service times published as feeds for the event Widgets.
package planningcenter

import (
	"embed"

	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
	"github.com/tilecast/tilecast/plugins/planning-center/server"
)

//go:embed tilecast.plugin.json
var manifest []byte

// automationJSON is the Automation Contract v1 document pluginctl
// generates from the manifest's instance kinds, for operator clients.
//
//go:embed automation.gen.json
var automationJSON []byte

// Store metadata and artwork describe the plugin without changing its capabilities.
//
//go:embed tilecast.store.json
var storeJSON []byte

//go:embed store/*.webp
var storeFiles embed.FS

// New returns the plugin.
func New() plugin.Plugin {
	return server.New(plugin.NewBundle(manifest, nil).WithStore(storeJSON, storeFiles), automationJSON)
}
