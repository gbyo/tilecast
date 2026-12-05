-- Host-owned moderation of Plugin Manifest API 3 plugins
-- (docs/adr/plugin-model-v3.md, section 13a). A plugin submits untrusted
-- input to a declared queue; a person with the queue's reviewer capability
-- decides. The host deletes the field values, note, and media of a decided or
-- expired item after 7 days and keeps the decision without them.

-- +goose Up
CREATE TABLE plugin_moderation_items (
    id uuid PRIMARY KEY,
    plugin_id text NOT NULL CHECK (length(plugin_id) BETWEEN 1 AND 100),
    queue_id text NOT NULL CHECK (queue_id ~ '^[a-z][a-z0-9_]{0,31}$'),
    item_id text NOT NULL CHECK (char_length(item_id) BETWEEN 1 AND 80),
    instance_id uuid REFERENCES plugin_instances(id) ON DELETE SET NULL,
    source text CHECK (source IS NULL OR char_length(source) BETWEEN 1 AND 80),
    state text NOT NULL CHECK (state IN ('pending', 'approved', 'rejected', 'expired', 'withdrawn', 'taken_down')),
    fields jsonb,
    media_count smallint NOT NULL DEFAULT 0 CHECK (media_count BETWEEN 0 AND 4),
    submitted_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    decided_at timestamptz,
    decided_by uuid REFERENCES users(id) ON DELETE SET NULL,
    note text CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 500),
    content_purged_at timestamptz,
    -- A takedown whose hook has not yet succeeded. The plugin status shows
    -- the item until it does.
    takedown_pending boolean NOT NULL DEFAULT false,
    UNIQUE (plugin_id, queue_id, item_id),
    CHECK ((state = 'pending') = (decided_at IS NULL)),
    CHECK (content_purged_at IS NULL OR (fields IS NULL AND note IS NULL))
);
CREATE INDEX plugin_moderation_items_pending_idx ON plugin_moderation_items (plugin_id, queue_id, submitted_at)
    WHERE state = 'pending';
CREATE INDEX plugin_moderation_items_expiry_idx ON plugin_moderation_items (expires_at)
    WHERE state = 'pending';
CREATE INDEX plugin_moderation_items_decided_idx ON plugin_moderation_items (decided_at)
    WHERE decided_at IS NOT NULL;

-- The images of an item. An import stores a private plugin asset, which no
-- Player receives before the item is approved and promoted.
CREATE TABLE plugin_moderation_media (
    item_id uuid NOT NULL REFERENCES plugin_moderation_items(id) ON DELETE CASCADE,
    position smallint NOT NULL CHECK (position BETWEEN 0 AND 3),
    url text NOT NULL CHECK (char_length(url) BETWEEN 1 AND 2048),
    connection_id uuid NOT NULL,
    asset_id uuid,
    failure text CHECK (failure IS NULL OR failure ~ '^[a-z_]{1,64}$'),
    PRIMARY KEY (item_id, position)
);
CREATE INDEX plugin_moderation_media_asset_idx ON plugin_moderation_media (asset_id) WHERE asset_id IS NOT NULL;

-- Image imports, on the durable claim mechanism.
CREATE TABLE plugin_moderation_imports (
    id uuid PRIMARY KEY,
    item_id uuid NOT NULL REFERENCES plugin_moderation_items(id) ON DELETE CASCADE,
    position smallint NOT NULL CHECK (position BETWEEN 0 AND 3),
    due_at timestamptz NOT NULL,
    attempts integer NOT NULL DEFAULT 0,
    claim_token uuid,
    claimed_until timestamptz,
    last_error text CHECK (last_error IS NULL OR last_error ~ '^[a-z_]{1,64}$'),
    UNIQUE (item_id, position),
    CHECK ((claim_token IS NULL) = (claimed_until IS NULL))
);
CREATE INDEX plugin_moderation_imports_due_idx ON plugin_moderation_imports (due_at);

-- The plugin assets promoted from an item. A takedown revokes each one.
CREATE TABLE plugin_moderation_promotions (
    item_id uuid NOT NULL REFERENCES plugin_moderation_items(id) ON DELETE CASCADE,
    asset_id uuid NOT NULL,
    promoted_at timestamptz NOT NULL,
    PRIMARY KEY (item_id, asset_id)
);
CREATE INDEX plugin_moderation_promotions_asset_idx ON plugin_moderation_promotions (asset_id);

-- A moderation import is private to the review queue until its approval
-- commits. A plugin may propose references during the approval hook, but
-- the Player paths cannot deliver the bytes yet.
ALTER TABLE plugin_feed_blobs ADD COLUMN moderation_only BOOLEAN NOT NULL DEFAULT false;
CREATE VIEW plugin_playable_feed_blobs AS
    SELECT * FROM plugin_feed_blobs WHERE revoked_at IS NULL AND NOT moderation_only;

-- Digest tombstones outlive the soft-deleted asset and its blob row.
CREATE TABLE plugin_revoked_feed_digests (
    plugin_id TEXT NOT NULL CHECK (plugin_id ~ '^[a-z][a-z0-9_]{0,79}$'),
    sha256 BYTEA NOT NULL CHECK (octet_length(sha256) = 32),
    PRIMARY KEY (plugin_id, sha256)
);

-- An Owner enables a public webhook. Until then the host refuses its
-- requests. Removing the plugin deletes the status row, so a new installation
-- starts disabled.
ALTER TABLE plugin_webhook_status ADD COLUMN public_enabled_at TIMESTAMPTZ;

-- +goose Down
ALTER TABLE plugin_webhook_status DROP COLUMN public_enabled_at;
DROP TABLE plugin_revoked_feed_digests;
DROP VIEW plugin_playable_feed_blobs;
ALTER TABLE plugin_feed_blobs DROP COLUMN moderation_only;
DROP TABLE plugin_moderation_promotions;
DROP TABLE plugin_moderation_imports;
DROP TABLE plugin_moderation_media;
DROP TABLE plugin_moderation_items;
