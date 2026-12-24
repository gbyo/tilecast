-- +goose Up
-- The private plugin images that the current records of a Data Source name. A row lets a Player show
-- and download the image. It is written with the projection, so it ends when no record names the
-- image. A feed keeps its images in plugin_feed_assets.
CREATE TABLE data_source_private_assets (
    data_source_id UUID NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
    asset_id UUID NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    PRIMARY KEY (data_source_id, asset_id)
);
CREATE INDEX data_source_private_assets_asset_idx ON data_source_private_assets (asset_id);

-- +goose Down
DROP TABLE data_source_private_assets;
