package demo

import (
	"os"
	"regexp"
	"strconv"
	"testing"
	"time"

	"github.com/tilecast/tilecast/apps/server/internal/playlists"
)

// TestEdgeProfileMatchesTheEdgeSources keeps the showcase fleet honest: every
// capability it reports is one tilecastd reports, at the same version.
func TestEdgeProfileMatchesTheEdgeSources(t *testing.T) {
	pairs := regexp.MustCompile(`\("([a-z0-9.\-]+)",\s*(\d+)\)`)
	read := func(path string) map[string]int {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		values := map[string]int{}
		for _, match := range pairs.FindAllStringSubmatch(string(data), -1) {
			version, _ := strconv.Atoi(match[2])
			values[match[1]] = version
		}
		return values
	}
	widgets := read("../../../../apps/edge/tilecastd/src/widget_capabilities.rs")
	if got := edgeWidgetComponents(); len(got) != len(widgets) {
		t.Fatalf("widget components = %v, Edge reports %v", got, widgets)
	}
	for name, version := range widgets {
		if edgeWidgetComponents()[name] != version {
			t.Fatalf("%s: showcase %d, Edge %d", name, edgeWidgetComponents()[name], version)
		}
	}
	for name, version := range read("../../../../crates/player-core/src/plugin_host.rs") {
		if edgeRuntimeCapabilities[name] != version {
			t.Fatalf("player service %s: showcase %d, Player Core %d", name, edgeRuntimeCapabilities[name], version)
		}
	}
	frames, err := os.ReadFile("../../../../crates/player-types/src/frames.rs")
	if err != nil {
		t.Fatal(err)
	}
	for name, constant := range map[string]string{"widget.external-runtime": "EXTERNAL_RUNTIME_FRAME_VERSION", "plugin.external-runtime": "EXTERNAL_PLUGIN_RUNTIME_VERSION"} {
		match := regexp.MustCompile(constant + `: u32 = (\d+);`).FindStringSubmatch(string(frames))
		if match == nil || strconv.Itoa(edgeRuntimeCapabilities[name]) != match[1] {
			t.Fatalf("%s does not match %s", name, constant)
		}
	}
	if code, ok := edgeDevice("host", "kernel").VersionCode, true; !ok || code <= 0 {
		t.Fatal("the showcase Edge release has no version code")
	}
}

// TestCurrentItemFollowsEpochSlots places items back to back on the clock.
func TestCurrentItemFollowsEpochSlots(t *testing.T) {
	ten, five := int64(10_000), int64(5_000)
	items := []playlists.ManifestItem{{AssetType: "image", DurationMS: &ten}, {AssetType: "image", DurationMS: &five}}
	at := time.Unix(1_800_000_000, 0) // a multiple of the 15 s cycle
	for offset, want := range map[time.Duration]int{0: 0, 9 * time.Second: 0, 10 * time.Second: 1, 14 * time.Second: 1, 15 * time.Second: 0} {
		item, start, end := currentItem(items, at.Add(offset))
		if item != &items[want] || end.Sub(start) != itemDuration(items[want]) {
			t.Fatalf("at +%s got %v, want item %d", offset, item, want)
		}
	}
}

// TestHistoryPairsTravelTogether keeps each session's events in one batch.
func TestHistoryPairsTravelTogether(t *testing.T) {
	events := []map[string]any{{"activitySessionId": "a"}, {"activitySessionId": "b"}, {"activitySessionId": "b"}, {"activitySessionId": "a"}}
	pairs := pairSessions(events, 100)
	if len(pairs) != 2 || len(pairs[0]) != 2 || pairs[0][1]["sequence"] != int64(102) {
		t.Fatalf("pairs = %v", pairs)
	}
}
