package layouts

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"
)

func validTestDocument() Document {
	return Document{
		SchemaVersion: 2,
		Canvas:        Canvas{Width: 1920, Height: 1080, Orientation: "landscape", BackgroundColor: "#101820", SafeAreaPercent: 5},
		Placements: []Placement{{
			ID: uuid.New(), Type: "primitive", Name: "Heading", X: 80, Y: 80, Width: 900, Height: 180,
			Layer: 1, Opacity: 1, Visible: true, Primitive: &Primitive{Kind: "text", Text: "Welcome", FontFamily: "Inter", FontSize: 72, FontWeight: 700, Color: "#FFFFFF"},
		}},
	}
}

func TestValidateDocumentRestrictsAppPlacementOverrides(t *testing.T) {
	document := validTestDocument()
	appID := uuid.New()
	document.Placements = []Placement{{ID: uuid.New(), Type: "widget", Name: "Clock", X: 0, Y: 0, Width: 400, Height: 200, Layer: 1, Opacity: 1, Visible: true, WidgetID: &appID, Overrides: json.RawMessage(`{"fit":"contain","alignment":"center"}`)}}
	if err := ValidateDocument(document); err != nil {
		t.Fatal(err)
	}
	document.Placements[0].Overrides = json.RawMessage(`{"javascript":"alert(1)"}`)
	if err := ValidateDocument(document); err == nil {
		t.Fatal("unsupported App override was accepted")
	}
}

func TestValidateDocumentAcceptsRendererNeutralPrimitive(t *testing.T) {
	if err := ValidateDocument(validTestDocument()); err != nil {
		t.Fatal(err)
	}
}

func TestValidateDocumentRejectsBespokeOrEscapingPlacement(t *testing.T) {
	document := validTestDocument()
	document.Placements[0].Type = "clock"
	if err := ValidateDocument(document); err == nil {
		t.Fatal("bespoke clock placement was accepted")
	}
	document = validTestDocument()
	document.Placements[0].X = 1900
	if err := ValidateDocument(document); err == nil {
		t.Fatal("placement outside canvas was accepted")
	}
}

func TestDependenciesAreTypedAndDeduplicated(t *testing.T) {
	document := validTestDocument()
	appID, assetID := uuid.New(), uuid.New()
	document.Placements = append(document.Placements,
		Placement{ID: uuid.New(), Type: "widget", Name: "Clock", X: 0, Y: 0, Width: 200, Height: 100, Opacity: 1, Visible: true, WidgetID: &appID},
		Placement{ID: uuid.New(), Type: "widget", Name: "Clock copy", X: 200, Y: 0, Width: 200, Height: 100, Opacity: 1, Visible: true, WidgetID: &appID},
		Placement{ID: uuid.New(), Type: "asset", Name: "Logo", X: 0, Y: 200, Width: 200, Height: 100, Opacity: 1, Visible: true, AssetID: &assetID},
	)
	dependencies := Dependencies(document)
	if len(dependencies) != 2 || dependencies[0].Type != "widget" || dependencies[1].Type != "asset" {
		t.Fatalf("dependencies=%#v", dependencies)
	}
}

// An absent angle points downward, so saving must keep an explicit zero.
func TestGradientKeepsZeroAngle(t *testing.T) {
	for _, source := range []string{
		`{"type":"linear","color":"#112233","angle":0}`,
		`{"type":"linear","color":"#112233"}`,
	} {
		var gradient Gradient
		if err := json.Unmarshal([]byte(source), &gradient); err != nil {
			t.Fatal(err)
		}
		saved, err := json.Marshal(gradient)
		if err != nil {
			t.Fatal(err)
		}
		if string(saved) != source {
			t.Fatalf("saved %s as %s", source, saved)
		}
	}
}

