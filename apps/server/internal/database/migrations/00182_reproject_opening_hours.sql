-- +goose Up
-- An Opening Hours row now drops a date left over from an earlier choice of
-- Day. Re-project every Opening Hours Data Source once, so its cached rows
-- follow the new rule.
UPDATE data_source_refresh_states state SET next_refresh_at=now(),updated_at=now()
FROM data_sources d
WHERE d.id=state.data_source_id AND d.provider='opening-hours' AND d.deleted_at IS NULL;

-- +goose Down
SELECT 1;
