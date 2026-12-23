-- +goose Up
-- +goose StatementBegin

-- The pictures a feed Data Source downloaded, one row for each address. The
-- file is a private asset. orphaned_at is set when no current record names the
-- picture; the Server discards it a day later. A row without an asset is a
-- failed download that waits before the next attempt.
CREATE TABLE data_source_images (
    data_source_id UUID NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
    url_sha256 BYTEA NOT NULL CHECK (octet_length(url_sha256) = 32),
    asset_id UUID REFERENCES assets(id) ON DELETE CASCADE,
    byte_size BIGINT NOT NULL DEFAULT 0 CHECK (byte_size >= 0),
    failure_code TEXT CHECK (failure_code IS NULL OR failure_code ~ '^[a-z_]{1,64}$'),
    attempted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    orphaned_at TIMESTAMPTZ,
    PRIMARY KEY (data_source_id, url_sha256),
    CHECK ((asset_id IS NULL) = (failure_code IS NOT NULL))
);
CREATE INDEX data_source_images_asset_idx ON data_source_images (asset_id);
CREATE INDEX data_source_images_orphaned_idx ON data_source_images (orphaned_at) WHERE orphaned_at IS NOT NULL;

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin

DROP TABLE data_source_images;

-- +goose StatementEnd
