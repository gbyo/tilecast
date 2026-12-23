package playlists

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/layouts/layoutgraph"
	"github.com/tilecast/tilecast/apps/server/internal/settings"
)

// interactionSessionCapability is reported by a Player that runs interaction
// sessions. Another Player receives the start page without actions and does
// not download the linked pages.
const interactionSessionCapability = "interaction.session"

// interactionWidgetCapability is reported by a Player that gives input to
// Widgets and opens details pages. Another Player receives the tap actions of
// placements only.
const interactionWidgetCapability = "interaction.widget"

// ErrDetailsPageAlone reports content that would show a details page without a
// selected record.
var ErrDetailsPageAlone = errors.New("a details page opens only from a selected record, so it cannot play by itself")

// ErrStartLayoutNotFound reports a start page that does not exist.
var ErrStartLayoutNotFound = errors.New("playlist start layout not found")

// linkedPageSet is what a visitor can open from the content of a screen.
type linkedPageSet struct {
	playlists, layouts []uuid.UUID
	// attractLoops maps each full-screen playlist to the Layout that its first
	// touch opens. It also names a Layout that the screen does not have, because
	// the items of such a playlist are display-only.
	attractLoops map[uuid.UUID]uuid.UUID
}

// Why a screen shows interactive content as display-only. BuildManifest applies
// the same rules.
const (
	limitationDisplayGroup      = "display_group"
	limitationTurnedOff         = "turned_off"
	limitationPlayerUnsupported = "player_unsupported"
)

// assignmentInteraction returns nil when the assigned content has no page to
// open.
func (s *Service) assignmentInteraction(ctx context.Context, a Assignment) (*AssignmentInteraction, error) {
	var interactive bool
	result := AssignmentInteraction{}
	if err := s.db.QueryRow(ctx, `SELECT
		EXISTS(SELECT 1 FROM layouts l WHERE l.id=$1 AND l.deleted_at IS NULL AND `+layoutgraph.InteractiveLayout("l")+`)
		OR EXISTS(SELECT 1 FROM playlists p WHERE p.id=$2 AND p.deleted_at IS NULL AND `+layoutgraph.InteractivePlaylist("p")+`),
		(SELECT max(started_at) FROM visitor_sessions WHERE screen_id=$3)`, a.LayoutID, a.PlaylistID, a.ScreenID).
		Scan(&interactive, &result.LastSessionAt); err != nil || !interactive {
		return nil, err
	}
	if len(a.Groups) > 0 {
		result.Limitation = limitationDisplayGroup
		return &result, nil
	}
	allowed, err := settings.VisitorInputAllowed(ctx, s.db, a.ScreenID)
	if err != nil {
		return nil, err
	}
	reported, err := readPlayerPresentationCapabilities(ctx, s.db, a.ScreenID)
	if err != nil {
		return nil, err
	}
	switch {
	case !allowed:
		result.Limitation = limitationTurnedOff
	case reported.Native[interactionSessionCapability] < 1:
		result.Limitation = limitationPlayerUnsupported
	}
	return &result, nil
}

// linkedPages lists the pages that a visitor can open from the given content
// and that this screen can show. A page that is not published, not approved,
// not ready, or not supported is left out: the Player offers only actions
// whose target is in the manifest.
func (s *Service) linkedPages(ctx context.Context, screenID uuid.UUID, layoutIDs, playlistIDs, fullScreenPlaylists []uuid.UUID, detailsPages bool, at time.Time) (linkedPageSet, error) {
	result := linkedPageSet{attractLoops: map[uuid.UUID]uuid.UUID{}}
	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return result, err
	}
	defer tx.Rollback(ctx)
	// known holds each page that was examined, and whether the screen has it.
	known := map[layoutgraph.Page]bool{}
	for _, id := range layoutIDs {
		known[layoutgraph.Page{Kind: layoutgraph.KindLayout, ID: id}] = true
	}
	for _, id := range playlistIDs {
		known[layoutgraph.Page{Kind: layoutgraph.KindPlaylist, ID: id}] = true
	}
	include := func(page layoutgraph.Page) (bool, error) {
		if available, examined := known[page]; examined {
			return available, nil
		}
		available, err := s.pageAvailable(ctx, tx, screenID, page, at)
		if err != nil {
			return false, err
		}
		known[page] = available
		if available && page.Kind == layoutgraph.KindLayout {
			result.layouts = append(result.layouts, page.ID)
		} else if available {
			result.playlists = append(result.playlists, page.ID)
		}
		return available, nil
	}
	starts, err := startLayouts(ctx, tx, fullScreenPlaylists)
	if err != nil {
		return result, err
	}
	firstPages := uniqueUUIDs(layoutIDs)
	for _, start := range starts {
		available, err := include(layoutgraph.Page{Kind: layoutgraph.KindLayout, ID: start.layout})
		if err != nil {
			return result, err
		}
		result.attractLoops[start.playlist] = start.layout
		if available {
			firstPages = append(firstPages, start.layout)
		}
	}
	links := layoutgraph.NewLinks(tx, detailsPages)
	for _, first := range uniqueUUIDs(firstPages) {
		closure, err := links.Closure(ctx, first)
		if err != nil {
			return result, err
		}
		for _, page := range closure.Pages {
			if _, err := include(page); err != nil {
				return result, err
			}
		}
	}
	return result, nil
}

