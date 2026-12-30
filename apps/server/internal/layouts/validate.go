package layouts

import (
	"bytes"
	"encoding/json"
	"math"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/invalid"
)

var (
	colorPattern = regexp.MustCompile(`^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$`)
	fieldPattern = regexp.MustCompile(`^[A-Za-z0-9_]{1,80}$`)

	entranceEffects = map[string]bool{
		"fade": true, "slide-up": true, "slide-down": true, "slide-left": true,
		"slide-right": true, "zoom": true, "wipe": true, "words": true,
	}
)

func ValidateDocument(document Document) error {
	if document.SchemaVersion != 2 {
		return invalid.New("layout schemaVersion must be 2")
	}
	canvas := document.Canvas
	if canvas.Width < 320 || canvas.Width > 7680 || canvas.Height < 320 || canvas.Height > 7680 {
		return invalid.New("layout canvas dimensions must be between 320 and 7680 pixels")
	}
	if canvas.Orientation != "landscape" && canvas.Orientation != "portrait" && canvas.Orientation != "custom" {
		return invalid.New("layout canvas orientation is invalid")
	}
	if canvas.Orientation == "landscape" && canvas.Width <= canvas.Height {
		return invalid.New("landscape layouts must be wider than they are tall")
	}
	if canvas.Orientation == "portrait" && canvas.Height <= canvas.Width {
		return invalid.New("portrait layouts must be taller than they are wide")
	}
	if !validColor(canvas.BackgroundColor) {
		return invalid.New("layout background color is invalid")
	}
	if !finite(canvas.SafeAreaPercent) || canvas.SafeAreaPercent < 0 || canvas.SafeAreaPercent > 20 {
		return invalid.New("layout safe area must be between 0 and 20 percent")
	}
	if canvas.BackgroundVariantID != nil && canvas.BackgroundAssetID == nil {
		return invalid.New("layout backgroundVariantId requires backgroundAssetId")
	}
	if err := validateGradient(canvas.BackgroundGradient); err != nil {
		return err
	}
	if err := validateDocumentInteraction(document.Interaction); err != nil {
		return err
	}
	if len(document.Placements) > 200 {
		return invalid.New("layouts may contain at most 200 placements")
	}
	ids := make(map[uuid.UUID]bool, len(document.Placements))
	groups := map[uuid.UUID]bool{}
	for index, placement := range document.Placements {
		if placement.ID == uuid.Nil || ids[placement.ID] {
			return invalid.Errorf("layout placement %d has a missing or duplicate id", index+1)
		}
		ids[placement.ID] = true
		if placement.Primitive != nil && placement.Primitive.Kind == "group" {
			groups[placement.ID] = true
		}
		if err := validatePlacement(placement, canvas); err != nil {
			return invalid.Errorf("layout placement %d: %w", index+1, err)
		}
	}
	for _, placement := range document.Placements {
		if placement.GroupID != nil && (!groups[*placement.GroupID] || *placement.GroupID == placement.ID) {
			return invalid.New("layout placement references an invalid group")
		}
	}
	return validateRecordMembers(document)
}

