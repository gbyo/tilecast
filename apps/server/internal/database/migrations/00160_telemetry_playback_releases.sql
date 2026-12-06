-- +goose Up
-- Release-specific portions of the existing playback rollup. Keep the
-- per-screen/time rollup intact for Studio; legacy observations are the
-- difference between its totals and the attributed portions.
CREATE TABLE screen_telemetry_playback_releases (
    screen_id UUID NOT NULL,
    bucket_start TIMESTAMPTZ NOT NULL,
    player_family TEXT NOT NULL,
    player_version TEXT NOT NULL,
    samples INTEGER NOT NULL DEFAULT 0 CHECK (samples >= 0),
    healthy_playback_seconds INTEGER NOT NULL DEFAULT 0 CHECK (healthy_playback_seconds >= 0),
    stalled_playback_seconds INTEGER NOT NULL DEFAULT 0 CHECK (stalled_playback_seconds >= 0),
    black_output_seconds INTEGER NOT NULL DEFAULT 0 CHECK (black_output_seconds >= 0),
    dropped_frames BIGINT NOT NULL DEFAULT 0 CHECK (dropped_frames >= 0),
    jank_frame_count BIGINT NOT NULL DEFAULT 0 CHECK (jank_frame_count >= 0),
    renderer_crash_count BIGINT NOT NULL DEFAULT 0 CHECK (renderer_crash_count >= 0),
    decoder_init_failure_count BIGINT NOT NULL DEFAULT 0 CHECK (decoder_init_failure_count >= 0),
    surface_lost_count BIGINT NOT NULL DEFAULT 0 CHECK (surface_lost_count >= 0),
    PRIMARY KEY (screen_id, bucket_start, player_family, player_version),
    FOREIGN KEY (screen_id, bucket_start)
        REFERENCES screen_telemetry_rollups(screen_id, bucket_start) ON DELETE CASCADE
);
CREATE INDEX screen_telemetry_playback_releases_time_idx ON screen_telemetry_playback_releases(bucket_start);

-- +goose Down
DROP TABLE screen_telemetry_playback_releases;
