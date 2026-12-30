package layouts

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/contentdefs"
	"github.com/tilecast/tilecast/apps/server/internal/invalid"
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
	// Record makes the Layout a details page: it shows the record that a
	// visitor selected in a Widget. Only open_record can open it.
	Record *DetailsRecord `json:"record,omitempty"`
}

// DetailsRecord names the Data Source whose records a details page shows.
type DetailsRecord struct {
	DataSourceID uuid.UUID `json:"dataSourceId"`
}

// selectedRecord is the only value of a record member.
const selectedRecord = "selected"

// PlacementInteraction gives a placement an action. Label is the accessible
// name of the control.
type PlacementInteraction struct {
	Label string            `json:"label"`
	On    InteractionEvents `json:"on"`
}

type InteractionEvents struct {
	Activate *InteractionAction `json:"activate,omitempty"`
}

// WidgetInput lets a visitor use the Widget of a placement: the Widget takes
// the taps, the scrolling, and the keys. On maps the events that the Widget
// declares in its manifest to actions. Label is the accessible name.
type WidgetInput struct {
	Label string                       `json:"label"`
	On    map[string]InteractionAction `json:"on,omitempty"`
}

const (
	actionOpenRecord   = "open_record"
	maxWidgetEvents    = 8
	widgetEventPattern = `^[a-z][a-z0-9_]{0,39}$`
)

var widgetEvent = regexp.MustCompile(widgetEventPattern)

// events lists the mapped events in a stable order.
func (input *WidgetInput) events() []string {
	return slices.Sorted(maps.Keys(input.On))
}

// actions lists what a visitor can start in a placement.
func (p Placement) actions() []InteractionAction {
	result := []InteractionAction{}
	if p.Interaction != nil && p.Interaction.On.Activate != nil {
		result = append(result, *p.Interaction.On.Activate)
	}
	if p.WidgetInput != nil {
		for _, name := range p.WidgetInput.events() {
			result = append(result, p.WidgetInput.On[name])
		}
	}
	return result
}

// controlLabel is the accessible name of what a visitor can use.
func (p Placement) controlLabel() string {
	if p.WidgetInput != nil {
		return p.WidgetInput.Label
	}
	if p.Interaction != nil {
		return p.Interaction.Label
	}
	return ""
}

// target is the page that an action opens. ok is false for back and home.
func (a InteractionAction) target() (page layoutgraph.Page, ok bool) {
	switch {
	case a.LayoutID != nil:
		return layoutgraph.Page{Kind: layoutgraph.KindLayout, ID: *a.LayoutID}, true
	case a.PlaylistID != nil:
		return layoutgraph.Page{Kind: layoutgraph.KindPlaylist, ID: *a.PlaylistID}, true
	}
	return layoutgraph.Page{}, false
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
			return invalid.Errorf("layout interaction %s must be between %d and %d", limit.name, limit.minimum, limit.maximum)
		}
	}
	if interaction.WayBack != nil {
		switch *interaction.WayBack {
		case "bottom_left", "bottom_right", "top_left", "top_right":
		default:
			return invalid.New("layout interaction wayBack is invalid")
		}
	}
	if interaction.Record != nil && interaction.Record.DataSourceID == uuid.Nil {
		return invalid.New("layout interaction record requires a Data Source")
	}
	return nil
}

// validateRecordMembers checks that each placement that shows the selected
// record is on a details page and reads the Data Source of that page. The
// Data Sources of a Widget are in its own configuration, so the Player gives a
// Widget one record only from the declared Data Source.
func validateRecordMembers(document Document) error {
	var record *DetailsRecord
	if document.Interaction != nil {
		record = document.Interaction.Record
	}
	for index, placement := range document.Placements {
		if placement.Record != "" {
			if placement.Record != selectedRecord || placement.Type != "widget" {
				return invalid.Errorf("layout placement %d: record is invalid", index+1)
			}
			if record == nil {
				return invalid.Errorf("layout placement %d: only a details page shows a selected record", index+1)
			}
		}
		if placement.Primitive == nil || placement.Primitive.Binding == nil || placement.Primitive.Binding.Record == "" {
			continue
		}
		binding := placement.Primitive.Binding
		if binding.Record != selectedRecord {
			return invalid.Errorf("layout placement %d: structured binding record is invalid", index+1)
		}
		if record == nil || binding.DataSourceID != record.DataSourceID {
			return invalid.Errorf("layout placement %d: a selected record comes from the Data Source of the details page", index+1)
		}
	}
	return nil
}

