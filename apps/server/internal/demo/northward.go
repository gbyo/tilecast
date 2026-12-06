package demo

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"math"
	"strings"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/approvals"
	"github.com/tilecast/tilecast/apps/server/internal/devices"
	"github.com/tilecast/tilecast/apps/server/internal/layouts"
	"github.com/tilecast/tilecast/apps/server/internal/media"
)

// ScenarioNorthward is a fictional outdoor apparel company with one campaign,
// "No Spare Planet", on the screens of its three stores. It exists for the
// homepage tour's Create chapter, which finishes the campaign Layout.
const ScenarioNorthward = "northward"

const (
	northwardTimezone = "America/Los_Angeles"
	northwardAcid     = "#CEFC51"
	northwardInk      = "#141612"
	northwardPaper    = "#F4F2E9"
)

// Northward names the records the campaign seeds.
var Northward = struct {
	SpareButton, StitchDetail, OnPaper, OnInk, ActNow, NoSparePlanet, Stores uuid.UUID
}{
	SpareButton:   fixedID(kindAsset, 0x201),
	StitchDetail:  fixedID(kindAsset, 0x202),
	OnPaper:       fixedID(kindAsset, 0x203),
	OnInk:         fixedID(kindAsset, 0x204),
	ActNow:        fixedID(kindAsset, 0x205),
	NoSparePlanet: fixedID(kindLayout, 0x201),
	Stores:        fixedID(kindGroup, 0x201),
}

//go:embed northward/fonts/SpaceGrotesk-Variable.ttf
var spaceGroteskFont []byte

//go:embed northward/fonts/Inter-Variable.ttf
var interFont []byte

//go:embed northward/spare-button.png
var northwardSpareButton []byte

//go:embed northward/stitch-detail.jpg
var northwardStitchDetail []byte

//go:embed northward/on-paper.jpg
var northwardOnPaper []byte

//go:embed northward/on-ink.jpg
var northwardOnInk []byte

func init() {
	register(Scenario{
		Name: ScenarioNorthward, Description: "A fictional outdoor apparel company with three stores and a climate campaign Layout ready to finish.",
		organization: "Northward", seed: seedNorthward, screens: northwardScreens,
	})
}

var northwardStores = []devices.LocationInput{
	{Name: "Northward Portland", City: "Portland", State: "OR", Country: "United States"},
	{Name: "Northward Seattle", City: "Seattle", State: "WA", Country: "United States"},
	{Name: "Northward Boulder", City: "Boulder", State: "CO", Country: "United States"},
}

// northwardScreens puts a window, an entrance, and a counter screen in each
// store.
func northwardScreens() []ScreenSpec {
	screens := []ScreenSpec{}
	for i, store := range northwardStores {
		location := fixedID(kindLocation, 0x201+i)
		for _, place := range []string{"Window", "Entrance", "Counter"} {
			device := edgeDevice(strings.ToLower(store.City+"-"+place), "6.12.57+deb13-amd64")
			device.Timezone = northwardTimezone
			screens = append(screens, ScreenSpec{
				ID: fixedID(kindScreen, 0x201+len(screens)), Name: store.City + " — " + place, LocationID: &location, RoomName: place,
				Device: device, State: StateOnline, Showcase: true,
			})
		}
	}
	return screens
}

func seedNorthward(b *builder) error {
	if err := b.organizationSettings(map[string]any{
		"organization.short_name": "Northward",
		"organization.timezone":   northwardTimezone,
	}); err != nil {
		return err
	}
	for _, face := range []struct {
		name string
		data []byte
	}{{"SpaceGrotesk-Variable.ttf", spaceGroteskFont}, {"Inter-Variable.ttf", interFont}} {
		if _, err := b.svc.Fonts.Upload(b.ctx, b.owner, face.name, face.data, true); err != nil {
			return fmt.Errorf("upload font %s: %w", face.name, err)
		}
	}
	if err := b.slides(
		slideAsset{ID: Northward.OnInk, Name: "Button on ink", Image: northwardOnInk, ContentType: "image/jpeg", Slide: slide{Filename: "on-ink.jpg"}},
		slideAsset{ID: Northward.OnPaper, Name: "Button on paper", Image: northwardOnPaper, ContentType: "image/jpeg", Slide: slide{Filename: "on-paper.jpg"}},
		slideAsset{ID: Northward.StitchDetail, Name: "Stitch detail", Image: northwardStitchDetail, ContentType: "image/jpeg", Slide: slide{Filename: "stitch-detail.jpg"}},
		slideAsset{ID: Northward.SpareButton, Name: "Spare button", Description: "No Spare Planet key art, cut out.", Image: northwardSpareButton, ContentType: "image/png", Slide: slide{Filename: "spare-button.png"}},
	); err != nil {
		return err
	}
	configuration, err := json.Marshal(map[string]any{
		"payload": "https://www.un.org/en/actnow/ten-actions", "heading": "Take climate action.", "style": "code",
		"backgroundColor": northwardPaper, "foregroundColor": northwardInk,
	})
	if err != nil {
		return err
	}
	if err = b.widget(Northward.ActNow, media.WidgetInput{Provider: "qr-code", Name: "Take climate action", Configuration: configuration}); err != nil {
		return err
	}
	if err = seedNoSparePlanet(b); err != nil {
		return err
	}
	for i, store := range northwardStores {
		if err = b.location(fixedID(kindLocation, 0x201+i), store); err != nil {
			return err
		}
	}
	screens := []uuid.UUID{}
	for _, screen := range northwardScreens() {
		if err = b.screen(screen); err != nil {
			return err
		}
		screens = append(screens, screen.ID)
	}
	if err = b.group(Northward.Stores, "Stores", "Every screen in every store.", screens...); err != nil {
		return err
	}
	return b.assignGroup(Northward.Stores, nil, &Northward.NoSparePlanet)
}

