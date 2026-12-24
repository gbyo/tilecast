-- +goose Up
-- Make every form that has a photo due, so the worker publishes its responses again. That gives
-- Players access to the approved photos of an older release.
UPDATE data_source_refresh_states SET next_refresh_at = now()
WHERE data_source_id IN (
    SELECT r.data_source_id
    FROM form_record_attachments a
    JOIN form_records r ON r.id = a.record_id AND r.deleted_at IS NULL
);

-- +goose Down
-- The worker schedules the next refresh itself.
SELECT 1;
