package demo

import (
	"context"
	"testing"
	"time"
)

// TestShowcaseSeed seeds the presentation scenario twice and checks that it is
// a healthy, fully assigned Edge fleet with the same fixed records each time.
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
		want := len(showcaseScreens())
		if len(players) != want {
			t.Fatalf("showcase players = %d, want %d", len(players), want)
		}
		assertCount(t, pool, "SELECT count(*) FROM screens", want)
		assertCount(t, pool, "SELECT count(*) FROM screens WHERE NOT enabled", 0)
		assertCount(t, pool, "SELECT count(*) FROM device_pairing_sessions WHERE status='pending'", 0)
		// Healthy now, with exactly the written faults in the last day.
		assertCount(t, pool, `SELECT count(*) FROM screen_state_intervals i WHERE i.ended_at=(SELECT max(ended_at) FROM screen_state_intervals WHERE screen_id=i.screen_id) AND state <> 'healthy'`, 0)
		faults := 0
		for _, written := range showcaseRecentFaults {
			faults += len(written)
		}
		assertCount(t, pool, "SELECT count(*) FROM screen_state_intervals WHERE state <> 'healthy' AND started_at >= now() - interval '24 hours'", faults)
		// The day of expected playback the replay is measured against, all
		// closed before the seed and covering most of the day.
		assertCount(t, pool, "SELECT count(DISTINCT screen_id) FROM expected_playback_windows WHERE expected_start <= now() - interval '23 hours'", want)
		assertCount(t, pool, "SELECT count(*) FROM expected_playback_windows WHERE expected_end IS NULL AND expected_start < now() - interval '1 minute'", 0)
		// Every screen is a Tilecast Edge Player of the showcase release.
		assertCount(t, pool, "SELECT count(*) FROM screen_player_status WHERE player_family='edge' AND player_architecture='x86_64'", want)
		assertCount(t, pool, "SELECT count(*) FROM screens WHERE player_version='"+showcaseEdgeRelease+"'", want)
		assertCount(t, pool, "SELECT count(*) FROM assets WHERE deleted_at IS NULL AND type='image' AND processing_status='ready'", len(showcaseLibrary()))
		for _, item := range showcaseLibrary() {
			assertCount(t, pool, "SELECT count(*) FROM assets WHERE id='"+item.ID.String()+"'", 1)
		}
		for _, id := range []string{IDs.HallwaySplit.String(), Showcase.FrontOfficeWelcome.String(), Showcase.GameNight.String()} {
			assertCount(t, pool, "SELECT count(*) FROM layouts WHERE published_revision_id IS NOT NULL AND id='"+id+"'", 1)
		}
		assertCount(t, pool, "SELECT count(*) FROM playlist_drafts WHERE revision <> published_draft_revision", 0)
		assertCount(t, pool, "SELECT count(*) FROM campaign_releases WHERE campaign_id='"+Showcase.SeasonOfGiving.String()+"'", 1)
		assertCount(t, pool, "SELECT count(*) FROM schedules WHERE timezone <> '"+showcaseTimezone+"'", 0)
		for _, player := range players {
			manifest, _, err := svc.Playlists.BuildManifest(ctx, player.ScreenID)
			if err != nil || len(manifest.Assets) == 0 {
				t.Fatalf("screen %s has no playable assets: %v", player.ScreenID, err)
			}
			if manifest.Playlist == nil && manifest.Layout == nil && manifest.DirectFallbackPlaylist == nil && manifest.DirectFallbackLayout == nil {
				t.Fatalf("screen %s has no direct presentation", player.ScreenID)
			}
		}
	}
}

// TestShowcaseDatesFollowTheSeedDate keeps homecoming upcoming on every
// weekday: it starts on a Monday between seven and fourteen days ahead.
func TestShowcaseDatesFollowTheSeedDate(t *testing.T) {
	start := time.Date(2026, 11, 30, 9, 0, 0, 0, mustLocation(showcaseTimezone))
	for day := 0; day < 7; day++ {
		today := start.AddDate(0, 0, day)
		offset := showcaseHomecomingOffset(today)
		if offset < 7 || offset > 14 || today.AddDate(0, 0, offset).Weekday() != time.Monday {
			t.Fatalf("%s: homecoming offset %d does not land on a Monday one to two weeks ahead", today.Weekday(), offset)
		}
	}
}
