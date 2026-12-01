package demo

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	_ "image/png"
	"math"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/layouts"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
	xdraw "golang.org/x/image/draw"
	"golang.org/x/image/font"
	"golang.org/x/image/font/opentype"
	"golang.org/x/image/math/fixed"
	_ "golang.org/x/image/webp"
)

// Simulated players have no rendering surface. For previews and Watch Live
// they compose what is on screen from the same manifest and media a Player
// downloads: images by their fit mode, and a Layout's placements in layer
// order. Widgets and websites are not composed; the showcase assigns none.
// Every frame carries a small "Demo simulation" label, so a capture can
// never be mistaken for a photograph of a physical display.

const (
	frameWidth  = 960
	frameHeight = 540
	// maxCachedImage bounds a decoded image's width; previews never need more.
	maxCachedImage = 1280
)

// mediaFetcher downloads a manifest path with the player's credential.
type mediaFetcher func(ctx context.Context, path string) ([]byte, error)

// frameComposer caches decoded media and library fonts across players.
type frameComposer struct {
	mu     sync.Mutex
	images map[uuid.UUID]image.Image
	fonts  map[uuid.UUID]*opentype.Font
}

func newFrameComposer() *frameComposer {
	return &frameComposer{images: map[uuid.UUID]image.Image{}, fonts: map[uuid.UUID]*opentype.Font{}}
}

// composition identifies everything a frame shows, so an unchanged screen
// reuses its frame.
func compositionKey(manifest *playlists.Manifest, playing nowPlaying, now time.Time) string {
	key := playing.key()
	if playing.LayoutID != nil && manifest != nil {
		if layout := manifestLayout(manifest, *playing.LayoutID); layout != nil {
			key += "/rev/" + strconv.FormatInt(layout.Revision, 10)
			for _, placement := range layout.Document.Placements {
				if item := zoneItem(manifest, placement, now); item != nil {
					key += "/z/" + item.ID.String()
				}
			}
		}
	}
	return key
}

// compose draws what the screen shows at now.
func (c *frameComposer) compose(ctx context.Context, fetch mediaFetcher, manifest *playlists.Manifest, playing nowPlaying, now time.Time) *image.RGBA {
	_ = loadFonts()
	frame := image.NewRGBA(image.Rect(0, 0, frameWidth, frameHeight))
	fill(frame, frame.Bounds(), color.RGBA{A: 255})
	switch {
	case manifest == nil || playing.empty():
	case playing.LayoutID != nil:
		if layout := manifestLayout(manifest, *playing.LayoutID); layout != nil {
			c.drawLayout(ctx, fetch, frame, frame.Bounds(), manifest, layout, now)
		}
	case playing.Item != nil:
		c.drawItem(ctx, fetch, frame, frame.Bounds(), manifest, *playing.Item)
	}
	c.drawLabel(frame)
	return frame
}

func (c *frameComposer) drawItem(ctx context.Context, fetch mediaFetcher, dst *image.RGBA, rect image.Rectangle, manifest *playlists.Manifest, item playlists.ManifestItem) {
	if item.LayoutID != nil {
		if layout := manifestLayout(manifest, *item.LayoutID); layout != nil {
			c.drawLayout(ctx, fetch, dst, rect, manifest, layout, time.Now())
		}
		return
	}
	if source := c.image(ctx, fetch, manifest, item.AssetID, item.VariantID); source != nil {
		drawFitted(dst, rect, source, item.FitMode, 1)
	}
}

