package previews

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	"testing"
	"time"
)

func testJPEG(t *testing.T, width, height int) Image {
	t.Helper()
	frame := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := range height {
		for x := range width {
			frame.Set(x, y, color.RGBA{R: uint8(x), G: uint8(y), B: 128, A: 255})
		}
	}
	var out bytes.Buffer
	if err := jpeg.Encode(&out, frame, nil); err != nil {
		t.Fatal(err)
	}
	return Image{ContentType: "image/jpeg", Data: out.Bytes(), UpdatedAt: time.Unix(1700000000, 0)}
}

func TestThumbnailScalesKeepingAspectRatio(t *testing.T) {
	source := testJPEG(t, 960, 540)
	thumbnail, err := Thumbnail(source, 320)
	if err != nil {
		t.Fatal(err)
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(thumbnail.Data))
	if err != nil {
		t.Fatal(err)
	}
	if format != "jpeg" || thumbnail.ContentType != "image/jpeg" || config.Width != 320 || config.Height != 180 {
		t.Fatalf("thumbnail = %s %dx%d (%s)", format, config.Width, config.Height, thumbnail.ContentType)
	}
	if len(thumbnail.Data) >= len(source.Data) || !thumbnail.UpdatedAt.Equal(source.UpdatedAt) {
		t.Fatalf("thumbnail size %d, source %d, updated %v", len(thumbnail.Data), len(source.Data), thumbnail.UpdatedAt)
	}
}

func TestThumbnailReturnsNarrowImagesUnchanged(t *testing.T) {
	source := testJPEG(t, 200, 100)
	thumbnail, err := Thumbnail(source, 320)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(thumbnail.Data, source.Data) {
		t.Fatal("a narrow image was re-encoded")
	}
}

func TestThumbnailRejectsOutOfRangeWidthsAndOversizedFrames(t *testing.T) {
	source := testJPEG(t, 200, 100)
	for _, width := range []int{0, MinThumbnailWidth - 1, MaxThumbnailWidth + 1} {
		if _, err := Thumbnail(source, width); !errors.Is(err, ErrInvalidUpload) {
			t.Fatalf("maxWidth %d: err = %v", width, err)
		}
	}
	if _, err := Thumbnail(testJPEG(t, MaxWidth+1, 10), 320); err == nil {
		t.Fatal("a frame wider than the stored limit was decoded")
	}
	if _, err := Thumbnail(Image{ContentType: "image/jpeg", Data: []byte("not an image")}, 320); err == nil {
		t.Fatal("garbage bytes were accepted")
	}
}
