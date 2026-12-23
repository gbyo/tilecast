-- +goose Up
-- What a visitor did on an interactive screen: how long, how many pages, and
-- how often each tap action. A linked page is not a play, so these rows are not
-- in playback_sessions, whose totals are proof of play. No row names a person,
-- a position, or the time of a tap.
CREATE TABLE visitor_sessions (
    id UUID PRIMARY KEY,
    screen_id UUID NOT NULL REFERENCES screens(id) ON DELETE CASCADE,
    group_id UUID REFERENCES screen_groups(id) ON DELETE SET NULL,
    activity_session_id TEXT NOT NULL,
    started_at TIMESTAMPTZ NOT NULL,
    ended_at TIMESTAMPTZ NOT NULL,
    duration_ms BIGINT NOT NULL CHECK (duration_ms >= 0),
    end_reason TEXT NOT NULL,
    pages INTEGER NOT NULL CHECK (pages >= 0),
    presentation_type TEXT,
    presentation_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (screen_id, activity_session_id)
);
CREATE INDEX visitor_sessions_started_idx ON visitor_sessions(started_at DESC, screen_id);
CREATE INDEX visitor_sessions_ended_idx ON visitor_sessions(ended_at);

-- Like layout_links, an action keeps the IDs after the Layout is deleted.
CREATE TABLE visitor_session_actions (
    visitor_session_id UUID NOT NULL REFERENCES visitor_sessions(id) ON DELETE CASCADE,
    layout_id UUID NOT NULL,
    placement_id UUID NOT NULL,
    uses INTEGER NOT NULL CHECK (uses > 0),
    PRIMARY KEY (visitor_session_id, layout_id, placement_id)
);

-- The closed vocabularies of the Activity contract. empty_content was in the
-- contract before, but not here, so the batch that reported it failed.
ALTER TABLE player_activity_events DROP CONSTRAINT player_activity_events_session_type_check;
ALTER TABLE player_activity_events ADD CONSTRAINT player_activity_events_session_type_check
    CHECK (session_type IS NULL OR session_type IN (
        'presentation','content','layout_placement','playlist_item','interaction')) NOT VALID;
ALTER TABLE player_activity_events DROP CONSTRAINT player_activity_events_terminal_reason_check;
ALTER TABLE player_activity_events ADD CONSTRAINT player_activity_events_terminal_reason_check
    CHECK (terminal_reason IS NULL OR terminal_reason IN (
        'expected_item_boundary','completed_duration','schedule_transition','manifest_replacement',
        'direct_assignment_change','takeover','player_restart','process_exit','heartbeat_gap',
        'renderer_failure','decoder_failure','manual_skip','empty_content','recovery_action','bounded_timeout',
        'visitor_navigation','idle_timeout','session_limit','unknown')) NOT VALID;
ALTER TABLE playback_sessions DROP CONSTRAINT playback_sessions_terminal_reason_check;
ALTER TABLE playback_sessions ADD CONSTRAINT playback_sessions_terminal_reason_check
    CHECK (terminal_reason IS NULL OR terminal_reason IN (
        'expected_item_boundary','completed_duration','schedule_transition','manifest_replacement',
        'direct_assignment_change','takeover','player_restart','process_exit','heartbeat_gap',
        'renderer_failure','decoder_failure','manual_skip','empty_content','recovery_action','bounded_timeout',
        'visitor_navigation','idle_timeout','session_limit','unknown')) NOT VALID;
ALTER TABLE player_activity_events VALIDATE CONSTRAINT player_activity_events_session_type_check;
ALTER TABLE player_activity_events VALIDATE CONSTRAINT player_activity_events_terminal_reason_check;
ALTER TABLE playback_sessions VALIDATE CONSTRAINT playback_sessions_terminal_reason_check;

-- +goose Down
DELETE FROM player_activity_events WHERE session_type='interaction';
UPDATE player_activity_events SET terminal_reason='unknown'
    WHERE terminal_reason IN ('empty_content','visitor_navigation','idle_timeout','session_limit');
UPDATE playback_sessions SET terminal_reason='unknown'
    WHERE terminal_reason IN ('empty_content','visitor_navigation','idle_timeout','session_limit');
ALTER TABLE player_activity_events DROP CONSTRAINT player_activity_events_session_type_check;
ALTER TABLE player_activity_events ADD CONSTRAINT player_activity_events_session_type_check
    CHECK (session_type IS NULL OR session_type IN ('presentation','content','layout_placement','playlist_item'));
ALTER TABLE player_activity_events DROP CONSTRAINT player_activity_events_terminal_reason_check;
ALTER TABLE player_activity_events ADD CONSTRAINT player_activity_events_terminal_reason_check
    CHECK (terminal_reason IS NULL OR terminal_reason IN (
        'expected_item_boundary','completed_duration','schedule_transition','manifest_replacement',
        'direct_assignment_change','takeover','player_restart','process_exit','heartbeat_gap',
        'renderer_failure','decoder_failure','manual_skip','recovery_action','bounded_timeout','unknown'));
ALTER TABLE playback_sessions DROP CONSTRAINT playback_sessions_terminal_reason_check;
ALTER TABLE playback_sessions ADD CONSTRAINT playback_sessions_terminal_reason_check
    CHECK (terminal_reason IS NULL OR terminal_reason IN (
        'expected_item_boundary','completed_duration','schedule_transition','manifest_replacement',
        'direct_assignment_change','takeover','player_restart','process_exit','heartbeat_gap',
        'renderer_failure','decoder_failure','manual_skip','recovery_action','bounded_timeout','unknown'));
DROP TABLE visitor_session_actions;
DROP TABLE visitor_sessions;
