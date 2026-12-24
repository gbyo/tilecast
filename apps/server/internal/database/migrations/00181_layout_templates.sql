-- +goose Up
-- A template is a Layout that people copy. It is never published, so no
-- screen, playlist or schedule can use it.
ALTER TABLE layouts ADD COLUMN is_template BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE layouts ADD CONSTRAINT layouts_template_unpublished CHECK (NOT is_template OR published_revision_id IS NULL);

-- +goose Down
ALTER TABLE layouts DROP CONSTRAINT layouts_template_unpublished;
ALTER TABLE layouts DROP COLUMN is_template;
