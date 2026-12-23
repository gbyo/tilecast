package previews

import (
	"bytes"
	"fmt"
	"image"
	"image/jpeg"

	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp" // registers the WebP decoder for image.Decode
)

const (
	// MinThumbnailWidth and MaxThumbnailWidth bound the maxWidth a client may
	// ask for. A request at or above the stored width returns the stored
	// image unchanged.
	MinThumbnailWidth = 64
	MaxThumbnailWidth = MaxWidth
	thumbnailQuality  = 75
)

// Thumbnail returns the preview scaled down to at most maxWidth pixels wide,
// keeping its aspect ratio, as a JPEG. Small native clients such as a watch
// use it so they do not download and decode a full frame. An image that is
// already narrow enough is returned unchanged. The stored bytes come from a
// Player, so the encoded dimensions are checked before the frame is decoded.
func Thumbnail(source Image, maxWidth int) (Image, error) {
	if maxWidth < MinThumbnailWidth || maxWidth > MaxThumbnailWidth {
		return Image{}, fmt.Errorf("%w: maxWidth must be between %d and %d", ErrInvalidUpload, MinThumbnailWidth, MaxThumbnailWidth)
	}
	config, _, err := image.DecodeConfig(bytes.NewReader(source.Data))
	if err != nil {
		return Image{}, fmt.Errorf("read preview dimensions: %w", err)
	}
	if config.Width < 1 || config.Height < 1 || config.Width > MaxWidth || config.Height > MaxHeight {
		return Image{}, fmt.Errorf("preview dimensions %dx%d exceed %dx%d", config.Width, config.Height, MaxWidth, MaxHeight)
	}
	if config.Width <= maxWidth {
		return source, nil
	}
	decoded, _, err := image.Decode(bytes.NewReader(source.Data))
	if err != nil {
		return Image{}, fmt.Errorf("decode preview: %w", err)
	}
	height := max(1, (config.Height*maxWidth+config.Width/2)/config.Width)
	scaled := image.NewRGBA(image.Rect(0, 0, maxWidth, height))
	draw.ApproxBiLinear.Scale(scaled, scaled.Bounds(), decoded, decoded.Bounds(), draw.Src, nil)
	var out bytes.Buffer
	if err := jpeg.Encode(&out, scaled, &jpeg.Options{Quality: thumbnailQuality}); err != nil {
		return Image{}, fmt.Errorf("encode preview thumbnail: %w", err)
	}
	return Image{ContentType: "image/jpeg", Data: out.Bytes(), UpdatedAt: source.UpdatedAt}, nil
}
