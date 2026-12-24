-- +goose Up
-- +goose StatementBegin

-- Installed extension packages (manifest version 6) publish feeds into the
-- same tables as Plugin Manifest API 3 plugins. The two owner forms cannot
-- collide: a bundled plugin ID never contains a dot, and a package ID always
-- does. The package pattern is the one installed_packages.package_id checks.
ALTER TABLE plugin_feed_datasets DROP CONSTRAINT plugin_feed_datasets_plugin_id_check;
ALTER TABLE plugin_feed_datasets ADD CONSTRAINT plugin_feed_datasets_owner_id_check CHECK (
    plugin_id ~ '^[a-z][a-z0-9_]{0,79}$'
    OR (char_length(plugin_id) <= 128 AND plugin_id ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$')
);

-- The last publication the host refused since the last one it accepted. A
-- stable code, never a value of the publication.
ALTER TABLE plugin_feed_datasets
    ADD COLUMN failed_at TIMESTAMPTZ,
    ADD COLUMN failure_code TEXT CHECK (failure_code ~ '^[a-z_]{1,64}$'),
    ADD CONSTRAINT plugin_feed_datasets_failure_check CHECK ((failed_at IS NULL) = (failure_code IS NULL));

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

ALTER TABLE plugin_feed_datasets
    DROP CONSTRAINT plugin_feed_datasets_failure_check,
    DROP COLUMN failure_code,
    DROP COLUMN failed_at;

-- A release before this migration has no package feeds. Remove them so the
-- original check holds again. Their Data Sources have no owner there.
UPDATE data_sources SET deleted_at=now(), updated_at=now()
WHERE deleted_at IS NULL AND id IN (SELECT id FROM plugin_feed_datasets WHERE plugin_id LIKE '%.%');
DELETE FROM plugin_feed_datasets WHERE plugin_id LIKE '%.%';

ALTER TABLE plugin_feed_datasets DROP CONSTRAINT plugin_feed_datasets_owner_id_check;
ALTER TABLE plugin_feed_datasets ADD CONSTRAINT plugin_feed_datasets_plugin_id_check CHECK (plugin_id ~ '^[a-z][a-z0-9_]{0,79}$');

-- +goose StatementEnd
