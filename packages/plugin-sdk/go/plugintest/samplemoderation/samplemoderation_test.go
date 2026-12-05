package samplemoderation

import (
	"testing"

	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

func TestManifestDeclaresModeration(t *testing.T) {
	p := New()
	if err := plugin.CheckDeclarations(p); err != nil {
		t.Fatal(err)
	}
	queue, ok := p.Manifest().ModerationQueueByID("photos")
	if !ok || queue.PendingLimit() != 3 {
		t.Fatalf("queue = %+v, %v", queue, ok)
	}
}
