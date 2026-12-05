-- +goose Up
-- +goose StatementBegin

-- Installed extension packages (manifest version 5) keep host-owned
-- organization settings, secrets, and connection records in the same tables
-- as Plugin Manifest API 3 plugins. A bundled plugin ID is snake_case and
-- never contains a dot; a package ID always has two or more dot-separated
-- segments. The two forms cannot collide, so one column holds both. The
-- package pattern is the one installed_packages.package_id checks.

ALTER TABLE plugin_settings DROP CONSTRAINT plugin_settings_plugin_id_check;
ALTER TABLE plugin_settings ADD CONSTRAINT plugin_settings_owner_id_check CHECK (
    plugin_id ~ '^[a-z][a-z0-9_]{0,79}$'
    OR (char_length(plugin_id) <= 128 AND plugin_id ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$')
);

ALTER TABLE plugin_secrets DROP CONSTRAINT plugin_secrets_plugin_id_check;
ALTER TABLE plugin_secrets ADD CONSTRAINT plugin_secrets_owner_id_check CHECK (
    plugin_id ~ '^[a-z][a-z0-9_]{0,79}$'
    OR (char_length(plugin_id) <= 128 AND plugin_id ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$')
);

ALTER TABLE plugin_connections DROP CONSTRAINT plugin_connections_plugin_id_check;
ALTER TABLE plugin_connections ADD CONSTRAINT plugin_connections_owner_id_check CHECK (
    plugin_id ~ '^[a-z][a-z0-9_]{0,79}$'
    OR (char_length(plugin_id) <= 128 AND plugin_id ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$')
);

ALTER TABLE plugin_connection_references DROP CONSTRAINT plugin_connection_references_plugin_id_check;
ALTER TABLE plugin_connection_references ADD CONSTRAINT plugin_connection_references_owner_id_check CHECK (
    plugin_id ~ '^[a-z][a-z0-9_]{0,79}$'
    OR (char_length(plugin_id) <= 128 AND plugin_id ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$')
);

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

-- A release before this migration has no package settings. Remove them so
-- the original checks hold again. References go first: they restrict the
-- deletion of a connection record.
DELETE FROM plugin_connection_references WHERE plugin_id LIKE '%.%';
DELETE FROM plugin_connections WHERE plugin_id LIKE '%.%';
DELETE FROM plugin_secrets WHERE plugin_id LIKE '%.%';
DELETE FROM plugin_settings WHERE plugin_id LIKE '%.%';

ALTER TABLE plugin_connection_references DROP CONSTRAINT plugin_connection_references_owner_id_check;
ALTER TABLE plugin_connection_references ADD CONSTRAINT plugin_connection_references_plugin_id_check CHECK (plugin_id ~ '^[a-z][a-z0-9_]{0,79}$');

ALTER TABLE plugin_connections DROP CONSTRAINT plugin_connections_owner_id_check;
ALTER TABLE plugin_connections ADD CONSTRAINT plugin_connections_plugin_id_check CHECK (plugin_id ~ '^[a-z][a-z0-9_]{0,79}$');

ALTER TABLE plugin_secrets DROP CONSTRAINT plugin_secrets_owner_id_check;
ALTER TABLE plugin_secrets ADD CONSTRAINT plugin_secrets_plugin_id_check CHECK (plugin_id ~ '^[a-z][a-z0-9_]{0,79}$');

ALTER TABLE plugin_settings DROP CONSTRAINT plugin_settings_owner_id_check;
ALTER TABLE plugin_settings ADD CONSTRAINT plugin_settings_plugin_id_check CHECK (plugin_id ~ '^[a-z][a-z0-9_]{0,79}$');

-- +goose StatementEnd
