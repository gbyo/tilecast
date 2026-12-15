-- Plugin capabilities. A Plugin Manifest API 3 plugin declares capabilities
-- that custom roles can hold, keyed plugin.<plugin id>.<name>. The Server
-- keeps every definition it has seen, so a role that holds the key of a
-- removed plugin stays explainable: the row grants nothing while the
-- definition is inactive and regains its effect when the plugin returns.
-- See docs/adr/plugin-access-and-sessions.md.

-- +goose Up
ALTER TABLE role_capabilities DROP CONSTRAINT role_capabilities_capability_check;
ALTER TABLE role_capabilities ADD CONSTRAINT role_capabilities_capability_check
    CHECK (capability ~ '^[a-z][a-z0-9_.]{1,63}$' OR capability ~ '^plugin\.[a-z0-9][a-z0-9._-]{0,126}$');

CREATE TABLE plugin_capability_definitions (
    key text PRIMARY KEY CHECK (key ~ '^plugin\.[a-z0-9][a-z0-9._-]{0,126}$'),
    plugin text NOT NULL CHECK (length(plugin) BETWEEN 1 AND 100),
    title text NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
    description text NOT NULL CHECK (length(description) <= 280),
    requires text[] NOT NULL DEFAULT '{}',
    active boolean NOT NULL DEFAULT FALSE,
    first_seen_at timestamptz NOT NULL DEFAULT now(),
    removed_at timestamptz
);

CREATE INDEX plugin_capability_definitions_plugin ON plugin_capability_definitions(plugin);

-- +goose Down
DROP TABLE plugin_capability_definitions;
DELETE FROM role_capabilities WHERE capability LIKE 'plugin.%';
ALTER TABLE role_capabilities DROP CONSTRAINT role_capabilities_capability_check;
ALTER TABLE role_capabilities ADD CONSTRAINT role_capabilities_capability_check
    CHECK (capability ~ '^[a-z][a-z0-9_.]{1,63}$');