func TestValidateDocumentEffects(t *testing.T) {
	angle := 90.0
	gradient := &Gradient{Type: "linear", Color: "#112233", Angle: &angle}
	asset, playlist, widget := uuid.New(), uuid.New(), uuid.New()
	media := func(p *Placement) { p.Type, p.Primitive, p.AssetID = "asset", nil, &asset }
	for name, test := range map[string]struct {
		change func(*Document, *Placement)
		valid  bool
	}{
		"styled text": {func(d *Document, p *Placement) {
			d.Canvas.BackgroundGradient = &Gradient{Type: "radial", Color: "#11223344"}
			p.Primitive.Italic, p.Primitive.BackgroundGradient, p.Rotation = true, gradient, -12.5
			p.Shadow = &Shadow{Color: "#00000080", X: 4, Y: -8, Blur: 24}
			p.Entrance = &Entrance{Effect: "words", DurationMS: 600, DelayMS: 200}
		}, true},
		"gradient shape": {func(_ *Document, p *Placement) {
			p.Primitive = &Primitive{Kind: "rectangle", FillColor: "#FFFFFF", FillGradient: gradient}
		}, true},
		"cropped media": {func(_ *Document, p *Placement) {
			media(p)
			p.Playback = &Playback{Fit: "cover", Crop: &Crop{X: 0, Y: 1, Zoom: 2.5}}
		}, true},
		"crop without cover": {func(_ *Document, p *Placement) {
			media(p)
			p.Playback = &Playback{Fit: "contain", Crop: &Crop{X: 0.5, Y: 0.5, Zoom: 1}}
		}, false},
		"crop outside the picture": {func(_ *Document, p *Placement) {
			media(p)
			p.Playback = &Playback{Fit: "cover", Crop: &Crop{X: 1.1, Y: 0.5, Zoom: 1}}
		}, false},
		"crop zoom": {func(_ *Document, p *Placement) {
			media(p)
			p.Playback = &Playback{Fit: "cover", Crop: &Crop{X: 0.5, Y: 0.5}}
		}, false},
		"cropped playlist zone": {func(_ *Document, p *Placement) {
			p.Type, p.Primitive, p.PlaylistID = "playlistZone", nil, &playlist
			p.Playback = &Playback{Fit: "cover", Crop: &Crop{X: 0.5, Y: 0.5, Zoom: 1}}
		}, false},
		"rotated media": {func(_ *Document, p *Placement) { media(p); p.Rotation = 180 }, true},
		"widget entrance": {func(_ *Document, p *Placement) {
			p.Type, p.Primitive, p.WidgetID = "widget", nil, &widget
			p.Entrance = &Entrance{Effect: "zoom", DurationMS: 600}
		}, true},
		"text up the side":      {func(_ *Document, p *Placement) { p.X, p.Rotation = -350, 90 }, true},
		"turned off the canvas": {func(_ *Document, p *Placement) { p.X, p.Rotation = -451, 90 }, false},
		"rotated widget": {func(_ *Document, p *Placement) {
			p.Type, p.Primitive, p.WidgetID, p.Rotation = "widget", nil, &widget, 5
		}, false},
		"rotation too large": {func(_ *Document, p *Placement) { p.Rotation = 181 }, false},
		"rotated group":      {func(_ *Document, p *Placement) { p.Primitive, p.Rotation = &Primitive{Kind: "group"}, 5 }, false},
		"group shadow": {func(_ *Document, p *Placement) {
			p.Primitive, p.Shadow = &Primitive{Kind: "group"}, &Shadow{Color: "#000000"}
		}, false},
		"shadow color":       {func(_ *Document, p *Placement) { p.Shadow = &Shadow{Color: "black"} }, false},
		"shadow blur":        {func(_ *Document, p *Placement) { p.Shadow = &Shadow{Color: "#000000", Blur: 201} }, false},
		"media word by word": {func(_ *Document, p *Placement) { media(p); p.Entrance = &Entrance{Effect: "words", DurationMS: 600} }, false},
		"unknown effect":     {func(_ *Document, p *Placement) { p.Entrance = &Entrance{Effect: "spin", DurationMS: 600} }, false},
		"no duration":        {func(_ *Document, p *Placement) { p.Entrance = &Entrance{Effect: "fade"} }, false},
		"long delay": {func(_ *Document, p *Placement) {
			p.Entrance = &Entrance{Effect: "fade", DurationMS: 600, DelayMS: 15001}
		}, false},
		"zone entrance": {func(_ *Document, p *Placement) {
			p.Type, p.Primitive, p.PlaylistID = "playlistZone", nil, &playlist
			p.Entrance = &Entrance{Effect: "fade", DurationMS: 600}
		}, false},
		"text fill gradient": {func(_ *Document, p *Placement) { p.Primitive.FillGradient = gradient }, false},
		"italic shape":       {func(_ *Document, p *Placement) { p.Primitive = &Primitive{Kind: "circle", Italic: true} }, false},
		"gradient type": {func(d *Document, _ *Placement) {
			d.Canvas.BackgroundGradient = &Gradient{Type: "conic", Color: "#112233"}
		}, false},
		"gradient color": {func(_ *Document, p *Placement) {
			p.Primitive.BackgroundGradient = &Gradient{Type: "linear", Color: "url(x)"}
		}, false},
	} {
		t.Run(name, func(t *testing.T) {
			document := validTestDocument()
			test.change(&document, &document.Placements[0])
			if err := ValidateDocument(document); (err == nil) != test.valid {
				t.Fatalf("valid=%v, err=%v", test.valid, err)
			}
		})
	}
}
