package media

import (
	"bytes"
	"errors"
	"image"
)

// Bounds of an image the Server downloads from another site.
const (
	RemoteImageMaxBytes  = 8 << 20
	remoteImageMaxSide   = 8192
	remoteImageMaxPixels = 40_000_000
)

var (
	ErrRemoteImageInvalid  = errors.New("remote image is not a supported image")
	ErrRemoteImageTooLarge = errors.New("remote image is too large")
)

// CheckRemoteImage sniffs the bytes, never the Content-Type, and reads only the
// image header to bound the dimensions before anything decodes pixels.
// InspectImage decodes every frame of a GIF, and a few compressed kilobytes can
// stand for gigabytes of frames, so this boundary never calls it.
func CheckRemoteImage(data []byte) error {
	if len(data) == 0 {
		return ErrRemoteImageInvalid
	}
	if len(data) > RemoteImageMaxBytes {
		return ErrRemoteImageTooLarge
	}
	detected, err := DetectType(data[:min(len(data), 512)])
	if err != nil || detected.AssetType != "image" {
		return ErrRemoteImageInvalid
	}
	config, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return ErrRemoteImageInvalid
	}
	if config.Width > remoteImageMaxSide || config.Height > remoteImageMaxSide || config.Width*config.Height > remoteImageMaxPixels {
		return ErrRemoteImageTooLarge
	}
	return nil
}
