package layouts

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/layouts/layoutgraph"
)

// Interaction members of a Layout document
// (docs/adr/interactive-presentations.md). The pure navigation rules live in
// packages/presentation-model/src/interaction.ts.

// DocumentInteraction holds the session limits that a start page supplies, and
// the corner of the drawn way back. An absent member uses the default of the
// Presentation Model.
type DocumentInteraction struct {
	IdleSeconds       *int `json:"idleSeconds,omitempty"`
	WarningSeconds    *int `json:"warningSeconds,omitempty"`
	MaxSessionSeconds *int `json:"maxSessionSeconds,omitempty"`
	// WayBack is the corner where the Player draws Back and Home on a page
	// that has no way back. A page without it uses the start page's.
	WayBack *string `json:"wayBack,omitempty"`
}

// PlacementInteraction gives a placement an action. Label is the accessible
// name of the control.
type PlacementInteraction struct {
	Label string            `json:"label"`
	On    InteractionEvents `json:"on"`
}

type InteractionEvents struct {
	Activate *InteractionAction `json:"activate,omitempty"`
}

type InteractionAction struct {
	Action     string     `json:"action"`
	LayoutID   *uuid.UUID `json:"layoutId,omitempty"`
	PlaylistID *uuid.UUID `json:"playlistId,omitempty"`
}

func validateDocumentInteraction(interaction *DocumentInteraction) error {
	if interaction == nil {
		return nil
	}
	for _, limit := range []struct {
		name             string
		value            *int
		minimum, maximum int
	}{
		{"idleSeconds", interaction.IdleSeconds, 15, 600},
		{"warningSeconds", interaction.WarningSeconds, 5, 30},
		{"maxSessionSeconds", interaction.MaxSessionSeconds, 60, 1800},
	} {
		if limit.value != nil && (*limit.value < limit.minimum || *limit.value > limit.maximum) {
			return fmt.Errorf("layout interaction %s must be between %d and %d", limit.name, limit.minimum, limit.maximum)
		}
	}
	if interaction.WayBack != nil {
		switch *interaction.WayBack {
		case "bottom_left", "bottom_right", "top_left", "top_right":
		default:
			return errors.New("layout interaction wayBack is invalid")
		}
	}
	return nil
}

func validatePlacementInteraction(interaction *PlacementInteraction) error {
	if interaction == nil {
		return nil
	}
	if strings.TrimSpace(interaction.Label) == "" || utf8.RuneCountInString(interaction.Label) > 120 {
		return errors.New("interaction label must be between 1 and 120 characters")
	}
	action := interaction.On.Activate
	if action == nil {
		return errors.New("interaction requires an activate action")
	}
	wantLayout, wantPlaylist := false, false
	switch action.Action {
	case "open_layout":
		wantLayout = true
	case "open_playlist":
		wantPlaylist = true
	case "back", "home":
	default:
		return errors.New("interaction action is invalid")
	}
	if !validTarget(action.LayoutID, wantLayout) || !validTarget(action.PlaylistID, wantPlaylist) {
		return fmt.Errorf("interaction target does not match the %s action", action.Action)
	}
	return nil
}

func validTarget(id *uuid.UUID, wanted bool) bool {
	return (id != nil) == wanted && (id == nil || *id != uuid.Nil)
}

// DisplayOnlyDocument removes each interaction member for a Player or a
// screen that cannot use one.
func DisplayOnlyDocument(document Document) Document {
	document.Interaction = nil
	placements := make([]Placement, len(document.Placements))
	copy(placements, document.Placements)
	for index := range placements {
		placements[index].Interaction = nil
	}
	document.Placements = placements
	return document
}

type link struct {
	layoutgraph.Page
	Visible bool
}

// links lists each page that a document opens, in placement order.
func links(document Document) []link {
	index := map[layoutgraph.Page]int{}
	result := []link{}
	for _, placement := range document.Placements {
		if placement.Interaction == nil || placement.Interaction.On.Activate == nil {
			continue
		}
		var page layoutgraph.Page
		switch action := placement.Interaction.On.Activate; {
		case action.LayoutID != nil:
			page = layoutgraph.Page{Kind: layoutgraph.KindLayout, ID: *action.LayoutID}
		case action.PlaylistID != nil:
			page = layoutgraph.Page{Kind: layoutgraph.KindPlaylist, ID: *action.PlaylistID}
		default:
			continue
		}
		if known, ok := index[page]; ok {
			result[known].Visible = result[known].Visible || placement.Visible
			continue
		}
		index[page] = len(result)
		result = append(result, link{Page: page, Visible: placement.Visible})
	}
	return result
}

// ErrLinkTargetNotFound reports an action that opens content that does not
// exist.
var ErrLinkTargetNotFound = errors.New("layout link target not found")

// LinkLimitError reports a start page that would link to too many pages.
type LinkLimitError struct{ StartPage string }

func (e *LinkLimitError) Error() string {
	return fmt.Sprintf("Layout %q would link to more than %d Layouts or %d Playlists, directly or through other pages.", e.StartPage, layoutgraph.MaxLinkedLayouts, layoutgraph.MaxLinkedPlaylists)
}

