package layouts

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/layouts/layoutgraph"
)

// The state of a page in a page map. A Player opens only published content.
const (
	PagePublished   = "published"
	PageChanged     = "changed"
	PageUnpublished = "unpublished"
	PageDeleted     = "deleted"
)

// PageMap lists the pages that visitors can reach from a Layout, in
// breadth-first order with the Layout itself first. It follows the drafts, as
// the preview does, so an author sees a link before it is published.
type PageMap struct {
	Pages []MapPage `json:"pages"`
	// Exceeded reports more pages than a start page can link to. Pages then
	// holds the first ones.
	Exceeded bool `json:"exceeded"`
}

type MapPage struct {
	Type string    `json:"type"`
	ID   uuid.UUID `json:"id"`
	// Name is empty when the page was deleted.
	Name  string `json:"name"`
	State string `json:"state"`
	// RecordDataSourceID is set for a details page.
	RecordDataSourceID *uuid.UUID `json:"recordDataSourceId,omitempty"`
	OpenedFrom         []PageLink `json:"openedFrom"`
}

// PageLink is an action that opens a page. An open_record action opens only a
// details page, and each other action opens only another page.
type PageLink struct {
	LayoutID uuid.UUID `json:"layoutId"`
	Label    string    `json:"label"`
	Action   string    `json:"action"`
}

// PageMap reads the pages that a visitor can reach from a Layout.
func (s *Service) PageMap(ctx context.Context, id uuid.UUID) (PageMap, error) {
	start := layoutgraph.Page{Kind: layoutgraph.KindLayout, ID: id}
	result := PageMap{Pages: []MapPage{{Type: start.Kind, ID: id, State: PageDeleted, OpenedFrom: []PageLink{}}}}
	index := map[layoutgraph.Page]int{start: 0}
	counts := map[string]int{}
	limits := map[string]int{layoutgraph.KindLayout: layoutgraph.MaxLinkedLayouts, layoutgraph.KindPlaylist: layoutgraph.MaxLinkedPlaylists}
	for next := 0; next < len(result.Pages); {
		// The pages after next are the level that was found last.
		level := result.Pages[next:]
		next = len(result.Pages)
		documents, err := s.readPages(ctx, level)
		if err != nil {
			return PageMap{}, err
		}
		if result.Pages[0].State == PageDeleted {
			return PageMap{}, ErrNotFound
		}
		for _, document := range documents {
			for _, placement := range document.Placements {
				if !placement.Visible {
					continue
				}
				for _, action := range placement.actions() {
					target, ok := action.target()
					if !ok {
						continue
					}
					position, known := index[target]
					if !known {
						if counts[target.Kind] == limits[target.Kind] {
							result.Exceeded = true
							continue
						}
						counts[target.Kind]++
						position = len(result.Pages)
						index[target] = position
						result.Pages = append(result.Pages, MapPage{Type: target.Kind, ID: target.ID, State: PageDeleted, OpenedFrom: []PageLink{}})
					}
					page := &result.Pages[position]
					page.OpenedFrom = append(page.OpenedFrom, PageLink{LayoutID: document.id, Label: placement.controlLabel(), Action: action.Action})
				}
			}
		}
	}
	return result, nil
}

type pageDraft struct {
	id uuid.UUID
	Document
}

// readPages fills in the name and the state of each page, and returns the
// draft of each Layout in the order of the pages. A page that it does not
// find stays deleted. A Layout inside a Playlist is display-only, so a
// Playlist opens no page.
func (s *Service) readPages(ctx context.Context, pages []MapPage) ([]pageDraft, error) {
	index := map[layoutgraph.Page]*MapPage{}
	ids := map[string][]uuid.UUID{layoutgraph.KindLayout: {}, layoutgraph.KindPlaylist: {}}
	for position := range pages {
		page := &pages[position]
		index[layoutgraph.Page{Kind: page.Type, ID: page.ID}] = page
		ids[page.Type] = append(ids[page.Type], page.ID)
	}
	rows, err := s.db.Query(ctx, `
		SELECT 'layout',l.id,l.name,l.draft_document,
		       CASE WHEN r.id IS NULL THEN 'unpublished' WHEN l.draft_document IS DISTINCT FROM r.document THEN 'changed' ELSE 'published' END
		FROM layouts l LEFT JOIN layout_revisions r ON r.id=l.published_revision_id
		WHERE l.id=ANY($1::uuid[]) AND l.deleted_at IS NULL
		UNION ALL
		SELECT 'playlist',p.id,p.name,NULL::jsonb,
		       CASE WHEN p.source_type='static' AND NOT EXISTS(SELECT 1 FROM playlist_items i WHERE i.playlist_id=p.id) THEN 'unpublished'
		            WHEN d.revision<>d.published_draft_revision THEN 'changed' ELSE 'published' END
		FROM playlists p LEFT JOIN playlist_drafts d ON d.playlist_id=p.id
		WHERE p.id=ANY($2::uuid[]) AND p.deleted_at IS NULL`, ids[layoutgraph.KindLayout], ids[layoutgraph.KindPlaylist])
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	documents := map[uuid.UUID]Document{}
	for rows.Next() {
		var found layoutgraph.Page
		var name, state string
		var raw []byte
		if err := rows.Scan(&found.Kind, &found.ID, &name, &raw, &state); err != nil {
			return nil, err
		}
		page := index[found]
		page.Name, page.State = name, state
		if raw != nil {
			var document Document
			if err := json.Unmarshal(raw, &document); err != nil {
				return nil, err
			}
			documents[found.ID] = document
			if document.Interaction != nil && document.Interaction.Record != nil {
				page.RecordDataSourceID = &document.Interaction.Record.DataSourceID
			}
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	drafts := []pageDraft{}
	for _, page := range pages {
		if document, ok := documents[page.ID]; ok && page.Type == layoutgraph.KindLayout {
			drafts = append(drafts, pageDraft{id: page.ID, Document: document})
		}
	}
	return drafts, nil
}
