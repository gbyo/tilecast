// Package samplecapabilities is a test plugin on Plugin Manifest API 3 that
// declares plugin capabilities and routes that require them: a counter that
// a clerk advances and a supervisor resets.
package samplecapabilities

import (
	"net/http"
	"sync"

	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// ID is the sample plugin's identifier.
const ID = "sample_counter"

const manifest = `{
  "apiVersion": 3,
  "id": "sample_counter",
  "definitionVersion": 1,
  "name": "Sample Counter",
  "description": "A test plugin with plugin capabilities.",
  "category": "Workflow",
  "icon": "hash",
  "maintainers": ["@gbyo"],
  "instanceNoun": { "singular": "counter", "plural": "counters" },
  "server": { "entrypoint": "./plugin.go" },
  "api": { "basePaths": ["/plugins/sample-counter"] },
  "studio": { "route": "/plugins/sample-counter", "entrypoint": "./studio/index.tsx", "additionalRoutes": ["/sample-counter/keypad"] },
  "access": {
    "capabilities": [
      { "name": "advance", "title": "Advance the counter", "description": "Call the next number." },
      { "name": "reset", "title": "Reset the counter", "description": "Start again from zero.", "requires": ["advance"] },
      { "name": "screens", "title": "See counter screens", "description": "List the screens that show the counter.", "requires": ["screen.read"] }
    ],
    "kiosks": [
      { "id": "keypad", "title": "Counter keypad", "route": "/sample-counter/keypad", "capabilities": ["advance", "reset"] }
    ]
  }
}`

// Plugin is the sample counter.
type Plugin struct {
	plugin.Bundle
	mu    sync.Mutex
	value int
}

// New returns a counter at zero.
func New() *Plugin { return &Plugin{Bundle: plugin.NewBundle([]byte(manifest), nil)} }

// Routes registers the counter routes.
func (p *Plugin) Routes(r plugin.Router) {
	r.Handle(http.MethodGet, "/plugins/sample-counter/value", plugin.AccessKiosk("advance"), p.read)
	r.Handle(http.MethodPost, "/plugins/sample-counter/advance", plugin.AccessKiosk("advance"), p.advance)
	r.Handle(http.MethodPost, "/plugins/sample-counter/reset", plugin.AccessKiosk("reset"), p.reset)
	r.Handle(http.MethodGet, "/plugins/sample-counter/screens", plugin.AccessCapability("screen.read"), p.read)
}

func (p *Plugin) read(w http.ResponseWriter, _ *http.Request) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	plugin.WriteData(w, http.StatusOK, map[string]int{"value": p.value})
	return nil
}

func (p *Plugin) advance(w http.ResponseWriter, r *http.Request) error {
	if principal, ok := plugin.PrincipalFrom(r.Context()); ok && principal.Kiosk != nil {
		w.Header().Set("X-Sample-Kiosk", principal.Kiosk.Name)
	}
	p.mu.Lock()
	p.value++
	p.mu.Unlock()
	return p.read(w, r)
}

func (p *Plugin) reset(w http.ResponseWriter, r *http.Request) error {
	p.mu.Lock()
	p.value = 0
	p.mu.Unlock()
	return p.read(w, r)
}
