-- +goose Up
-- +goose StatementBegin

-- A package update can hand the data of its legacy managed presentation to
-- one of its feeds (docs/packages.md#legacy-managed-presentations). The row
-- stays: removal still finds the Data Source, Widget, and Playlist through
-- it. Once adopted, managed-presentations.manage@1 refuses every write to the
-- row and cannot create a new one, and a rollback to a version that uses
-- that service is refused.
ALTER TABLE external_package_managed_presentations
    ADD COLUMN adopted_at timestamptz,
    ADD COLUMN adopted_feed_id text CHECK (adopted_feed_id ~ '^[a-z][a-z0-9_]{0,39}$'),
    ADD COLUMN adopted_by uuid,
    ADD CONSTRAINT external_package_managed_presentations_adoption_check
        CHECK ((adopted_at IS NULL) = (adopted_feed_id IS NULL));

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

-- A release before this migration cannot read an adopted presentation: its
-- Data Source now belongs to a package feed. Keep the row as the removal
-- record and drop only the adoption columns.
ALTER TABLE external_package_managed_presentations
    DROP CONSTRAINT external_package_managed_presentations_adoption_check,
    DROP COLUMN adopted_by,
    DROP COLUMN adopted_feed_id,
    DROP COLUMN adopted_at;

-- +goose StatementEnd