func validatePlacementInteraction(interaction *PlacementInteraction) error {
	if interaction == nil {
		return nil
	}
	if err := validateControlLabel(interaction.Label); err != nil {
		return err
	}
	action := interaction.On.Activate
	if action == nil {
		return invalid.New("interaction requires an activate action")
	}
	if action.Action == actionOpenRecord {
		return invalid.New("only a Widget event can open a record")
	}
	return validateAction(*action)
}

func validateWidgetInput(p Placement) error {
	input := p.WidgetInput
	if input == nil {
		return nil
	}
	if p.Type != "widget" {
		return invalid.New("only a Widget placement can have widgetInput")
	}
	// The Widget takes each tap, so the placement cannot have its own.
	if p.Interaction != nil {
		return invalid.New("a placement has interaction or widgetInput, not both")
	}
	if err := validateControlLabel(input.Label); err != nil {
		return err
	}
	if len(input.On) > maxWidgetEvents {
		return invalid.Errorf("widgetInput may map at most %d events", maxWidgetEvents)
	}
	for _, name := range input.events() {
		if name == "activate" || !widgetEvent.MatchString(name) {
			return invalid.Errorf("widgetInput event %q is invalid", name)
		}
		if err := validateAction(input.On[name]); err != nil {
			return err
		}
	}
	return nil
}

func validateControlLabel(label string) error {
	if strings.TrimSpace(label) == "" || utf8.RuneCountInString(label) > 120 {
		return invalid.New("interaction label must be between 1 and 120 characters")
	}
	return nil
}

