package samplelinks

import (
	"testing"

	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

func TestManifestDeclaresLinks(t *testing.T) {
	p := New()
	if err := plugin.CheckDeclarations(p); err != nil {
		t.Fatal(err)
	}
	if _, ok := p.Manifest().LinkByID("partner"); !ok {
		t.Fatal("partner link kind missing")
	}
}
