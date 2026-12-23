package layoutgraph

import (
	"context"
	"slices"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Limits on the pages that one start page can reach
// (docs/adr/interactive-presentations.md).
const (
	MaxLinkedLayouts   = 64
	MaxLinkedPlaylists = 32
)

const (
	KindLayout   = "layout"
	KindPlaylist = "playlist"
)

// Page is a Layout or a Playlist that a visitor can open.
type Page struct {
	Kind string
	ID   uuid.UUID
}

type querier interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

// Links reads the published link graph. It keeps what it read, so one Links
// value serves many start pages in one transaction or manifest build.
type Links struct {
	q            querier
	detailsPages bool
	targets      map[Page][]Page
	// contents holds the Layouts that each Playlist shows.
	contents map[uuid.UUID][]uuid.UUID
}

// NewLinks reads links. Without detailsPages it leaves out each details page,
// because a Player that gives no input to Widgets cannot open one.
func NewLinks(q querier, detailsPages bool) *Links {
	return &Links{q: q, detailsPages: detailsPages, targets: map[Page][]Page{}, contents: map[uuid.UUID][]uuid.UUID{}}
}

// LockPublication serializes the transactions that change the published link
// graph. Without it, two publications can each pass the limit check and exceed
// the limit together. Take it before the row lock of the published content.
func LockPublication(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('tilecast.layouts.link_graph',0))`)
	return err
}

// Closure is the set of pages that a visitor can reach from one start page.
type Closure struct {
	// Pages is in breadth-first order and does not contain the start page.
	Pages []Page
	// Exceeded reports that the start page links to more pages than the limit.
	// Pages then holds the first pages, up to the limit.
	Exceeded bool
}

// Closure visits each page one time, so a cycle of links is finite. The Layouts
// that a linked Playlist shows count as linked Layouts, because the manifest
// carries them too.
func (l *Links) Closure(ctx context.Context, start uuid.UUID) (Closure, error) {
	first := Page{Kind: KindLayout, ID: start}
	visited := map[Page]bool{first: true}
	// layouts holds the start page and each Layout that was counted.
	layouts := map[uuid.UUID]bool{start: true}
	playlists := 0
	result := Closure{}
	for level := []Page{first}; len(level) > 0; {
		if err := l.load(ctx, level); err != nil {
			return Closure{}, err
		}
		if err := l.loadContents(ctx, level); err != nil {
			return Closure{}, err
		}
		next := []Page{}
		for _, page := range level {
			for _, target := range l.targets[page] {
				if visited[target] {
					continue
				}
				visited[target] = true
				added := []uuid.UUID{target.ID}
				if target.Kind == KindPlaylist {
					added = l.contents[target.ID]
				}
				added = slices.DeleteFunc(slices.Clone(added), func(id uuid.UUID) bool { return layouts[id] })
				if len(layouts)-1+len(added) > MaxLinkedLayouts || (target.Kind == KindPlaylist && playlists == MaxLinkedPlaylists) {
					result.Exceeded = true
					continue
				}
				if target.Kind == KindPlaylist {
					playlists++
				}
				for _, id := range added {
					layouts[id] = true
				}
				result.Pages = append(result.Pages, target)
				next = append(next, target)
			}
		}
		level = next
	}
	return result, nil
}

// load reads the links of each page that is not known yet. The links of a
// Playlist are the links of the Layouts that it shows.
func (l *Links) load(ctx context.Context, pages []Page) error {
	layouts, playlists := []uuid.UUID{}, []uuid.UUID{}
	for _, page := range pages {
		if _, known := l.targets[page]; known {
			continue
		}
		l.targets[page] = nil
		if page.Kind == KindLayout {
			layouts = append(layouts, page.ID)
		} else {
			playlists = append(playlists, page.ID)
		}
	}
	if len(layouts) == 0 && len(playlists) == 0 {
		return nil
	}
	rows, err := l.q.Query(ctx, `
		SELECT kind,id,target_type,target_id FROM (
			SELECT 'layout'::text AS kind,layout.id,link.target_type,link.target_id,0 AS item_position,link.position
			FROM layouts layout
			JOIN layout_links link ON link.revision_id=layout.published_revision_id AND link.visible
			WHERE layout.id=ANY($1::uuid[]) AND layout.deleted_at IS NULL
			UNION ALL
			SELECT 'playlist'::text,playlist.id,link.target_type,link.target_id,item.position,link.position
			FROM playlists playlist
			JOIN playlist_items item ON item.playlist_id=playlist.id
			JOIN layouts layout ON layout.id=item.layout_id AND layout.deleted_at IS NULL
			JOIN layout_links link ON link.revision_id=layout.published_revision_id AND link.visible
			WHERE playlist.id=ANY($2::uuid[]) AND playlist.deleted_at IS NULL AND playlist.source_type='static'
		) links
		WHERE $3 OR target_type<>'layout' OR NOT EXISTS(SELECT 1 FROM layouts target WHERE target.id=target_id AND `+DetailsPage("target")+`)
		ORDER BY kind,id,item_position,position`, layouts, playlists, l.detailsPages)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var source, target Page
		if err := rows.Scan(&source.Kind, &source.ID, &target.Kind, &target.ID); err != nil {
			return err
		}
		l.targets[source] = append(l.targets[source], target)
	}
	return rows.Err()
}

// loadContents reads the Layouts of each Playlist that the pages link to.
func (l *Links) loadContents(ctx context.Context, pages []Page) error {
	playlists := []uuid.UUID{}
	for _, page := range pages {
		for _, target := range l.targets[page] {
			if _, known := l.contents[target.ID]; known || target.Kind != KindPlaylist {
				continue
			}
			l.contents[target.ID] = nil
			playlists = append(playlists, target.ID)
		}
	}
	if len(playlists) == 0 {
		return nil
	}
	rows, err := l.q.Query(ctx, `
		SELECT DISTINCT item.playlist_id,item.layout_id
		FROM playlist_items item
		JOIN playlists playlist ON playlist.id=item.playlist_id AND playlist.deleted_at IS NULL AND playlist.source_type='static'
		WHERE item.playlist_id=ANY($1::uuid[]) AND item.layout_id IS NOT NULL`, playlists)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var playlist, layout uuid.UUID
		if err := rows.Scan(&playlist, &layout); err != nil {
			return err
		}
		l.contents[playlist] = append(l.contents[playlist], layout)
	}
	return rows.Err()
}