// seedNoSparePlanet publishes an early version of the campaign Layout. The
// tour corrects the headline, places the artwork and the QR Code, grows the
// green field over the canvas, and publishes the result.
func seedNoSparePlanet(b *builder) error {
	spaceGrotesk, err := b.showcaseFont("Space Grotesk")
	if err != nil {
		return err
	}
	inter, err := b.showcaseFont("Inter")
	if err != nil {
		return err
	}
	id := Northward.NoSparePlanet
	var placements []layouts.Placement
	add := func(name string, x, y, w, h float64, primitive layouts.Primitive) {
		placements = append(placements, layouts.Placement{
			ID: uuid.NewSHA1(id, []byte(name)), Type: "primitive", Name: name, X: x, Y: y, Width: w, Height: h,
			Layer: len(placements), Opacity: 1, Visible: true, Primitive: &primitive,
		})
	}
	display := func(name, text string, x, y, w, size float64, color string) {
		add(name, x, y, w, size, layouts.Primitive{Kind: "text", Text: text, FontID: spaceGrotesk, FontFamily: "Inter", FontSize: size, FontWeight: 700, LineHeight: 1, LetterSpacing: -math.Round(size * 0.026), TextAlign: "left", VerticalAlign: "middle", Color: color})
	}
	body := func(name, text string, x, y, w float64, weight int, color string) {
		add(name, x, y, w, 32, layouts.Primitive{Kind: "text", Text: text, FontID: inter, FontFamily: "Inter", FontSize: 25, FontWeight: weight, LineHeight: 1.2, LetterSpacing: -0.3, TextAlign: "left", VerticalAlign: "middle", Color: color})
	}

	add("Green field", 0, 0, 1110, 850, layouts.Primitive{Kind: "rectangle", FillColor: northwardAcid})
	// One layer per line, so each line moves and resizes by itself. Each box
	// ends at its last letter and leaves the green field clickable.
	display("Headline 1", "THERE IS", 41, 95, 915, 232, northwardInk)
	display("Headline 2", "NO OTHER", 34, 309, 1050, 232, northwardInk)
	display("Headline 3", "PLANET.", 34, 523, 850, 232, northwardInk)
	add("Wordmark", 44, 908, 440, 110, layouts.Primitive{Kind: "text", Text: "northward.", FontID: inter, FontFamily: "Inter", FontSize: 84, FontWeight: 800, LineHeight: 1, LetterSpacing: -4.6, TextAlign: "left", VerticalAlign: "middle", Color: northwardPaper})
	display("Event line 1", "EARTH WEEK", 600, 893, 340, 45, northwardPaper)
	display("Event line 2", "AT NORTHWARD", 600, 945, 340, 45, northwardPaper)
	display("Event dates", "APRIL 19–25", 600, 997, 340, 45, northwardAcid)
	for i, session := range [][2]string{{"10:00 AM", "Gear repair clinic"}, {"12:30 PM", "Climate conversations"}, {"2:00 PM", "Community bike ride"}} {
		y := 881 + float64(i)*40
		body(session[1]+" time", session[0], 972, y, 128, 700, northwardAcid)
		body(session[1], session[1], 1104, y, 300, 500, northwardPaper)
	}
	body("Admission", "Free and open to all.", 972, 1021, 400, 700, northwardPaper)
	add("QR Code label", 1470, 880, 190, 170, layouts.Primitive{Kind: "text", Text: "Take climate action.", FontID: inter, FontFamily: "Inter", FontSize: 40, FontWeight: 800, LineHeight: 1.08, LetterSpacing: -1.2, TextAlign: "right", VerticalAlign: "middle", Color: northwardPaper})

	if err = b.layout(id, "No Spare Planet", "Earth Week at Northward.", "landscape", 1920, 1080, false, placements...); err != nil {
		return err
	}
	saved, err := b.svc.Layouts.Get(b.ctx, id)
	if err != nil {
		return err
	}
	saved.Draft.Canvas.BackgroundColor = northwardInk
	saved, err = b.svc.Layouts.SaveDraft(b.ctx, id, b.owner, saved.DraftRevision, saved.Draft)
	if err != nil {
		return fmt.Errorf("save layout background: %w", err)
	}
	if _, err = b.svc.Approvals.SubmitAndPublish(b.ctx, b.owner, ownerAuthority(), approvals.TypeLayout, id, saved.DraftRevision); err != nil {
		return fmt.Errorf("publish layout: %w", err)
	}
	return nil
}
