-- +goose Up
-- An empty presentation report is an explicit report of no support, and a
-- Player that never reported is unknown. The schema list alone cannot tell
-- them apart, so the time of the last full report marks a reported Player.
-- A stored schema list still counts as a report, so existing rows need no
-- backfill.
ALTER TABLE screen_player_status
    ADD COLUMN presentation_reported_at timestamptz;

-- +goose Down
ALTER TABLE screen_player_status
    DROP COLUMN presentation_reported_at;
