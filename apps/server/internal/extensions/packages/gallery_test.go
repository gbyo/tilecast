package packages

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// galleryWebP is a real gallery image from this repository.
func galleryWebP(t *testing.T) []byte {
	t.Helper()
	raw, err := os.ReadFile("../../../../../widgets/clock/gallery/preview.webp")
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func widgetDirWithImage(t *testing.T, body []byte) string {
	t.Helper()
	dir := t.TempDir()
	path := filepath.Join(dir, WidgetGalleryRel)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, body, 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestReadWidgetGalleryImage(t *testing.T) {
	raw := galleryWebP(t)
	image, err := ReadWidgetGalleryImage(widgetDirWithImage(t, raw))
	if err != nil {
		t.Fatal(err)
	}
	if string(image.Body) != string(raw) || max(image.Width, image.Height) != 960 {
		t.Fatalf("image = %d bytes, %d × %d", len(image.Body), image.Width, image.Height)
	}
	if _, err := ReadWidgetGalleryImage(t.TempDir()); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("a contribution without an image = %v, want ErrNotExist", err)
	}
}

func TestReadWidgetGalleryImageRefusesUnusableFiles(t *testing.T) {
	raw := galleryWebP(t)
	// A lossy frame header with a 1 × 1 image.
	tiny := append([]byte("RIFF\x16\x00\x00\x00WEBPVP8 \x0a\x00\x00\x00"), 0x10, 0x00, 0x00, 0x9d, 0x01, 0x2a, 0x01, 0x00, 0x01, 0x00)
	for name, test := range map[string]struct {
		body []byte
		want string
	}{
		"empty":         {nil, "not a still WebP"},
		"markup":        {[]byte("<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>"), "not a still WebP"},
		"another image": {[]byte("\x89PNG\r\n\x1a\n" + strings.Repeat("\x00", 64)), "not a still WebP"},
		"truncated":     {raw[:len(raw)/2], "not a still WebP"},
		"too small":     {tiny, "each side must be"},
		"too many bytes": {append(append([]byte{}, raw...), make([]byte, MaxWidgetGalleryBytes)...),
			"exceeds"},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := ReadWidgetGalleryImage(widgetDirWithImage(t, test.body))
			if err == nil || !strings.Contains(err.Error(), test.want) {
				t.Fatalf("err = %v, want %q", err, test.want)
			}
		})
	}
}

func TestReadWidgetGalleryImageStaysInTheContribution(t *testing.T) {
	outside := widgetDirWithImage(t, galleryWebP(t))
	// The file itself is a link out of the contribution.
	linkedFile := t.TempDir()
	if err := os.Mkdir(filepath.Join(linkedFile, "gallery"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(outside, WidgetGalleryRel), filepath.Join(linkedFile, WidgetGalleryRel)); err != nil {
		t.Skip("links are unavailable:", err)
	}
	// Its directory is a link out of the contribution.
	linkedDir := t.TempDir()
	if err := os.Symlink(filepath.Join(outside, "gallery"), filepath.Join(linkedDir, "gallery")); err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{linkedFile, linkedDir} {
		if _, err := ReadWidgetGalleryImage(dir); err == nil || errors.Is(err, fs.ErrNotExist) {
			t.Fatalf("err = %v, want a refusal", err)
		}
	}
}
