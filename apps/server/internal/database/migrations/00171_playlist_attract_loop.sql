-- +goose Up
-- The Layout that a visitor's first touch opens while the playlist plays. Like
-- a row in layout_links, it is not a content dependency: the Layout can be
-- deleted later, so the drafts and revisions keep the ID without a reference.
ALTER TABLE playlists ADD COLUMN start_layout_id UUID;
ALTER TABLE playlist_drafts ADD COLUMN start_layout_id UUID;
ALTER TABLE playlist_revisions ADD COLUMN start_layout_id UUID;
CREATE INDEX playlists_start_layout_idx ON playlists(start_layout_id) WHERE start_layout_id IS NOT NULL;

-- +goose Down
DROP INDEX playlists_start_layout_idx;
ALTER TABLE playlist_revisions DROP COLUMN start_layout_id;
ALTER TABLE playlist_drafts DROP COLUMN start_layout_id;
ALTER TABLE playlists DROP COLUMN start_layout_id;
