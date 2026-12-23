-- +goose Up
-- +goose StatementBegin
-- A Display Group action from a native client, kept by group and request key.
-- The row holds the plan the caller confirmed and, once every member was
-- processed, each member's outcome. A retry with the same key resumes that
-- plan and returns those outcomes. It never queues commands for a different
-- set of members. Rows older than a day are removed when a new action starts.
CREATE TABLE operations_group_actions (
    group_id uuid NOT NULL REFERENCES screen_groups(id) ON DELETE CASCADE,
    idempotency_key uuid NOT NULL,
    command_type text NOT NULL,
    payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    fingerprint text NOT NULL,
    requested_by uuid REFERENCES users(id) ON DELETE SET NULL,
    targets jsonb NOT NULL,
    results jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    PRIMARY KEY (group_id, idempotency_key)
);
CREATE INDEX operations_group_actions_created_idx ON operations_group_actions(created_at);
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS operations_group_actions;
-- +goose StatementEnd