func validatePlacement(p Placement, canvas Canvas) error {
	if p.Type != "widget" && p.Type != "asset" && p.Type != "playlistZone" && p.Type != "primitive" {
		return invalid.New("type is invalid")
	}
	if name := strings.TrimSpace(p.Name); name == "" || utf8.RuneCountInString(name) > 120 {
		return invalid.New("name must be between 1 and 120 characters")
	}
	if !insideCanvas(p, canvas) {
		return invalid.New("bounds must fit inside the canvas")
	}
	if p.Layer < 0 || p.Layer > 999 || !finite(p.Opacity) || p.Opacity < 0 || p.Opacity > 1 {
		return invalid.New("layer or opacity is invalid")
	}
	if len(p.Overrides) > 4096 || (len(p.Overrides) > 0 && !json.Valid(p.Overrides)) {
		return invalid.New("presentation overrides are invalid")
	}
	if p.Type == "widget" && len(p.Overrides) > 0 {
		var overrides struct {
			Fit                string `json:"fit"`
			Alignment          string `json:"alignment"`
			ForegroundColor    string `json:"foregroundColor"`
			BackgroundColor    string `json:"backgroundColor"`
			FallbackVisibility string `json:"fallbackVisibility"`
			Muted              *bool  `json:"muted"`
		}
		decoder := json.NewDecoder(bytes.NewReader(p.Overrides))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&overrides); err != nil {
			return invalid.New("Widget placement contains unsupported overrides")
		}
		if overrides.Fit != "" && overrides.Fit != "contain" && overrides.Fit != "cover" && overrides.Fit != "stretch" {
			return invalid.New("Widget placement fit override is invalid")
		}
		if overrides.Alignment != "" && overrides.Alignment != "left" && overrides.Alignment != "center" && overrides.Alignment != "right" {
			return invalid.New("Widget placement alignment override is invalid")
		}
		if overrides.ForegroundColor != "" && !validColor(overrides.ForegroundColor) || overrides.BackgroundColor != "" && !validColor(overrides.BackgroundColor) {
			return invalid.New("Widget placement color override is invalid")
		}
		if overrides.FallbackVisibility != "" && overrides.FallbackVisibility != "show" && overrides.FallbackVisibility != "hide" {
			return invalid.New("Widget placement fallback override is invalid")
		}
	}
	if p.VariantID != nil && (p.Type != "asset" || p.AssetID == nil) {
		return invalid.New("variantId is only valid for asset placements")
	}
	references := 0
	if p.WidgetID != nil {
		references++
	}
	if p.AssetID != nil {
		references++
	}
	if p.PlaylistID != nil {
		references++
	}
	if p.Primitive != nil {
		references++
	}
	if references != 1 {
		return invalid.New("must contain exactly one typed reference")
	}
	switch p.Type {
	case "widget":
		if p.WidgetID == nil {
			return invalid.New("Widget placement requires widgetId")
		}
	case "asset":
		if p.AssetID == nil {
			return invalid.New("asset placement requires assetId")
		}
	case "playlistZone":
		if p.PlaylistID == nil {
			return invalid.New("playlist zone requires playlistId")
		}
	case "primitive":
		if p.Primitive == nil {
			return invalid.New("primitive placement requires primitive")
		}
		if err := validatePrimitive(*p.Primitive); err != nil {
			return err
		}
	}
	if p.Playback != nil {
		if p.Playback.Fit != "" && p.Playback.Fit != "contain" && p.Playback.Fit != "cover" && p.Playback.Fit != "stretch" {
			return invalid.New("playback fit is invalid")
		}
		if p.Playback.Fallback != "" && p.Playback.Fallback != "hide" && p.Playback.Fallback != "background" && p.Playback.Fallback != "previous" {
			return invalid.New("playback fallback is invalid")
		}
		if !finite(p.Playback.CornerRadius) || p.Playback.CornerRadius < 0 || p.Playback.CornerRadius > 1000 {
			return invalid.New("playback corner radius is invalid")
		}
		if crop := p.Playback.Crop; crop != nil {
			if p.Type != "asset" || p.Playback.Fit != "cover" {
				return invalid.New("a crop requires media with the fit cover")
			}
			if !within(crop.X, 0, 1) || !within(crop.Y, 0, 1) || !within(crop.Zoom, 1, 10) {
				return invalid.New("playback crop is invalid")
			}
		}
	}
	if err := validatePlacementEffects(p); err != nil {
		return err
	}
	if err := validatePlacementInteraction(p.Interaction); err != nil {
		return err
	}
	return validateWidgetInput(p)
}

// insideCanvas accepts a box that lies in the canvas. The stored box of a
// rotated placement can lie partly outside it, as text that runs up a side
// does, so its center must be in the canvas instead.
func insideCanvas(p Placement, canvas Canvas) bool {
	width, height := float64(canvas.Width), float64(canvas.Height)
	if !finite(p.X) || !finite(p.Y) || !finite(p.Width) || !finite(p.Height) || p.Width <= 0 || p.Height <= 0 {
		return false
	}
	if p.Rotation != 0 {
		side := max(width, height) + 0.001
		return p.Width <= side && p.Height <= side && within(p.X+p.Width/2, 0, width) && within(p.Y+p.Height/2, 0, height)
	}
	return p.X >= 0 && p.Y >= 0 && p.X+p.Width <= width+0.001 && p.Y+p.Height <= height+0.001
}

// validatePlacementEffects checks the rotation, shadow and entrance. A group
// has no picture of its own, so each of its members carries these. Widgets and
// playlist zones cannot turn: a host can draw their web content in a separate
// view that stays upright.
func validatePlacementEffects(p Placement) error {
	group := p.Primitive != nil && p.Primitive.Kind == "group"
	if p.Rotation != 0 {
		if !finite(p.Rotation) || p.Rotation < -180 || p.Rotation > 180 {
			return invalid.New("rotation must be between -180 and 180 degrees")
		}
		if group || (p.Type != "primitive" && p.Type != "asset") {
			return invalid.New("only text, shapes and media may be rotated")
		}
	}
	if shadow := p.Shadow; shadow != nil {
		if group {
			return invalid.New("a group may not have a shadow")
		}
		if !validColor(shadow.Color) || !within(shadow.X, -200, 200) || !within(shadow.Y, -200, 200) || !within(shadow.Blur, 0, 200) {
			return invalid.New("shadow is invalid")
		}
	}
	if entrance := p.Entrance; entrance != nil {
		if group || p.Type == "playlistZone" {
			return invalid.New("groups and playlist zones may not have an entrance")
		}
		if !entranceEffects[entrance.Effect] {
			return invalid.New("entrance effect is invalid")
		}
		if entrance.Effect == "words" && (p.Primitive == nil || p.Primitive.Kind != "text") {
			return invalid.New("only text may enter word by word")
		}
		if entrance.DurationMS < 100 || entrance.DurationMS > 5000 || entrance.DelayMS < 0 || entrance.DelayMS > 15000 {
			return invalid.New("entrance timing is invalid")
		}
	}
	return nil
}

