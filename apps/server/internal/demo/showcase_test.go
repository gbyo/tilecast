package demo

import (
	"context"
	"testing"
)

func TestShowcaseSeed(t *testing.T) {
	pool := openDemoDatabase(t)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, "TRUNCATE organization_settings,users CASCADE"); err != nil {
		t.Fatal(err)
	}
	svc := newTestServices(t, pool)
	for i := 0; i < 2; i++ {
		players, err := Seed(ctx, svc, ScenarioNinetySix)
		if err != nil {
			t.Fatal(err)
		}
		if len(players) != 7 {
			t.Fatalf("showcase players = %d, want 7", len(players))
		}
		assertCount(t, pool, "SELECT count(*) FROM screens", 7)
		assertCount(t, pool, "SELECT count(*) FROM screens WHERE NOT enabled", 0)
		assertCount(t, pool, "SELECT count(*) FROM screen_state_intervals WHERE state IN ('offline','degraded','safe_mode')", 0)
		for _, player := range players {
			manifest, _, err := svc.Playlists.BuildManifest(ctx, player.ScreenID)
			if err != nil || len(manifest.Assets) == 0 {
				t.Fatalf("screen %s has no playable assets: %v", player.ScreenID, err)
			}
		}
	}
}
