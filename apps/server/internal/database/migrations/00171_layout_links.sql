-- +goose Up
-- Pages that a visitor can open from a Layout. A link is not a content
-- dependency: links can form a cycle, and they do not block the deletion of
-- their target. A row without revision_id belongs to the draft. visible is
-- false when only hidden placements use the link.
CREATE TABLE layout_links (
    layout_id UUID NOT NULL REFERENCES layouts(id) ON DELETE CASCADE,
    revision_id UUID REFERENCES layout_revisions(id) ON DELETE CASCADE,
    target_type TEXT NOT NULL CHECK (target_type IN ('layout','playlist')),
    target_id UUID NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    visible BOOLEAN NOT NULL
);
CREATE UNIQUE INDEX layout_links_draft_idx ON layout_links(layout_id, target_type, target_id) WHERE revision_id IS NULL;
CREATE UNIQUE INDEX layout_links_revision_idx ON layout_links(revision_id, target_type, target_id) WHERE revision_id IS NOT NULL;
CREATE INDEX layout_links_target_idx ON layout_links(target_type, target_id);

-- +goose Down
DROP TABLE layout_links;
