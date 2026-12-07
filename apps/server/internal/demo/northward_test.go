package demo

import (
	"context"
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/approvals"
)

// TestNorthwardSeed seeds the campaign scenario twice. Every screen plays the
// Layout, which must have no artwork or QR Code yet: the homepage tour records
// those being added and published.
func TestNorthwardSeed(t *testing.T) {
	pool := openDemoDatabase(t)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, "TRUNCATE organization_settings,users CASCADE"); err != nil {
		t.Fatal(err)
	}
	svc := newTestServices(t, pool)
	for i := 0; i < 2; i++ {
		players, err := Seed(ctx, svc, ScenarioNorthward)
		if err != nil {
			t.Fatal(err)
		}
		if want := len(northwardScreens()); len(players) != want {
			t.Fatalf("northward players = %d, want %d", len(players), want)
		}
		for _, player := range players {
			manifest, _, err := svc.Playlists.BuildManifest(ctx, player.ScreenID)
			if err != nil {
				t.Fatal(err)
			}
			if layout := manifest.DirectFallbackLayout; layout == nil && manifest.Layout == nil {
				t.Fatalf("screen %s does not play the Layout", player.ScreenID)
			}
		}
		assertCount(t, pool, "SELECT count(*) FROM assets WHERE deleted_at IS NULL AND type='image' AND processing_status='ready'", 4)
		assertCount(t, pool, "SELECT count(*) FROM assets WHERE id='"+Northward.ActNow.String()+"'", 1)
		assertCount(t, pool, "SELECT count(*) FROM layouts WHERE published_revision_id IS NOT NULL AND id='"+Northward.NoSparePlanet.String()+"'", 1)
		layout, err := svc.Layouts.Get(ctx, Northward.NoSparePlanet)
		if err != nil {
			t.Fatal(err)
		}
		if layout.Draft.Canvas.BackgroundColor != northwardInk {
			t.Fatalf("canvas background = %s", layout.Draft.Canvas.BackgroundColor)
		}
		for _, placement := range layout.Draft.Placements {
			if placement.Type != "primitive" {
				t.Fatalf("draft already has %s %q", placement.Type, placement.Name)
			}
			if primitive := placement.Primitive; primitive.Kind == "text" && primitive.FontID == nil {
				t.Fatalf("%q does not use a library font", placement.Name)
			}
		}
		published, err := svc.Approvals.SubmitAndPublish(ctx, IDs.Owner, ownerAuthority(), approvals.TypeLayout, Northward.NoSparePlanet, layout.DraftRevision)
		if err != nil {
			t.Fatal(err)
		}
		if screens, stores := published.Submission.AffectedScreenCount, published.Submission.AffectedLocationCount; screens != 9 || stores != 3 {
			t.Fatalf("publishing reports %d screens across %d locations, want 9 across 3", screens, stores)
		}
	}
}
