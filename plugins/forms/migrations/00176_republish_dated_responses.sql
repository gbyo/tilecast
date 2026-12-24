-- +goose Up
-- Make every form that has a response with a start or end date due, so the worker publishes it
-- again. An older release published such a response whatever its dates were.
UPDATE data_source_refresh_states SET next_refresh_at = now()
WHERE data_source_id IN (
    SELECT data_source_id FROM form_records
    WHERE deleted_at IS NULL AND (display_at IS NOT NULL OR expires_at IS NOT NULL)
);

-- +goose Down
-- The worker schedules the next refresh itself.
SELECT 1;
