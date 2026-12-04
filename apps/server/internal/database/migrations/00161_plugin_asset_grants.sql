-- +goose Up
-- +goose StatementBegin

-- Takedown revokes a private plugin asset at once: it leaves every
-- manifest, its Player grants end, and its digest goes on the purge list of
-- each screen that received it (ADR Plugin Model V3, sections 12 and 13a).
-- A revoked asset stays revoked: the same bytes cannot return to a screen
-- through this plugin.
ALTER TABLE plugin_feed_blobs
    ADD COLUMN revoked_at TIMESTAMPTZ,
    ADD COLUMN revoked_reason TEXT CHECK (revoked_reason IS NULL OR revoked_reason ~ '^[a-z_]{1,64}$'),
    ADD CONSTRAINT plugin_feed_blobs_revocation CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL));

-- The private plugin assets each screen's manifest named. A Player may
-- download a private asset only while its screen holds a current grant. A
-- grant that the manifest no longer names is withdrawn; its digest stays on
-- the screen's purge list for seven days. No foreign key to the asset: the
-- purge entry must outlive the asset's discard.
CREATE TABLE plugin_asset_screen_grants (
    screen_id UUID NOT NULL REFERENCES screens(id) ON DELETE CASCADE,
    asset_id UUID NOT NULL,
    plugin_id TEXT NOT NULL CHECK (plugin_id ~ '^[a-z][a-z0-9_]{0,79}$'),
    sha256 BYTEA NOT NULL CHECK (octet_length(sha256) = 32),
    granted_at TIMESTAMPTZ NOT NULL,
    withdrawn_at TIMESTAMPTZ,
    PRIMARY KEY (screen_id, asset_id)
);
CREATE INDEX plugin_asset_screen_grants_current_idx ON plugin_asset_screen_grants (asset_id) WHERE withdrawn_at IS NULL;
CREATE INDEX plugin_asset_screen_grants_withdrawn_idx ON plugin_asset_screen_grants (screen_id, withdrawn_at DESC)
    WHERE withdrawn_at IS NOT NULL;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

DROP TABLE plugin_asset_screen_grants;
ALTER TABLE plugin_feed_blobs DROP CONSTRAINT plugin_feed_blobs_revocation,
    DROP COLUMN revoked_reason, DROP COLUMN revoked_at;

-- +goose StatementEnd