func (c *frameComposer) drawLayout(ctx context.Context, fetch mediaFetcher, dst *image.RGBA, rect image.Rectangle, manifest *playlists.Manifest, layout *playlists.ManifestLayout, now time.Time) {
	canvas := layout.Document.Canvas
	if canvas.Width <= 0 || canvas.Height <= 0 {
		return
	}
	// The Player letterboxes a canvas whose aspect differs from the display.
	scale := math.Min(float64(rect.Dx())/float64(canvas.Width), float64(rect.Dy())/float64(canvas.Height))
	origin := image.Pt(rect.Min.X+int((float64(rect.Dx())-float64(canvas.Width)*scale)/2), rect.Min.Y+int((float64(rect.Dy())-float64(canvas.Height)*scale)/2))
	area := image.Rect(origin.X, origin.Y, origin.X+int(float64(canvas.Width)*scale), origin.Y+int(float64(canvas.Height)*scale))
	if background, ok := parseColor(canvas.BackgroundColor); ok {
		fill(dst, area, background)
	}
	placements := append([]layouts.Placement(nil), layout.Document.Placements...)
	sort.SliceStable(placements, func(i, j int) bool { return placements[i].Layer < placements[j].Layer })
	for _, placement := range placements {
		if !placement.Visible || placement.Opacity <= 0 {
			continue
		}
		box := image.Rect(
			origin.X+int(math.Round(placement.X*scale)), origin.Y+int(math.Round(placement.Y*scale)),
			origin.X+int(math.Round((placement.X+placement.Width)*scale)), origin.Y+int(math.Round((placement.Y+placement.Height)*scale)),
		).Intersect(area)
		if box.Empty() {
			continue
		}
		opacity := math.Min(placement.Opacity, 1)
		switch placement.Type {
		case "asset":
			if placement.AssetID == nil {
				continue
			}
			fit := "contain"
			if placement.Playback != nil && placement.Playback.Fit != "" {
				fit = placement.Playback.Fit
			}
			if source := c.image(ctx, fetch, manifest, *placement.AssetID, placement.VariantID); source != nil {
				drawFitted(dst, box, source, fit, opacity)
			}
		case "playlistZone":
			if item := zoneItem(manifest, placement, now); item != nil {
				c.drawItem(ctx, fetch, dst, box, manifest, *item)
			}
		case "primitive":
			if placement.Primitive != nil {
				c.drawPrimitive(ctx, fetch, dst, box, scale, manifest, layout, *placement.Primitive, opacity)
			}
		}
	}
}

func (c *frameComposer) drawPrimitive(ctx context.Context, fetch mediaFetcher, dst *image.RGBA, box image.Rectangle, scale float64, manifest *playlists.Manifest, layout *playlists.ManifestLayout, primitive layouts.Primitive, opacity float64) {
	switch primitive.Kind {
	case "rectangle", "circle":
		if fillColor, ok := parseColor(primitive.FillColor); ok {
			fillColor.A = uint8(float64(fillColor.A) * opacity)
			if primitive.Kind == "circle" {
				fillEllipse(dst, box, fillColor)
			} else {
				blend(dst, box, fillColor)
			}
		}
	case "text":
		if background, ok := parseColor(primitive.BackgroundColor); ok {
			background.A = uint8(float64(background.A) * opacity)
			blend(dst, box, background)
		}
		c.drawText(ctx, fetch, dst, box, scale, manifest, layout, primitive, opacity)
	}
}

// drawText wraps words inside the box with the library face when the
// manifest carries it, or a Go face of the requested weight.
func (c *frameComposer) drawText(ctx context.Context, fetch mediaFetcher, dst *image.RGBA, box image.Rectangle, scale float64, manifest *playlists.Manifest, layout *playlists.ManifestLayout, primitive layouts.Primitive, opacity float64) {
	if strings.TrimSpace(primitive.Text) == "" {
		return
	}
	size := primitive.FontSize
	if size <= 0 {
		size = 48
	}
	source := c.libraryFont(ctx, fetch, manifest, layout, primitive.FontID)
	if source == nil {
		source = normalFont
		if primitive.FontWeight >= 600 {
			source = boldFont
		}
	}
	if source == nil {
		return
	}
	face, err := opentype.NewFace(source, &opentype.FaceOptions{Size: math.Max(size*scale, 4), DPI: 72, Hinting: font.HintingNone})
	if err != nil {
		return
	}
	defer face.Close()
	textColor, ok := parseColor(primitive.Color)
	if !ok {
		textColor = color.RGBA{255, 255, 255, 255}
	}
	textColor.A = uint8(float64(textColor.A) * opacity)
	padding := int(primitive.Padding * scale)
	inner := box.Inset(padding)
	lines := wrapText(face, primitive.Text, inner.Dx())
	lineHeight := primitive.LineHeight
	if lineHeight <= 0 {
		lineHeight = 1.15
	}
	advance := int(math.Round(size * scale * lineHeight))
	metrics := face.Metrics()
	total := advance*(len(lines)-1) + metrics.Ascent.Ceil() + metrics.Descent.Ceil()
	y := inner.Min.Y
	switch primitive.VerticalAlign {
	case "middle":
		y += (inner.Dy() - total) / 2
	case "bottom":
		y += inner.Dy() - total
	}
	y += metrics.Ascent.Ceil()
	drawer := &font.Drawer{Dst: clipped{dst, box}, Src: image.NewUniform(textColor), Face: face}
	for _, line := range lines {
		width := drawer.MeasureString(line).Ceil()
		x := inner.Min.X
		switch primitive.TextAlign {
		case "center":
			x += (inner.Dx() - width) / 2
		case "right", "end":
			x += inner.Dx() - width
		}
		drawer.Dot = fixed.P(x, y)
		drawer.DrawString(line)
		y += advance
	}
}

// clipped keeps text inside its placement box.
type clipped struct {
	*image.RGBA
	clip image.Rectangle
}

