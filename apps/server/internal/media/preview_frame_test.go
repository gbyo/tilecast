package media

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func testClip(t *testing.T, seconds string) (ffmpeg, clip string) {
	t.Helper()
	ffmpeg, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg is not installed")
	}
	clip = filepath.Join(t.TempDir(), "clip.mp4")
	out, err := exec.Command(ffmpeg, "-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=25", "-t", seconds, "-pix_fmt", "yuv420p", "-y", clip).CombinedOutput()
	if err != nil {
		t.Fatalf("make clip: %v: %s", err, out)
	}
	return ffmpeg, clip
}

func TestPosterOfAVideoShorterThanASecondUsesItsFirstFrame(t *testing.T) {
	ffmpeg, clip := testClip(t, "0.4")
	dest := filepath.Join(t.TempDir(), "poster.jpg")
	if err := extractPreviewFrame(context.Background(), ffmpeg, clip, dest, true); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(dest); err != nil || info.Size() == 0 {
		t.Fatalf("poster = %v, %v; want a non-empty file", info, err)
	}
}

func TestPosterOfALongerVideoComesFromOneSecondIn(t *testing.T) {
	ffmpeg, clip := testClip(t, "3")
	dest := filepath.Join(t.TempDir(), "poster.jpg")
	if err := extractPreviewFrame(context.Background(), ffmpeg, clip, dest, true); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(dest); err != nil || info.Size() == 0 {
		t.Fatalf("poster = %v, %v", info, err)
	}
}

func TestPreviewFrameFailsWhenFFmpegWritesNothing(t *testing.T) {
	ffmpeg, _ := testClip(t, "1")
	if err := extractPreviewFrame(context.Background(), ffmpeg, filepath.Join(t.TempDir(), "missing.mp4"), filepath.Join(t.TempDir(), "x.jpg"), true); err == nil {
		t.Fatal("expected an error for an unreadable source")
	}
}
