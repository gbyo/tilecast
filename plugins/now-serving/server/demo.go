package server

import (
	"context"

	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// DemoInstances adds the queue of a school's front office.
func (p *Plugin) DemoInstances(context.Context, plugin.Demo) ([]plugin.DemoInstance, error) {
	return []plugin.DemoInstance{{Kind: Kind, Name: "Front office", Enabled: true, Configuration: map[string]any{
		"prefix": "A", "digits": 2.0, "firstNumber": 1.0, "lastNumber": 99.0,
		"counters":   []any{"Window 1", "Window 2", "Window 3"},
		"resetDaily": true, "timezone": "America/New_York",
	}}}, nil
}