type startLayout struct{ playlist, layout uuid.UUID }

func startLayouts(ctx context.Context, tx pgx.Tx, playlistIDs []uuid.UUID) ([]startLayout, error) {
	rows, err := tx.Query(ctx, `SELECT id,start_layout_id FROM playlists WHERE id=ANY($1::uuid[]) AND start_layout_id IS NOT NULL AND deleted_at IS NULL ORDER BY id`, playlistIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	starts := []startLayout{}
	for rows.Next() {
		var start startLayout
		if err := rows.Scan(&start.playlist, &start.layout); err != nil {
			return nil, err
		}
		starts = append(starts, start)
	}
	return starts, rows.Err()
}

// readInteraction describes the start page. The Layout can be deleted after
// the playlist names it, so the author still sees that a page is set.
func (s *Service) readInteraction(ctx context.Context, p *Playlist, startLayoutID *uuid.UUID) error {
	p.Interaction = nil
	if startLayoutID == nil {
		return nil
	}
	interaction := Interaction{StartLayoutID: *startLayoutID}
	err := s.db.QueryRow(ctx, `SELECT name,published_revision_id IS NOT NULL FROM layouts WHERE id=$1 AND deleted_at IS NULL`, *startLayoutID).Scan(&interaction.StartLayoutName, &interaction.Published)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	p.Interaction = &interaction
	return nil
}

// SetInteraction changes what the first touch does in the playlist draft.
func (s *Service) SetInteraction(ctx context.Context, id, userID uuid.UUID, input InteractionInput) (Playlist, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Playlist{}, err
	}
	defer tx.Rollback(ctx)
	if input.StartLayoutID != nil {
		var exists bool
		if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM layouts WHERE id=$1 AND deleted_at IS NULL)`, *input.StartLayoutID).Scan(&exists); err != nil {
			return Playlist{}, err
		}
		if !exists {
			return Playlist{}, ErrStartLayoutNotFound
		}
		details, err := isDetailsPage(ctx, tx, *input.StartLayoutID)
		if err != nil {
			return Playlist{}, err
		}
		if details {
			return Playlist{}, ErrDetailsPageAlone
		}
	}
	if _, err = bumpDraftTx(ctx, tx, id, userID); err != nil {
		return Playlist{}, err
	}
	if _, err = tx.Exec(ctx, `UPDATE playlist_drafts SET start_layout_id=$2 WHERE playlist_id=$1`, id, input.StartLayoutID); err != nil {
		return Playlist{}, err
	}
	if err = insertAudit(ctx, tx, userID, "playlist.draft.interaction_updated", id); err != nil {
		return Playlist{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return Playlist{}, err
	}
	return s.GetDraft(ctx, id)
}

func isDetailsPage(ctx context.Context, q presentationQuery, layoutID uuid.UUID) (bool, error) {
	var details bool
	err := q.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM layouts layout WHERE layout.id=$1 AND layout.deleted_at IS NULL AND `+layoutgraph.DetailsPage("layout")+`)`, layoutID).Scan(&details)
	return details, err
}

func (s *Service) pageAvailable(ctx context.Context, tx pgx.Tx, screenID uuid.UUID, page layoutgraph.Page, at time.Time) (bool, error) {
	eligible, err := s.ManagedPlaybackEligibleInTx(ctx, tx, page.Kind, page.ID)
	if err != nil || !eligible {
		return false, err
	}
	var playlistID, layoutID *uuid.UUID
	if page.Kind == layoutgraph.KindLayout {
		layoutID = &page.ID
	} else {
		playlistID = &page.ID
	}
	if err = s.validatePresentationGraph(ctx, tx, page.Kind, page.ID, at); err == nil {
		err = s.validatePresentationForScreens(ctx, tx, playlistID, layoutID, []uuid.UUID{screenID})
	}
	if err == nil {
		return true, nil
	}
	// A refused page leaves the transaction usable. A database failure does
	// not, and must not make a page disappear.
	_, err = tx.Exec(ctx, `SELECT 1`)
	return false, err
}
