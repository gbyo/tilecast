package playlists

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/layouts/layoutgraph"
)

// interactionSessionCapability is reported by a Player that runs interaction
// sessions. Another Player receives the start page without actions and does
// not download the linked pages.
const interactionSessionCapability = "interaction.session"

// linkedPages lists the pages that a visitor can open from the given content
// and that this screen can show. A page that is not published, not approved,
// not ready, or not supported is left out: the Player offers only actions
// whose target is in the manifest.
func (s *Service) linkedPages(ctx context.Context, screenID uuid.UUID, layoutIDs, playlistIDs []uuid.UUID, at time.Time) (playlists, layouts []uuid.UUID, err error) {
	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil, nil, err
	}
	defer tx.Rollback(ctx)
	known := map[layoutgraph.Page]bool{}
	for _, id := range layoutIDs {
		known[layoutgraph.Page{Kind: layoutgraph.KindLayout, ID: id}] = true
	}
	for _, id := range playlistIDs {
		known[layoutgraph.Page{Kind: layoutgraph.KindPlaylist, ID: id}] = true
	}
	links := layoutgraph.NewLinks(tx)
	for _, start := range uniqueUUIDs(layoutIDs) {
		closure, err := links.Closure(ctx, start)
		if err != nil {
			return nil, nil, err
		}
		for _, page := range closure.Pages {
			if known[page] {
				continue
			}
			known[page] = true
			available, err := s.pageAvailable(ctx, tx, screenID, page, at)
			if err != nil {
				return nil, nil, err
			}
			if !available {
				continue
			}
			if page.Kind == layoutgraph.KindLayout {
				layouts = append(layouts, page.ID)
			} else {
				playlists = append(playlists, page.ID)
			}
		}
	}
	return playlists, layouts, nil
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
