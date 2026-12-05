package samplecapabilities

import (
	"testing"

	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

func TestCapabilityRoutesAndKeys(t *testing.T) {
	p := New()
	if err := plugin.CheckDeclarations(p); err != nil {
		t.Fatal(err)
	}
	m := p.Manifest()
	routes, err := plugin.CollectRoutes(m, p)
	if err != nil {
		t.Fatal(err)
	}
	if len(routes) != 4 || !routes[0].Access.IsCapability() || routes[0].Access.Capability() != "advance" {
		t.Fatalf("routes = %+v", routes)
	}
	key, err := m.ResolveCapabilityReference("reset")
	if err != nil || key != "plugin.sample_counter.reset" {
		t.Fatalf("reset key = %q, %v", key, err)
	}
	if key, err = m.ResolveCapabilityReference("screen.read"); err != nil || key != "screen.read" {
		t.Fatalf("core key = %q, %v", key, err)
	}
}
