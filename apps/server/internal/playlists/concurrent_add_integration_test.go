package playlists

import (
	"encoding/json"
	"sync"
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/media"
)

// Two adds to one playlist used to read the same next position before either
// took the draft row lock, so the second insert violated the position
// uniqueness. Every add must succeed and receive its own position.
func TestConcurrentAddsToOnePlaylistGetDistinctPositions(t *testing.T) {
	f := setupCapabilityFixture(t)
	configuration, _ := json.Marshal(map[string]any{
		"timezone": "UTC", "format": "24", "showSeconds": true, "foregroundColor": "#ffffff", "backgroundColor": "#111111",
	})
	widget, err := f.media.CreateWidget(f.ctx, f.user, media.WidgetInput{Provider: "clock", Name: "Clock", Configuration: configuration})
	if err != nil {
		t.Fatal(err)
	}
	playlist, err := f.service.Create(f.ctx, f.user, "Quick adds", "", "static")
	if err != nil {
		t.Fatal(err)
	}
	duration := int64(10_000)
	const adds = 8
	errs := make(chan error, adds)
	var wg sync.WaitGroup
	for range adds {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := f.service.AddItem(f.ctx, playlist.ID, f.user, ItemInput{AssetID: widget.ID, DurationMS: &duration, DeliveryPolicy: "stream"})
			errs <- err
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("a concurrent add failed: %v", err)
		}
	}
	var items, positions int
	if err := f.pool.QueryRow(f.ctx, `SELECT count(*),count(DISTINCT position) FROM playlist_draft_items WHERE playlist_id=$1`, playlist.ID).Scan(&items, &positions); err != nil {
		t.Fatal(err)
	}
	if items != adds || positions != adds {
		t.Fatalf("draft holds %d items at %d positions, want %d of each", items, positions, adds)
	}
}
