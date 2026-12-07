package packages

import (
	"bytes"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"golang.org/x/image/webp"
)

const (
	// WidgetGalleryRel is the fixed path of the Widget gallery image inside
	// a Widget contribution directory. Like WidgetPayloadRel it is never
	// author-declared.
	WidgetGalleryRel = "gallery/preview.webp"
	// MaxWidgetGalleryBytes caps one Widget gallery image.
	MaxWidgetGalleryBytes = 256 << 10
	// MinWidgetGalleryEdge and MaxWidgetGalleryEdge bound each side of a
	// Widget gallery image in pixels.
	MinWidgetGalleryEdge = 64
	MaxWidgetGalleryEdge = 1920
)

// WidgetGalleryImage is the validated gallery image of one Widget
// contribution.
type WidgetGalleryImage struct {
	Body          []byte
	Width, Height int
}

// ReadWidgetGalleryImage reads the gallery image of the Widget contribution
// in widgetDir. It answers fs.ErrNotExist when the contribution ships none.
// An image is a still WebP that decodes completely within the size and
// dimension bounds; anything else is an error, so Studio never serves bytes
// the Server did not recognize.
func ReadWidgetGalleryImage(widgetDir string) (WidgetGalleryImage, error) {
	root, err := os.OpenRoot(widgetDir)
	if err != nil {
		return WidgetGalleryImage{}, err
	}
	defer root.Close()
	// Lstat first, so a link or a special file is never opened.
	info, err := root.Lstat(filepath.FromSlash(WidgetGalleryRel))
	if err != nil {
		return WidgetGalleryImage{}, err
	}
	if !info.Mode().IsRegular() {
		return WidgetGalleryImage{}, fmt.Errorf("%s is not a regular file", WidgetGalleryRel)
	}
	file, err := root.Open(filepath.FromSlash(WidgetGalleryRel))
	if err != nil {
		return WidgetGalleryImage{}, err
	}
	defer file.Close()
	body, err := io.ReadAll(io.LimitReader(file, MaxWidgetGalleryBytes+1))
	if err != nil {
		return WidgetGalleryImage{}, err
	}
	if len(body) > MaxWidgetGalleryBytes {
		return WidgetGalleryImage{}, fmt.Errorf("%s exceeds %d bytes", WidgetGalleryRel, MaxWidgetGalleryBytes)
	}
	// Dimensions bound the decode, so they are checked first.
	config, err := webp.DecodeConfig(bytes.NewReader(body))
	if err != nil {
		return WidgetGalleryImage{}, fmt.Errorf("%s is not a still WebP image", WidgetGalleryRel)
	}
	for _, edge := range []int{config.Width, config.Height} {
		if edge < MinWidgetGalleryEdge || edge > MaxWidgetGalleryEdge {
			return WidgetGalleryImage{}, fmt.Errorf("%s is %d × %d pixels; each side must be %d to %d", WidgetGalleryRel, config.Width, config.Height, MinWidgetGalleryEdge, MaxWidgetGalleryEdge)
		}
	}
	if _, err := webp.Decode(bytes.NewReader(body)); err != nil {
		return WidgetGalleryImage{}, fmt.Errorf("%s is not a still WebP image", WidgetGalleryRel)
	}
	return WidgetGalleryImage{Body: body, Width: config.Width, Height: config.Height}, nil
}
