package mosaic

import (
	"context"
	"sort"
	"strings"
)

// playbackReleases reads the attributed portions and the unattributed
// remainder in one query. Each screen/version may contribute multiple buckets;
// only the caller deduplicates screen counts across those buckets.
func (c *collector) playbackReleases(ctx context.Context, window Window, playbackRow func(screenID, family, version string) *row) error {
	rows, err := c.db.Query(ctx, `
		WITH attributed AS MATERIALIZED (
			SELECT * FROM screen_telemetry_playback_releases
			WHERE bucket_start >= $1 AND bucket_start < $2
		), totals AS (
			SELECT screen_id, bucket_start, sum(samples) AS samples,
				sum(healthy_playback_seconds) AS healthy, sum(stalled_playback_seconds) AS stalled,
				sum(black_output_seconds) AS black, sum(dropped_frames) AS dropped,
				sum(jank_frame_count) AS jank, sum(renderer_crash_count) AS crashes,
				sum(decoder_init_failure_count) AS decoders, sum(surface_lost_count) AS surfaces
			FROM attributed GROUP BY screen_id, bucket_start
		)
		SELECT a.screen_id::text, a.player_family, '', a.player_version,
			a.healthy_playback_seconds::bigint, a.stalled_playback_seconds::bigint,
			a.black_output_seconds::bigint, a.dropped_frames, a.jank_frame_count,
			a.renderer_crash_count, a.decoder_init_failure_count, a.surface_lost_count
		FROM attributed a
		UNION ALL
		SELECT r.screen_id::text, COALESCE(ps.player_family,''), s.platform, 'other',
			r.healthy_playback_seconds - COALESCE(t.healthy,0),
			r.stalled_playback_seconds - COALESCE(t.stalled,0),
			r.black_output_seconds - COALESCE(t.black,0),
			(r.dropped_frames - COALESCE(t.dropped,0))::bigint,
			(r.jank_frame_count - COALESCE(t.jank,0))::bigint,
			(r.renderer_crash_count - COALESCE(t.crashes,0))::bigint,
			(r.decoder_init_failure_count - COALESCE(t.decoders,0))::bigint,
			(r.surface_lost_count - COALESCE(t.surfaces,0))::bigint
		FROM screen_telemetry_rollups r
		JOIN screens s ON s.id = r.screen_id
		LEFT JOIN screen_player_status ps ON ps.screen_id = r.screen_id
		LEFT JOIN totals t ON t.screen_id=r.screen_id AND t.bucket_start=r.bucket_start
		WHERE r.bucket_start >= $1 AND r.bucket_start < $2
			AND (t.samples IS NULL OR r.samples > t.samples)
	`, window.Start, window.End)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var screenID, family, platform, version string
		var healthy, stalled, black, dropped, jank, crashes, decoders, surfaces int64
		if err := rows.Scan(&screenID, &family, &platform, &version, &healthy, &stalled, &black,
			&dropped, &jank, &crashes, &decoders, &surfaces); err != nil {
			return err
		}
		item := playbackRow(screenID, playerFamily(family, platform), c.normalizeVersion(version))
		mergeValues(item.values, map[string]any{
			"observed": healthy + stalled + black, "healthy": healthy, "stalled": stalled, "black": black,
			"droppedFrames": dropped, "jankFrames": jank, "rendererCrashes": crashes,
			"decoderInitFailures": decoders, "surfaceLost": surfaces,
		})
	}
	return rows.Err()
}

// Bound version cardinality without dropping a family's observations. A
// screen can run multiple releases within a window, so overflow must union
// screen sets, not sum their counts. No screen identifiers enter the report.
func boundPlaybackRows(rows []row, screens map[string]map[string]bool, maxRows int) []row {
	families := map[string]bool{}
	for i := range rows {
		rows[i].values["screens"] = int64(len(screens[strings.Join(rows[i].dimensions, "\x00")]))
		families[rows[i].dimensions[0]] = true
	}
	sortRows(rows)
	if len(rows) <= maxRows {
		return rows
	}
	// Reserve room for one overflow row per family; use the remaining
	// slots for the releases with the greatest observed playback.
	sort.SliceStable(rows, func(i, j int) bool {
		left, _ := rows[i].values["observed"].(int64)
		right, _ := rows[j].values["observed"].(int64)
		return left > right
	})
	kept := []row{}
	overflow := map[string]*row{}
	overflowScreens := map[string]map[string]bool{}
	for _, item := range rows {
		family, version := item.dimensions[0], item.dimensions[1]
		if version != OtherValue && len(kept) < maxRows-len(families) {
			kept = append(kept, item)
			continue
		}
		if overflow[family] == nil {
			overflow[family] = &row{dimensions: []string{family, OtherValue}, values: map[string]any{}}
			overflowScreens[family] = map[string]bool{}
		}
		mergeValues(overflow[family].values, item.values)
		for screen := range screens[strings.Join(item.dimensions, "\x00")] {
			overflowScreens[family][screen] = true
		}
	}
	for family, item := range overflow {
		item.values["screens"] = int64(len(overflowScreens[family]))
		kept = append(kept, *item)
	}
	sortRows(kept)
	return kept
}