func validateGradient(gradient *Gradient) error {
	if gradient == nil {
		return nil
	}
	if (gradient.Type != "linear" && gradient.Type != "radial") || !validColor(gradient.Color) || (gradient.Angle != nil && !within(*gradient.Angle, 0, 360)) {
		return invalid.New("gradient is invalid")
	}
	return nil
}

func validatePrimitive(p Primitive) error {
	if p.Kind != "text" && p.Kind != "rectangle" && p.Kind != "circle" && p.Kind != "line" && p.Kind != "group" {
		return invalid.New("primitive kind is invalid")
	}
	if len(p.Text) > 4000 || len(p.FontFamily) > 40 {
		return invalid.New("primitive text is too long")
	}
	if p.FontID != nil && (p.Kind != "text" || *p.FontID == uuid.Nil) {
		return invalid.New("only text primitives may choose a library font")
	}
	if p.Kind != "text" && (p.Italic || p.BackgroundGradient != nil) {
		return invalid.New("only text primitives may have italics or a background gradient")
	}
	if p.Kind != "rectangle" && p.Kind != "circle" && p.FillGradient != nil {
		return invalid.New("only rectangles and circles may have a fill gradient")
	}
	for _, gradient := range []*Gradient{p.BackgroundGradient, p.FillGradient} {
		if err := validateGradient(gradient); err != nil {
			return err
		}
	}
	if p.Kind == "text" {
		if p.FontFamily != "" && p.FontFamily != "Inter" && p.FontFamily != "Roboto" && p.FontFamily != "Source Sans 3" && p.FontFamily != "Noto Sans" {
			return invalid.New("text font is not bundled")
		}
		if p.FontSize != 0 && (!finite(p.FontSize) || p.FontSize < 8 || p.FontSize > 600) {
			return invalid.New("text font size is invalid")
		}
		if p.FontWeight != 0 && p.FontWeight != 400 && p.FontWeight != 500 && p.FontWeight != 600 && p.FontWeight != 700 && p.FontWeight != 800 {
			return invalid.New("text weight is invalid")
		}
	}
	for _, color := range []string{p.Color, p.BackgroundColor, p.BorderColor, p.FillColor, p.StrokeColor} {
		if color != "" && !validColor(color) {
			return invalid.New("primitive color is invalid")
		}
	}
	if p.Binding != nil {
		if len(p.Binding.Prefix) > 500 || len(p.Binding.Suffix) > 500 || len(p.Binding.FallbackText) > 500 {
			return invalid.New("structured binding text is too long")
		}
		if p.Binding.DataSourceID == uuid.Nil || !fieldPattern.MatchString(p.Binding.Field) {
			return invalid.New("structured binding is invalid")
		}
		if p.Binding.Format != "" && p.Binding.Format != "text" && p.Binding.Format != "auto" && p.Binding.Format != "date-short" && p.Binding.Format != "date-long" && p.Binding.Format != "number" && p.Binding.Format != "integer" && p.Binding.Format != "currency" {
			return invalid.New("structured binding format is invalid")
		}
	}
	return nil
}

func validColor(value string) bool { return colorPattern.MatchString(value) }
func finite(value float64) bool    { return !math.IsNaN(value) && !math.IsInf(value, 0) }
func within(value, minimum, maximum float64) bool {
	return finite(value) && value >= minimum && value <= maximum
}

// PlaybackDocument excludes hidden placements from Player projection and
// playback dependency checks without changing the stored revision.
func PlaybackDocument(document Document) Document {
	placements := make([]Placement, 0, len(document.Placements))
	for _, placement := range document.Placements {
		if placement.Visible {
			placements = append(placements, placement)
		}
	}
	document.Placements = placements
	return document
}

func Dependencies(document Document) []Dependency {
	seen := map[string]bool{}
	result := []Dependency{}
	add := func(kind string, id *uuid.UUID) {
		if id == nil || *id == uuid.Nil {
			return
		}
		key := kind + ":" + id.String()
		if !seen[key] {
			seen[key] = true
			result = append(result, Dependency{Type: kind, ID: *id})
		}
	}
	add("asset", document.Canvas.BackgroundAssetID)
	if document.Interaction != nil && document.Interaction.Record != nil {
		add("data_source", &document.Interaction.Record.DataSourceID)
	}
	for _, placement := range document.Placements {
		add("widget", placement.WidgetID)
		add("asset", placement.AssetID)
		add("playlist", placement.PlaylistID)
		if placement.Primitive != nil && placement.Primitive.Binding != nil {
			id := placement.Primitive.Binding.DataSourceID
			add("data_source", &id)
		}
		if placement.Primitive != nil {
			add("font", placement.Primitive.FontID)
		}
	}
	return result
}
