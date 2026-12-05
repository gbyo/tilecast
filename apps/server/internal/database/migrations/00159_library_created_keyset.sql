-- +goose Up
CREATE INDEX playlists_library_created_idx ON playlists (created_at, id) WHERE deleted_at IS NULL AND system_managed=FALSE;
CREATE INDEX layouts_library_created_idx ON layouts (created_at, id) WHERE deleted_at IS NULL;
CREATE INDEX data_sources_library_created_idx ON data_sources (created_at, id) WHERE deleted_at IS NULL AND system_managed=FALSE;

-- +goose Down
DROP INDEX data_sources_library_created_idx;
DROP INDEX layouts_library_created_idx;
DROP INDEX playlists_library_created_idx;
