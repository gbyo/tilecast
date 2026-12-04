package demo

import (
	"sort"

	"github.com/tilecast/tilecast/apps/server/internal/contentdefs"
	"github.com/tilecast/tilecast/apps/server/internal/presentationcaps"
	"github.com/tilecast/tilecast/apps/server/internal/updates"
)

// The showcase fleet reports what a Tilecast Edge Player of the current
// Stable release reports, so Studio renders it as a real Edge screen. Every
// value below comes from the Edge implementation; edge_test.go replays the
// Edge sources so a change there fails here instead of drifting.

// showcaseEdgeRelease is the coordinated Stable release the showcase fleet
// runs. Edge stamps this name into its build, and the shared rule derives the
// update version code from it.
const showcaseEdgeRelease = "1.4.0"

// Edge reports its kernel release as the OS version and its hostname in the
// manufacturer field of the pairing request (apps/edge/tilecastd/src/pairing.rs).
// The qualified reference profile is an Intel mini PC on Debian 13 with a
// 1080p HDMI display (docs/tilecast-edge-qualification.md). Rotation and
// other resolutions are not qualified yet, so the showcase does not claim them.
func edgeDevice(hostname, kernel string) Device {
	code, _ := updates.EdgeVersionCode(showcaseEdgeRelease)
	return Device{
		Platform: "linux", Manufacturer: hostname, Model: "Linux x86_64", OSVersion: kernel,
		PlayerVersion: showcaseEdgeRelease, VersionCode: code, Width: 1920, Height: 1080, Density: 1,
		Family: "edge", Architecture: "x86_64",
	}
}

// edgePresentationSchemas are the schemas the Edge runtime renders: 1
// (declarative and web), 2 (Widget components), and 3 (component empty
// policy).
var edgePresentationSchemas = []int{1, 2, 3}

// edgeWebRuntimeVersion is the remote web runtime Edge reports while its
// isolated web renderer answers.
const edgeWebRuntimeVersion = 3

// edgeRuntimeCapabilities are the fixed entries Edge adds to the shared
// declarative profile: the external Widget frame ABI, the external Plugin
// surface ABI, media streaming, and the Plugin API v2 host with the services
// the Shared Player Runtime implements (crates/player-core/src/plugin_host.rs).
var edgeRuntimeCapabilities = map[string]int{
	"widget.external-runtime":     2,
	"plugin.external-runtime":     1,
	"media-streaming":             1,
	"plugin.host":                 2,
	"player.audio.cue":            1,
	"player.clock":                1,
	"player.fonts":                1,
	"player.media":                1,
	"player.presentation.observe": 1,
	"player.presentation.provide": 1,
	"player.surface":              1,
}

// edgeCapabilities is the nativePresentationCapabilities map of an Edge
// heartbeat: the shared declarative runtime, every core Widget component
// compiled into the runtime, and the fixed runtime entries.
func edgeCapabilities() map[string]int {
	capabilities := presentationcaps.SharedRuntime()
	for name, version := range edgeWidgetComponents() {
		capabilities[name] = version
	}
	for name, version := range edgeRuntimeCapabilities {
		capabilities[name] = version
	}
	return capabilities
}

// edgeWidgetComponents lists the Widget components compiled into the Player
// Runtime: the core Widgets and the Widgets of bundled plugins. Edge
// generates the same list from widgets/*/tilecast.widget.json and
// plugins/*/widgets/*/tilecast.widget.json at build time. Installed packages
// are not compiled into the runtime.
func edgeWidgetComponents() map[string]int {
	components := map[string]int{}
	catalog, err := contentdefs.Load()
	if err != nil {
		return components
	}
	for _, definition := range catalog.Widgets {
		if definition.Component == nil || (definition.Source.Kind != contentdefs.SourceKindCore && definition.Source.Kind != contentdefs.SourceKindPlugin) {
			continue
		}
		components[definition.Component.Capability()] = definition.Component.Version
	}
	return components
}

func sortedKeys(values map[string]int) []string {
	keys := make([]string, 0, len(values))
	for key := range values {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}