func (c clipped) Set(x, y int, value color.Color) {
	if image.Pt(x, y).In(c.clip) {
		c.RGBA.Set(x, y, value)
	}
}

func wrapText(face font.Face, text string, width int) []string {
	lines := []string{}
	for _, paragraph := range strings.Split(text, "\n") {
		words := strings.Fields(paragraph)
		line := ""
		for _, word := range words {
			candidate := strings.TrimSpace(line + " " + word)
			if line != "" && font.MeasureString(face, candidate).Ceil() > width {
				lines = append(lines, line)
				line = word
				continue
			}
			line = candidate
		}
		lines = append(lines, line)
	}
	return lines
}

// libraryFont returns the first face of a library family in the manifest.
func (c *frameComposer) libraryFont(ctx context.Context, fetch mediaFetcher, manifest *playlists.Manifest, layout *playlists.ManifestLayout, id *uuid.UUID) *opentype.Font {
	if id == nil {
		return nil
	}
	for _, family := range layout.Fonts {
		if family.ID != *id || len(family.Faces) == 0 {
			continue
		}
		face := family.Faces[0]
		c.mu.Lock()
		cached, ok := c.fonts[face.VariantID]
		c.mu.Unlock()
		if ok {
			return cached
		}
		var parsed *opentype.Font
		if asset := manifestAsset(manifest, face.AssetID, &face.VariantID); asset != nil {
			if data, err := fetch(ctx, asset.DownloadPath); err == nil {
				parsed, _ = opentype.Parse(data)
			}
		}
		c.mu.Lock()
		c.fonts[face.VariantID] = parsed
		c.mu.Unlock()
		return parsed
	}
	return nil
}

func manifestAsset(manifest *playlists.Manifest, assetID uuid.UUID, variantID *uuid.UUID) *playlists.ManifestAsset {
	var fallback *playlists.ManifestAsset
	for index := range manifest.Assets {
		asset := &manifest.Assets[index]
		if asset.AssetID != assetID {
			continue
		}
		if variantID != nil && asset.VariantID == *variantID {
			return asset
		}
		if fallback == nil {
			fallback = asset
		}
	}
	return fallback
}

// image downloads, decodes, and caches one image variant.
func (c *frameComposer) image(ctx context.Context, fetch mediaFetcher, manifest *playlists.Manifest, assetID uuid.UUID, variantID *uuid.UUID) image.Image {
	asset := manifestAsset(manifest, assetID, variantID)
	if asset == nil || !strings.HasPrefix(asset.MIMEType, "image/") {
		return nil
	}
	c.mu.Lock()
	cached, ok := c.images[asset.VariantID]
	c.mu.Unlock()
	if ok {
		return cached
	}
	data, err := fetch(ctx, asset.DownloadPath)
	if err != nil {
		return nil
	}
	decoded, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil
	}
	if bounds := decoded.Bounds(); bounds.Dx() > maxCachedImage {
		height := bounds.Dy() * maxCachedImage / bounds.Dx()
		scaled := image.NewRGBA(image.Rect(0, 0, maxCachedImage, height))
		xdraw.CatmullRom.Scale(scaled, scaled.Bounds(), decoded, bounds, xdraw.Src, nil)
		decoded = scaled
	}
	c.mu.Lock()
	c.images[asset.VariantID] = decoded
	c.mu.Unlock()
	return decoded
}

// drawFitted scales source into box: cover crops, contain letterboxes, and
// anything else stretches.
func drawFitted(dst *image.RGBA, box image.Rectangle, source image.Image, fit string, opacity float64) {
	bounds := source.Bounds()
	target, crop := box, bounds
	sw, sh := float64(bounds.Dx()), float64(bounds.Dy())
	bw, bh := float64(box.Dx()), float64(box.Dy())
	switch fit {
	case "cover", "":
		if sw/sh > bw/bh {
			width := int(sh * bw / bh)
			crop = image.Rect(bounds.Min.X+(bounds.Dx()-width)/2, bounds.Min.Y, bounds.Min.X+(bounds.Dx()-width)/2+width, bounds.Max.Y)
		} else {
			height := int(sw * bh / bw)
			crop = image.Rect(bounds.Min.X, bounds.Min.Y+(bounds.Dy()-height)/2, bounds.Max.X, bounds.Min.Y+(bounds.Dy()-height)/2+height)
		}
	case "contain":
		scale := math.Min(bw/sw, bh/sh)
		width, height := int(sw*scale), int(sh*scale)
		target = image.Rect(box.Min.X+(box.Dx()-width)/2, box.Min.Y+(box.Dy()-height)/2, box.Min.X+(box.Dx()-width)/2+width, box.Min.Y+(box.Dy()-height)/2+height)
	}
	if opacity >= 1 {
		xdraw.CatmullRom.Scale(dst, target, source, crop, xdraw.Over, nil)
		return
	}
	layer := image.NewRGBA(target)
	xdraw.CatmullRom.Scale(layer, target, source, crop, xdraw.Src, nil)
	xdraw.DrawMask(dst, target, layer, target.Min, image.NewUniform(color.Alpha{A: uint8(255 * opacity)}), image.Point{}, xdraw.Over)
}

