-- +goose Up
-- Retention sweeps select the oldest expired rows by these columns. Without an
-- index each sweep reads the whole table.
CREATE INDEX player_activity_events_diagnostics_idx ON player_activity_events(received_at)
    WHERE metadata<>'{}'::jsonb OR failure_message IS NOT NULL;
CREATE INDEX playback_sessions_ended_idx ON playback_sessions(ended_at) WHERE ended_at IS NOT NULL;
CREATE INDEX screen_state_intervals_ended_idx ON screen_state_intervals(ended_at) WHERE ended_at IS NOT NULL;

-- +goose Down
DROP INDEX screen_state_intervals_ended_idx;
DROP INDEX playback_sessions_ended_idx;
DROP INDEX player_activity_events_diagnostics_idx;