func validateAction(action InteractionAction) error {
	wantLayout, wantPlaylist := false, false
	switch action.Action {
	case "open_layout", actionOpenRecord:
		wantLayout = true
	case "open_playlist":
		wantPlaylist = true
	case "back", "home":
	default:
		return invalid.New("interaction action is invalid")
	}
	if !validTarget(action.LayoutID, wantLayout) || !validTarget(action.PlaylistID, wantPlaylist) {
		return invalid.Errorf("interaction target does not match the %s action", action.Action)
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
	document.Placements = withoutRecords(document.Placements)
	for index := range document.Placements {
		document.Placements[index].Interaction = nil
		document.Placements[index].WidgetInput = nil
	}
	return document
}

// TapOnlyDocument removes the input of Widgets and the selected record for a
// Player that can open pages but cannot give input to a Widget.
func TapOnlyDocument(document Document) Document {
	if document.Interaction != nil && document.Interaction.Record != nil {
		interaction := *document.Interaction
		interaction.Record = nil
		document.Interaction = &interaction
	}
	document.Placements = withoutRecords(document.Placements)
	for index := range document.Placements {
		document.Placements[index].WidgetInput = nil
	}
	return document
}

// withoutRecords copies the placements, so the caller can change them.
func withoutRecords(placements []Placement) []Placement {
	result := slices.Clone(placements)
	for index := range result {
		result[index].Record = ""
		if primitive := result[index].Primitive; primitive != nil && primitive.Binding != nil && primitive.Binding.Record != "" {
			text, binding := *primitive, *primitive.Binding
			binding.Record = ""
			text.Binding = &binding
			result[index].Primitive = &text
		}
	}
	return result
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
		for _, action := range placement.actions() {
			page, ok := action.target()
			if !ok {
				continue
			}
			if known, ok := index[page]; ok {
				result[known].Visible = result[known].Visible || placement.Visible
				continue
			}
			index[page] = len(result)
			result = append(result, link{Page: page, Visible: placement.Visible})
		}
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
	graph := layoutgraph.NewLinks(tx, true)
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

// DetailsPageInUseError reports content that would show a details page without
// a selected record.
type DetailsPageInUseError struct{ UsedBy string }

func (e *DetailsPageInUseError) Error() string {
	return fmt.Sprintf("%q shows this Layout by itself. A details page opens only from a selected record. Remove the Layout from it first.", e.UsedBy)
}

// validateDetailsPageTx refuses to publish a details page that a screen, Quick
// Present, a schedule, a playlist, or a campaign shows by itself.
func validateDetailsPageTx(ctx context.Context, tx pgx.Tx, id uuid.UUID, document Document) error {
	if document.Interaction == nil || document.Interaction.Record == nil {
		return nil
	}
	var usedBy string
	err := tx.QueryRow(ctx, `
		SELECT name FROM (
			SELECT 1 AS place,screen.name FROM screen_playlist_assignments assignment JOIN screens screen ON screen.id=assignment.screen_id WHERE assignment.layout_id=$1
			UNION ALL
			SELECT 2,display_group.name FROM screen_group_playlist_assignments assignment JOIN screen_groups display_group ON display_group.id=assignment.screen_group_id WHERE assignment.layout_id=$1
			UNION ALL
			SELECT 2,COALESCE(screen.name,display_group.name,'') FROM presentation_overrides present
			LEFT JOIN screens screen ON present.target_type='screen' AND screen.id=present.target_id
			LEFT JOIN screen_groups display_group ON present.target_type='group' AND display_group.id=present.target_id
			WHERE present.content_type='layout' AND present.content_id=$1 AND present.stopped_at IS NULL AND (present.expires_at IS NULL OR present.expires_at>now())
			UNION ALL
			SELECT 3,schedule.name FROM schedules schedule WHERE schedule.layout_id=$1 AND schedule.deleted_at IS NULL
			UNION ALL
			SELECT 4,playlist.name FROM playlists playlist WHERE playlist.deleted_at IS NULL AND (
				playlist.start_layout_id=$1
				OR EXISTS(SELECT 1 FROM playlist_drafts draft WHERE draft.playlist_id=playlist.id AND draft.start_layout_id=$1)
				OR EXISTS(SELECT 1 FROM playlist_items item WHERE item.playlist_id=playlist.id AND item.layout_id=$1)
				OR EXISTS(SELECT 1 FROM playlist_draft_items item WHERE item.playlist_id=playlist.id AND item.layout_id=$1))
			UNION ALL
			SELECT 5,campaign.name FROM campaigns campaign WHERE campaign.archived_at IS NULL AND EXISTS(
				SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(campaign.draft->'blocks')='array' THEN campaign.draft->'blocks' ELSE '[]'::jsonb END) block
				WHERE block->>'contentType'='layout' AND block->>'contentId'=$1::text)
		) used ORDER BY place,name LIMIT 1`, id).Scan(&usedBy)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	return &DetailsPageInUseError{UsedBy: usedBy}
}

// validateWidgetInputTx checks each Widget that takes input against the
// manifest of its Widget: a Widget that declares no input stays display-only,
// and it can send only the events that it declares.
func (s *Service) validateWidgetInputTx(ctx context.Context, tx pgx.Tx, document Document) error {
	for index, placement := range document.Placements {
		if placement.WidgetInput == nil || placement.WidgetID == nil {
			continue
		}
		var provider string
		if err := tx.QueryRow(ctx, `SELECT provider FROM widgets WHERE asset_id=$1`, *placement.WidgetID).Scan(&provider); err != nil {
			return err
		}
		declared := s.widgetInteraction(provider)
		if declared == nil {
			return invalid.Errorf("layout placement %d: the Widget %q does not take input from visitors", index+1, placement.Name)
		}
		for _, name := range placement.WidgetInput.events() {
			event, ok := declared.Event(name)
			if !ok {
				return invalid.Errorf("layout placement %d: the Widget %q does not send the event %q", index+1, placement.Name, name)
			}
			if placement.WidgetInput.On[name].Action == actionOpenRecord && event.RecordSource == "" {
				return invalid.Errorf("layout placement %d: the event %q of the Widget %q selects no record", index+1, name, placement.Name)
			}
		}
	}
	return nil
}

func (s *Service) widgetInteraction(provider string) *contentdefs.ComponentInteraction {
	if s.definitions == nil {
		return nil
	}
	definition, ok := s.definitions.Widget(provider)
	if !ok || definition.Component == nil {
		return nil
	}
	return definition.Component.Interaction
}

func (s *Service) knownDataSource(provider string) bool {
	if s.definitions == nil {
		return false
	}
	_, ok := s.definitions.DataSource(provider)
	return ok
}

func (s *Service) suppliesRecords(provider string) bool {
	if s.definitions == nil {
		return false
	}
	definition, ok := s.definitions.DataSource(provider)
	return ok && definition.OutputSchema.Kind == "records"
}