func fill(dst *image.RGBA, rect image.Rectangle, value color.RGBA) {
	xdraw.Draw(dst, rect, image.NewUniform(value), image.Point{}, xdraw.Src)
}

func blend(dst *image.RGBA, rect image.Rectangle, value color.RGBA) {
	xdraw.Draw(dst, rect, image.NewUniform(premultiply(value)), image.Point{}, xdraw.Over)
}

func fillEllipse(dst *image.RGBA, rect image.Rectangle, value color.RGBA) {
	cx, cy := float64(rect.Min.X+rect.Max.X)/2, float64(rect.Min.Y+rect.Max.Y)/2
	rx, ry := float64(rect.Dx())/2, float64(rect.Dy())/2
	source := image.NewUniform(premultiply(value))
	for y := rect.Min.Y; y < rect.Max.Y; y++ {
		for x := rect.Min.X; x < rect.Max.X; x++ {
			dx, dy := (float64(x)+0.5-cx)/rx, (float64(y)+0.5-cy)/ry
			if dx*dx+dy*dy <= 1 {
				xdraw.Draw(dst, image.Rect(x, y, x+1, y+1), source, image.Point{}, xdraw.Over)
			}
		}
	}
}

func premultiply(value color.RGBA) color.RGBA {
	alpha := uint32(value.A)
	return color.RGBA{R: uint8(uint32(value.R) * alpha / 255), G: uint8(uint32(value.G) * alpha / 255), B: uint8(uint32(value.B) * alpha / 255), A: value.A}
}

// parseColor reads #RGB, #RRGGBB, and #RRGGBBAA.
func parseColor(value string) (color.RGBA, bool) {
	value = strings.TrimPrefix(strings.TrimSpace(value), "#")
	if len(value) == 3 {
		value = string([]byte{value[0], value[0], value[1], value[1], value[2], value[2]})
	}
	if len(value) == 6 {
		value += "ff"
	}
	if len(value) != 8 {
		return color.RGBA{}, false
	}
	parsed, err := strconv.ParseUint(value, 16, 32)
	if err != nil {
		return color.RGBA{}, false
	}
	return color.RGBA{R: uint8(parsed >> 24), G: uint8(parsed >> 16), B: uint8(parsed >> 8), A: uint8(parsed)}, true
}

// drawLabel marks the frame as simulated in its lower-left corner.
func (c *frameComposer) drawLabel(dst *image.RGBA) {
	if normalFont == nil {
		return
	}
	face, err := opentype.NewFace(normalFont, &opentype.FaceOptions{Size: 11, DPI: 72, Hinting: font.HintingFull})
	if err != nil {
		return
	}
	defer face.Close()
	const text = "Demo simulation"
	width := font.MeasureString(face, text).Ceil()
	pill := image.Rect(10, frameHeight-28, 10+width+16, frameHeight-10)
	blend(dst, pill, color.RGBA{0, 0, 0, 140})
	drawer := &font.Drawer{Dst: dst, Src: image.NewUniform(color.RGBA{255, 255, 255, 220}), Face: face, Dot: fixed.P(pill.Min.X+8, pill.Max.Y-5)}
	drawer.DrawString(text)
}

// crossfade blends from into to; t runs from 0 to 1.
func crossfade(from, to *image.RGBA, t float64) *image.RGBA {
	out := image.NewRGBA(to.Bounds())
	weight := uint32(math.Round(math.Max(0, math.Min(1, t)) * 256))
	for index := range out.Pix {
		out.Pix[index] = uint8((uint32(from.Pix[index])*(256-weight) + uint32(to.Pix[index])*weight) >> 8)
	}
	return out
}

// encodeJPEG keeps a frame under limit bytes, lowering quality as needed.
func encodeJPEG(frame image.Image, limit int) ([]byte, error) {
	for _, quality := range []int{82, 72, 60, 48, 36} {
		var encoded bytes.Buffer
		if err := jpeg.Encode(&encoded, frame, &jpeg.Options{Quality: quality}); err != nil {
			return nil, err
		}
		if encoded.Len() <= limit {
			return encoded.Bytes(), nil
		}
	}
	return nil, fmt.Errorf("frame does not fit in %d bytes", limit)
}
