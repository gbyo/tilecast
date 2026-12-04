-- Public links of Plugin Manifest API 3 plugins (docs/adr/plugin-model-v3.md,
-- section 8a). A code is 10 Base62 characters and is not a secret: it is on
-- a screen. The host answers GET /api/v1/links/{code} with 303 to the stored
-- target and keeps only hourly scan counts, never a client address.

-- +goose Up
CREATE TABLE plugin_links (
    code text PRIMARY KEY CHECK (code ~ '^[0-9A-Za-z]{10}$'),
    plugin_id text NOT NULL CHECK (length(plugin_id) BETWEEN 1 AND 100),
    link_kind text NOT NULL CHECK (link_kind ~ '^[a-z][a-z0-9_]{0,31}$'),
    target text NOT NULL CHECK (length(target) BETWEEN 1 AND 2048),
    instance_id uuid REFERENCES plugin_instances(id) ON DELETE SET NULL,
    screen_id uuid REFERENCES screens(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz
);

-- Retire links before the foreign key clears their instance association.
-- +goose StatementBegin
CREATE FUNCTION retire_instance_plugin_links() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE plugin_links SET deleted_at = now()
        WHERE instance_id = OLD.id AND deleted_at IS NULL;
    RETURN OLD;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER retire_instance_plugin_links_before_delete
    BEFORE DELETE ON plugin_instances FOR EACH ROW
    EXECUTE FUNCTION retire_instance_plugin_links();

-- One current code for each kind, target, instance, and screen.
CREATE UNIQUE INDEX plugin_links_current ON plugin_links (
    plugin_id, link_kind, target,
    COALESCE(instance_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(screen_id, '00000000-0000-0000-0000-000000000000'::uuid)
) WHERE deleted_at IS NULL;

CREATE INDEX plugin_links_plugin ON plugin_links (plugin_id, link_kind, created_at DESC);

CREATE TABLE plugin_link_scans (
    code text NOT NULL REFERENCES plugin_links(code) ON DELETE CASCADE,
    hour timestamptz NOT NULL CHECK (date_trunc('hour', hour AT TIME ZONE 'UTC') = (hour AT TIME ZONE 'UTC')),
    scans bigint NOT NULL CHECK (scans > 0),
    PRIMARY KEY (code, hour)
);

CREATE INDEX plugin_link_scans_hour ON plugin_link_scans (hour);

-- Origins an Owner or Administrator approved for a link kind that declares
-- operator origins.
CREATE TABLE plugin_link_origins (
    plugin_id text NOT NULL,
    link_kind text NOT NULL,
    origin text NOT NULL CHECK (origin ~ '^https://' AND length(origin) <= 300),
    approved_by uuid REFERENCES users(id) ON DELETE SET NULL,
    approved_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (plugin_id, link_kind, origin)
);

-- +goose Down
DROP TRIGGER retire_instance_plugin_links_before_delete ON plugin_instances;
DROP FUNCTION retire_instance_plugin_links();
DROP TABLE plugin_link_origins;
DROP TABLE plugin_link_scans;
DROP TABLE plugin_links;
