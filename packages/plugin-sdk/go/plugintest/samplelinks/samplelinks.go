// Package samplelinks is a test-only Plugin Manifest API 3 plugin that
// declares public links. Host tests load it to prove link creation, the
// public redirect, scan counts, and origin approval.
package samplelinks

import "github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"

// ID is the sample plugin's identifier.
const ID = "sample_links"

const manifest = `{
  "apiVersion": 3,
  "id": "sample_links",
  "definitionVersion": 1,
  "name": "Sample Links",
  "description": "A test plugin on Plugin Manifest API 3 with public links.",
  "category": "Display",
  "icon": "qr-code",
  "maintainers": ["@gbyo"],
  "instanceNoun": { "singular": "poster", "plural": "posters" },
  "server": { "entrypoint": "./plugin.go" },
  "api": { "basePaths": ["/plugins/sample-links"] },
  "studio": { "route": "/plugins/sample-links" },
  "services": ["links.create@1", "links.stats@1"],
  "instances": [
    {
      "kind": "poster",
      "noun": { "singular": "poster", "plural": "posters" },
      "path": "posters",
      "operations": { "singular": "SamplePoster", "plural": "SamplePosters" },
      "targeting": "none",
      "schedule": "none",
      "fields": [{ "key": "title", "label": "Title", "control": "text", "required": true, "maxLength": 80 }]
    }
  ],
  "links": [
    { "id": "signup", "title": "Sign-up page", "origins": ["https://forms.example.org"], "counting": "total", "maxLifetimeDays": 30 },
    { "id": "partner", "title": "Partner page", "operator": true, "counting": "screen", "maxLifetimeDays": 400 }
  ]
}`

// Plugin is the sample links plugin.
type Plugin struct {
	plugin.Bundle
	services *plugin.Services
}

// UseServices receives the typed service client.
func (p *Plugin) UseServices(services *plugin.Services) { p.services = services }

// Services returns the client the host gave the plugin.
func (p *Plugin) Services() *plugin.Services { return p.services }

// New returns the sample links plugin.
func New() *Plugin { return &Plugin{Bundle: plugin.NewBundle([]byte(manifest), nil)} }
