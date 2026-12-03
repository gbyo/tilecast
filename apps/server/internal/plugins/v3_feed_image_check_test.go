package plugins

import (
	"bytes"
	"image"
	"image/color"
	"image/gif"
	"runtime"
	"testing"
)

// manyFrameGIF is a GIF whose frames are tiny when compressed and large when
// decoded: it repeats the one frame of a canvas that fits the pixel limit.
func manyFrameGIF(t *testing.T, side, frames int) []byte {
	t.Helper()
	palette := color.Palette{color.Black, color.White}
	var single bytes.Buffer
	if err := gif.Encode(&single, image.NewPaletted(image.Rect(0, 0, side, side), palette), &gif.Options{NumColors: 2}); err != nil {
		t.Fatal(err)
	}
	data := single.Bytes()
	if data[len(data)-1] != 0x3B {
		t.Fatal("a GIF ends with a trailer")
	}
	header := 13 + 3*(1<<((data[10]&0x07)+1))
	if data[header] != 0x2C {
		t.Fatalf("byte %d is not an image descriptor: %#x", header, data[header])
	}
	frame := data[header : len(data)-1]
	var out bytes.Buffer
	out.Write(data[:header])
	for i := 0; i < frames; i++ {
		out.Write(frame)
	}
	out.WriteByte(0x3B)
	return out.Bytes()
}

func TestCheckFeedImageDoesNotDecodeEveryGIFFrame(t *testing.T) {
	data := manyFrameGIF(t, 6000, 10)
	if len(data) > feedImageMaxBytes {
		t.Fatalf("the test image is %d bytes", len(data))
	}
	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	code, retry := checkFeedImage(data)
	runtime.ReadMemStats(&after)
	if code != "" || retry {
		t.Fatalf("checkFeedImage = %q %v", code, retry)
	}
	// Decoding the ten frames would allocate 360 MB.
	if allocated := after.TotalAlloc - before.TotalAlloc; allocated > 64<<20 {
		t.Fatalf("checking the image allocated %d bytes", allocated)
	}
}
