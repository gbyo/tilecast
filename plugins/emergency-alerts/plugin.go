// Package emergencyalerts is the Emergency Alerts plugin.
package emergencyalerts

import (
	"embed"

	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
	"github.com/tilecast/tilecast/plugins/emergency-alerts/server"
)

//go:embed tilecast.plugin.json
var manifest []byte

//go:embed migrations/*.sql
var migrations embed.FS

// Store metadata and artwork describe the plugin without changing its capabilities.
//
//go:embed tilecast.store.json
var storeJSON []byte

//go:embed store/*.webp
var storeFiles embed.FS

// automationJSON is the resolved Automation Contract v1 document pluginctl
// generates from the manifest's instance kind.
//
//go:embed automation.gen.json
var automationJSON []byte

func New() plugin.Plugin {
	return server.New(plugin.NewBundle(manifest, migrations).WithStore(storeJSON, storeFiles), automationJSON)
}
