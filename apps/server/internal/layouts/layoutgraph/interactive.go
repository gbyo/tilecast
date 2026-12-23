package layoutgraph

import "strings"

// InteractiveLayout is a SQL condition on a Layout row: a visitor can open a
// page from its published revision.
func InteractiveLayout(alias string) string {
	return strings.ReplaceAll(`EXISTS(SELECT 1 FROM layout_links tap WHERE tap.revision_id=@.published_revision_id AND tap.visible)`, "@", alias)
}

// InteractivePlaylist is a SQL condition on a Playlist row: a visitor can open
// a page while the published Playlist fills the screen.
func InteractivePlaylist(alias string) string {
	return strings.ReplaceAll(`(@.start_layout_id IS NOT NULL OR (@.source_type='static' AND EXISTS(
		SELECT 1 FROM playlist_items tap_item JOIN layouts tap_layout ON tap_layout.id=tap_item.layout_id AND tap_layout.deleted_at IS NULL
		WHERE tap_item.playlist_id=@.id AND `, "@", alias) + InteractiveLayout("tap_layout") + `)))`
}
