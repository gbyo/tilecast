package deployment

import (
	"fmt"
	"maps"
	"strconv"
)

// TuningSettings is the bounded, non-secret subset of carried Server
// settings that Studio may change. It is deliberately not an environment map.
type TuningSettings struct {
	MediaWorkers        int64 `json:"mediaWorkers"`
	MaxUploadBytes      int64 `json:"maxUploadBytes"`
	MediaReservedBytes  int64 `json:"mediaReservedBytes"`
	UpdateRetentionDays int64 `json:"updateRetentionDays"`
	VideoMaxWidth       int64 `json:"videoMaxWidth"`
	VideoMaxHeight      int64 `json:"videoMaxHeight"`
	VideoMaxFrameRate   int64 `json:"videoMaxFrameRate"`
}

func (s TuningSettings) fields() map[string]int64 {
	return map[string]int64{
		"TILECAST_MEDIA_WORKERS":             s.MediaWorkers,
		"TILECAST_MAX_UPLOAD_BYTES":          s.MaxUploadBytes,
		"TILECAST_MEDIA_RESERVED_FREE_BYTES": s.MediaReservedBytes,
		"TILECAST_UPDATE_RETENTION_DAYS":     s.UpdateRetentionDays,
		"TILECAST_VIDEO_MAX_WIDTH":           s.VideoMaxWidth,
		"TILECAST_VIDEO_MAX_HEIGHT":          s.VideoMaxHeight,
		"TILECAST_VIDEO_MAX_FRAME_RATE":      s.VideoMaxFrameRate,
	}
}

func TuningVariables() []string {
	return []string{"TILECAST_MEDIA_WORKERS", "TILECAST_MAX_UPLOAD_BYTES", "TILECAST_MEDIA_RESERVED_FREE_BYTES", "TILECAST_UPDATE_RETENTION_DAYS",
		"TILECAST_VIDEO_MAX_WIDTH", "TILECAST_VIDEO_MAX_HEIGHT", "TILECAST_VIDEO_MAX_FRAME_RATE"}
}

// Tuning returns effective values, including defaults omitted by adoption.
func (d DesiredState) Tuning() (TuningSettings, error) {
	read := func(name string) int64 {
		setting, _ := LookupServerSetting(name)
		value := d.Settings[name]
		if value == "" {
			value = setting.Default
		}
		n, _ := strconv.ParseInt(value, 10, 64)
		return n
	}
	values := TuningSettings{
		MediaWorkers:        read("TILECAST_MEDIA_WORKERS"),
		MaxUploadBytes:      read("TILECAST_MAX_UPLOAD_BYTES"),
		MediaReservedBytes:  read("TILECAST_MEDIA_RESERVED_FREE_BYTES"),
		UpdateRetentionDays: read("TILECAST_UPDATE_RETENTION_DAYS"),
		VideoMaxWidth:       read("TILECAST_VIDEO_MAX_WIDTH"),
		VideoMaxHeight:      read("TILECAST_VIDEO_MAX_HEIGHT"),
		VideoMaxFrameRate:   read("TILECAST_VIDEO_MAX_FRAME_RATE"),
	}
	return values, values.Validate()
}

func (s TuningSettings) Validate() error {
	fields := s.fields()
	for _, name := range TuningVariables() {
		setting, _ := LookupServerSetting(name)
		if err := setting.Validate(strconv.FormatInt(fields[name], 10)); err != nil {
			return fmt.Errorf("%w: %v", ErrInvalid, err)
		}
	}
	return nil
}

// WithTuning preserves all other carried settings and removes overrides
// that equal the default. The previous desired state is never mutated.
func (d DesiredState) WithTuning(values TuningSettings) (DesiredState, error) {
	if err := values.Validate(); err != nil {
		return d, err
	}
	d.Settings = maps.Clone(d.Settings)
	if d.Settings == nil {
		d.Settings = make(map[string]string)
	}
	for name, value := range values.fields() {
		setting, _ := LookupServerSetting(name)
		raw := strconv.FormatInt(value, 10)
		if raw == setting.Default {
			delete(d.Settings, name)
		} else {
			d.Settings[name] = raw
		}
	}
	return d, d.Validate()
}
