package playlists

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/externalplugins"
)

type externalProjector struct {
	entries     []externalplugins.Entry
	calls       int
	projectedAt time.Time
}

func (p *externalProjector) ManifestForScreen(context.Context, uuid.UUID) ([]externalplugins.Entry, error) {
	p.calls++
	p.projectedAt = time.Now().UTC()
	return p.entries, nil
}

func TestExternalPluginManifestRequiresGenericCapability(t *testing.T) {
	f := setupCapabilityFixture(t)
	projector := &externalProjector{}
	f.service.SetExternalPluginProjector(projector)
	if _, _, err := f.service.BuildManifest(f.ctx, f.screen); err != nil {
		t.Fatal(err)
	}
	if projector.calls != 0 {
		t.Fatal("unreported Player received external plugin execution")
	}
	// Windows and Android report the Widget frame ABI but not the plugin one.
	// The two capabilities are never aliases of each other.
	f.reportCapabilities(t, "{1,2,3}", map[string]int{"widget.external-runtime": 2})
	if _, _, err := f.service.BuildManifest(f.ctx, f.screen); err != nil {
		t.Fatal(err)
	}
	if projector.calls != 0 {
		t.Fatal("a Player reporting only the Widget frame ABI received external plugin execution")
	}
	f.reportCapabilities(t, "{1,2,3}", map[string]int{"plugin.external-runtime": 1})
	manifest, _, err := f.service.BuildManifest(f.ctx, f.screen)
	if err != nil {
		t.Fatal(err)
	}
	if manifest.SchemaVersion != 20 || len(manifest.Plugins) != 0 || projector.calls != 1 {
		t.Fatalf("empty capable manifest: schema=%d plugins=%d calls=%d", manifest.SchemaVersion, len(manifest.Plugins), projector.calls)
	}
	projector.entries = []externalplugins.Entry{{ID: "acme.surface.corner", Type: "external_plugin", Version: 1}}
	manifest, _, err = f.service.BuildManifest(f.ctx, f.screen)
	if err != nil {
		t.Fatal(err)
	}
	if manifest.SchemaVersion != 20 || len(manifest.Plugins) != 1 || manifest.Plugins[0].External == nil {
		t.Fatal("generic external entry did not join the manifest")
	}
}

// Clock synchronization samples must be taken after manifest projection.
// A slow projection must not shift the Player's shared playback grid, and
// sampling a new time must not invalidate an otherwise identical manifest.
func TestManifestServerTimeSamplesAfterProjection(t *testing.T) {
	f := setupCapabilityFixture(t)
	projector := &externalProjector{}
	f.service.SetExternalPluginProjector(projector)
	f.reportCapabilities(t, "{1,2,3}", map[string]int{"plugin.external-runtime": 1})
	first, etag, err := f.service.BuildManifest(f.ctx, f.screen)
	if err != nil {
		t.Fatal(err)
	}
	if projector.calls != 1 || first.ServerTime.Before(projector.projectedAt) || first.ServerTime.After(time.Now().UTC()) {
		t.Fatalf("manifest clock sample %v did not follow projection at %v", first.ServerTime, projector.projectedAt)
	}
	second, secondETag, err := f.service.BuildManifest(f.ctx, f.screen)
	if err != nil {
		t.Fatal(err)
	}
	if projector.calls != 2 || second.ServerTime.Before(projector.projectedAt) || second.ServerTime.After(time.Now().UTC()) {
		t.Fatalf("second manifest clock sample %v did not follow projection at %v", second.ServerTime, projector.projectedAt)
	}
	if secondETag != etag || second.ManifestVersion != first.ManifestVersion {
		t.Fatal("clock sampling changed the stable manifest identity")
	}
}
