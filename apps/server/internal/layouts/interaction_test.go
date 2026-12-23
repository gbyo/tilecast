package layouts

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/layouts/layoutgraph"
)

func interactiveDocument(interactions ...*PlacementInteraction) Document {
	document := Document{SchemaVersion: 2, Canvas: Canvas{Width: 1920, Height: 1080, Orientation: "landscape", BackgroundColor: "#000000"}}
	for _, interaction := range interactions {
		document.Placements = append(document.Placements, Placement{ID: uuid.New(), Type: "primitive", Name: "Button", Width: 100, Height: 100, Opacity: 1, Visible: true, Primitive: &Primitive{Kind: "rectangle"}, Interaction: interaction})
	}
	return document
}

func activate(action string, layoutID, playlistID *uuid.UUID) *PlacementInteraction {
	return &PlacementInteraction{Label: "Open", On: InteractionEvents{Activate: &InteractionAction{Action: action, LayoutID: layoutID, PlaylistID: playlistID}}}
}

func TestValidatePlacementInteraction(t *testing.T) {
	id, empty := uuid.New(), uuid.Nil
	unlabeled, long := activate("home", nil, nil), activate("home", nil, nil)
	unlabeled.Label, long.Label = "  ", strings.Repeat("é", 121)
	longest := activate("home", nil, nil)
	longest.Label = strings.Repeat("é", 120)
	for name, test := range map[string]struct {
		interaction *PlacementInteraction
		valid       bool
	}{
		"none":                       {nil, true},
		"open layout":                {activate("open_layout", &id, nil), true},
		"open playlist":              {activate("open_playlist", nil, &id), true},
		"back":                       {activate("back", nil, nil), true},
		"home with longest label":    {longest, true},
		"no label":                   {unlabeled, false},
		"label too long":             {long, false},
		"no action":                  {&PlacementInteraction{Label: "Open"}, false},
		"unknown action":             {activate("open_url", nil, nil), false},
		"level 3 action":             {activate("open_form", nil, nil), false},
		"layout without target":      {activate("open_layout", nil, nil), false},
		"layout with empty target":   {activate("open_layout", &empty, nil), false},
		"layout with playlist":       {activate("open_layout", nil, &id), false},
		"playlist with both targets": {activate("open_playlist", &id, &id), false},
		"home with target":           {activate("home", &id, nil), false},
	} {
		if err := ValidateDocument(interactiveDocument(test.interaction)); (err == nil) != test.valid {
			t.Errorf("%s: valid=%v, error %v", name, test.valid, err)
		}
	}
}

func TestValidateDocumentInteractionLimits(t *testing.T) {
	number := func(value int) *int { return &value }
	corner := func(value string) *string { return &value }
	for name, test := range map[string]struct {
		interaction DocumentInteraction
		valid       bool
	}{
		"defaults":          {DocumentInteraction{}, true},
		"minimum":           {DocumentInteraction{IdleSeconds: number(15), WarningSeconds: number(5), MaxSessionSeconds: number(60)}, true},
		"maximum":           {DocumentInteraction{IdleSeconds: number(600), WarningSeconds: number(30), MaxSessionSeconds: number(1800)}, true},
		"zero idle":         {DocumentInteraction{IdleSeconds: number(0)}, false},
		"long idle":         {DocumentInteraction{IdleSeconds: number(601)}, false},
		"short warning":     {DocumentInteraction{WarningSeconds: number(4)}, false},
		"corner":            {DocumentInteraction{WayBack: corner("top_right")}, true},
		"unknown corner":    {DocumentInteraction{WayBack: corner("center")}, false},
		"unbounded session": {DocumentInteraction{MaxSessionSeconds: number(1801)}, false},
	} {
		document := interactiveDocument()
		document.Interaction = &test.interaction
		if err := ValidateDocument(document); (err == nil) != test.valid {
			t.Errorf("%s: valid=%v, error %v", name, test.valid, err)
		}
	}
}

func TestLinksKeepPlacementOrderAndVisibility(t *testing.T) {
	first, second := uuid.New(), uuid.New()
	document := interactiveDocument(activate("open_playlist", nil, &second), activate("home", nil, nil), activate("open_layout", &first, nil), activate("open_playlist", nil, &second))
	document.Placements[0].Visible = false
	document.Placements[2].Visible = false
	got := links(document)
	want := []link{{layoutgraph.Page{Kind: "playlist", ID: second}, true}, {layoutgraph.Page{Kind: "layout", ID: first}, false}}
	if len(got) != 2 || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("links = %+v, want %+v", got, want)
	}
	if dependencies := Dependencies(document); len(dependencies) != 0 {
		t.Fatalf("a link became a content dependency: %+v", dependencies)
	}
}

func TestDisplayOnlyDocumentLeavesTheRevisionUnchanged(t *testing.T) {
	id := uuid.New()
	document := interactiveDocument(activate("open_layout", &id, nil))
	document.Interaction = &DocumentInteraction{}
	encoded, _ := json.Marshal(DisplayOnlyDocument(document))
	if strings.Contains(string(encoded), "interaction") {
		t.Fatalf("interaction member remains: %s", encoded)
	}
	if document.Interaction == nil || document.Placements[0].Interaction == nil {
		t.Fatal("the source document changed")
	}
}