// validateNewLinksTx checks each link that the draft does not have yet. A
// target can be deleted later, and that must not block an unrelated edit.
func validateNewLinksTx(ctx context.Context, tx pgx.Tx, id uuid.UUID, document Document) error {
	for _, item := range links(document) {
		var valid bool
		if err := tx.QueryRow(ctx, `SELECT
			EXISTS(SELECT 1 FROM layout_links WHERE layout_id=$1 AND revision_id IS NULL AND target_type=$2 AND target_id=$3)
			OR ($2='layout' AND EXISTS(SELECT 1 FROM layouts WHERE id=$3 AND deleted_at IS NULL))
			OR ($2='playlist' AND EXISTS(SELECT 1 FROM playlists WHERE id=$3 AND deleted_at IS NULL))`, id, item.Kind, item.ID).Scan(&valid); err != nil {
			return err
		}
		if !valid {
			return ErrLinkTargetNotFound
		}
	}
	return nil
}

func replaceDraftLinksTx(ctx context.Context, tx pgx.Tx, id uuid.UUID, document Document) error {
	if _, err := tx.Exec(ctx, `DELETE FROM layout_links WHERE layout_id=$1 AND revision_id IS NULL`, id); err != nil {
		return err
	}
	return insertLinksTx(ctx, tx, id, nil, document)
}

func insertLinksTx(ctx context.Context, tx pgx.Tx, id uuid.UUID, revisionID *uuid.UUID, document Document) error {
	for position, item := range links(document) {
		if _, err := tx.Exec(ctx, `INSERT INTO layout_links(layout_id,revision_id,target_type,target_id,position,visible)VALUES($1,$2,$3,$4,$5,$6)`, id, revisionID, item.Kind, item.ID, position, item.Visible); err != nil {
			return err
		}
	}
	return nil
}

// publishLinksTx stores the links of the revision that was just published. It
// refuses the publication when a start page would exceed the link limit. The
// caller must already have moved the published revision pointer.
func publishLinksTx(ctx context.Context, tx pgx.Tx, id, revisionID uuid.UUID, document Document) error {
	if err := insertLinksTx(ctx, tx, id, &revisionID, document); err != nil {
		return err
	}
	if len(links(document)) == 0 {
		return nil
	}
	return CheckLinkLimitsTx(ctx, tx, layoutgraph.Page{Kind: layoutgraph.KindLayout, ID: id})
}

// CheckLinkLimitsTx refuses a publication of the page when a start page would
// exceed the link limit. The caller must hold layoutgraph.LockPublication and
// must already have stored the published content.
func CheckLinkLimitsTx(ctx context.Context, tx pgx.Tx, page layoutgraph.Page) error {
	starts, err := startPagesTx(ctx, tx, page)
	if err != nil {
		return err
	}
	graph := layoutgraph.NewLinks(tx)
	for _, start := range starts {
		closure, err := graph.Closure(ctx, start.ID)
		if err != nil {
			return err
		}
		if closure.Exceeded {
			return &LinkLimitError{StartPage: start.Name}
		}
	}
	return nil
}

// startPagesTx lists the published Layouts that reach a page through links. A
// Layout is also its own start page, and comes first.
func startPagesTx(ctx context.Context, tx pgx.Tx, page layoutgraph.Page) ([]UsageItem, error) {
	return usageItems(tx.Query(ctx, `
		WITH RECURSIVE pages(kind,id) AS (
			SELECT $1::text,$2::uuid
			UNION
			SELECT 'layout'::text,source.id
			FROM pages page
			CROSS JOIN LATERAL (
				SELECT page.kind,page.id
				UNION
				SELECT 'playlist'::text,item.playlist_id FROM playlist_items item WHERE page.kind='layout' AND item.layout_id=page.id
			) target
			JOIN layout_links link ON link.target_type=target.kind AND link.target_id=target.id AND link.visible
			JOIN layouts source ON source.published_revision_id=link.revision_id AND source.deleted_at IS NULL
		)
		SELECT layout.id,layout.name FROM pages JOIN layouts layout ON pages.kind='layout' AND layout.id=pages.id
		ORDER BY layout.id<>$2,layout.name,layout.id`, page.Kind, page.ID))
}

type rowsQueryer interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

// LinkedFrom names each other Layout whose draft or published revision opens
// the page.
func LinkedFrom(ctx context.Context, q rowsQueryer, page layoutgraph.Page) ([]UsageItem, error) {
	return usageItems(q.Query(ctx, `
		SELECT DISTINCT layout.id,layout.name
		FROM layout_links link
		JOIN layouts layout ON layout.id=link.layout_id AND layout.deleted_at IS NULL
		WHERE link.target_type=$1 AND link.target_id=$2 AND layout.id<>$2
		  AND (link.revision_id IS NULL OR link.revision_id=layout.published_revision_id)
		ORDER BY layout.name,layout.id`, page.Kind, page.ID))
}

func usageItems(rows pgx.Rows, err error) ([]UsageItem, error) {
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []UsageItem{}
	for rows.Next() {
		var item UsageItem
		if err := rows.Scan(&item.ID, &item.Name); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}
