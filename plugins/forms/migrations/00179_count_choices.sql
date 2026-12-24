-- +goose Up
-- Make every form that has a choice question due, so the worker counts the answers it already has.
UPDATE data_source_refresh_states SET next_refresh_at = now()
WHERE data_source_id IN (
    SELECT data_source_id FROM form_revisions
    WHERE schema @> '{"fields":[{"control":"select"}]}'
        OR schema @> '{"fields":[{"control":"multi_select"}]}'
        OR schema @> '{"fields":[{"control":"boolean"}]}'
);

-- +goose Down
-- The worker schedules the next refresh itself.
SELECT 1;
