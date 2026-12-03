package deployment

import (
	"fmt"
	"maps"
	"strconv"
)

// TuningSettings is the bounded, non-secret subset of carried Server
// settings that Studio may change. It is deliberately not an environment map.
type TuningSettings struct {
	MediaWorkers        int64  `json:"mediaWorkers"`
	MaxUploadBytes      int64  `json:"maxUploadBytes"`
	MediaReservedBytes  int64  `json:"mediaReservedBytes"`
	UpdateRetentionDays int64  `json:"updateRetentionDays"`
	VideoMaxWidth       int64  `json:"videoMaxWidth"`
	VideoMaxHeight      int64  `json:"videoMaxHeight"`
	VideoMaxFrameRate   int64  `json:"videoMaxFrameRate"`
	LogLevel            string `json:"logLevel"`
	FontCatalog         string `json:"fontCatalog"`
	MaxSchedules        int64  `json:"maxSchedules"`
	MaxScheduleTargets  int64  `json:"maxScheduleTargets"`
	PrefetchDays        int64  `json:"prefetchDays"`
}

func (s TuningSettings) fields() map[string]string {
	return map[string]string{
		"TILECAST_MEDIA_WORKERS":             strconv.FormatInt(s.MediaWorkers, 10),
		"TILECAST_MAX_UPLOAD_BYTES":          strconv.FormatInt(s.MaxUploadBytes, 10),
		"TILECAST_MEDIA_RESERVED_FREE_BYTES": strconv.FormatInt(s.MediaReservedBytes, 10),
		"TILECAST_UPDATE_RETENTION_DAYS":     strconv.FormatInt(s.UpdateRetentionDays, 10),
		"TILECAST_VIDEO_MAX_WIDTH":           strconv.FormatInt(s.VideoMaxWidth, 10),
		"TILECAST_VIDEO_MAX_HEIGHT":          strconv.FormatInt(s.VideoMaxHeight, 10),
		"TILECAST_VIDEO_MAX_FRAME_RATE":      strconv.FormatInt(s.VideoMaxFrameRate, 10),
		"TILECAST_LOG_LEVEL":                 s.LogLevel,
		"TILECAST_FONT_CATALOG_ENABLED":      strconv.FormatBool(s.FontCatalog == "enabled"),
		"TILECAST_MAX_SCHEDULES":             strconv.FormatInt(s.MaxSchedules, 10),
		"TILECAST_MAX_SCHEDULE_TARGETS":      strconv.FormatInt(s.MaxScheduleTargets, 10),
		"TILECAST_SCHEDULE_PREFETCH_DAYS":    strconv.FormatInt(s.PrefetchDays, 10),
	}
}

func TuningVariables() []string {
	return []string{"TILECAST_MEDIA_WORKERS", "TILECAST_MAX_UPLOAD_BYTES", "TILECAST_MEDIA_RESERVED_FREE_BYTES", "TILECAST_UPDATE_RETENTION_DAYS",
		"TILECAST_VIDEO_MAX_WIDTH", "TILECAST_VIDEO_MAX_HEIGHT", "TILECAST_VIDEO_MAX_FRAME_RATE",
		"TILECAST_LOG_LEVEL", "TILECAST_FONT_CATALOG_ENABLED", "TILECAST_MAX_SCHEDULES",
		"TILECAST_MAX_SCHEDULE_TARGETS", "TILECAST_SCHEDULE_PREFETCH_DAYS"}
}

// Tuning returns effective values, including defaults omitted by adoption.
func (d DesiredState) Tuning() (TuningSettings, error) {
	raw := func(name string) string {
		setting, _ := LookupServerSetting(name)
		value := d.Settings[name]
		if value == "" {
			value = setting.Default
		}
		return value
	}
	read := func(name string) int64 {
		n, _ := strconv.ParseInt(raw(name), 10, 64)
		return n
	}
	catalog, err := strconv.ParseBool(raw("TILECAST_FONT_CATALOG_ENABLED"))
	if err != nil {
		return TuningSettings{}, fmt.Errorf("%w: invalid font catalog state", ErrInvalid)
	}
	fontCatalog := "disabled"
	if catalog {
		fontCatalog = "enabled"
	}
	values := TuningSettings{
		MediaWorkers:        read("TILECAST_MEDIA_WORKERS"),
		MaxUploadBytes:      read("TILECAST_MAX_UPLOAD_BYTES"),
		MediaReservedBytes:  read("TILECAST_MEDIA_RESERVED_FREE_BYTES"),
		UpdateRetentionDays: read("TILECAST_UPDATE_RETENTION_DAYS"),
		VideoMaxWidth:       read("TILECAST_VIDEO_MAX_WIDTH"),
		VideoMaxHeight:      read("TILECAST_VIDEO_MAX_HEIGHT"),
		VideoMaxFrameRate:   read("TILECAST_VIDEO_MAX_FRAME_RATE"),
		LogLevel:            raw("TILECAST_LOG_LEVEL"),
		FontCatalog:         fontCatalog,
		MaxSchedules:        read("TILECAST_MAX_SCHEDULES"),
		MaxScheduleTargets:  read("TILECAST_MAX_SCHEDULE_TARGETS"),
		PrefetchDays:        read("TILECAST_SCHEDULE_PREFETCH_DAYS"),
	}
	// A generation adopted under the original carried-setting ranges must
	// remain readable. Studio's tighter bounds only apply to new edits.
	for name, value := range values.fields() {
		setting, _ := LookupServerSetting(name)
		if err := setting.Validate(value); err != nil {
			return TuningSettings{}, fmt.Errorf("%w: %v", ErrInvalid, err)
		}
	}
	return values, nil
}

func (s TuningSettings) Validate() error {
	return s.validateChange(nil)
}

func (s TuningSettings) validateChange(previous map[string]string) error {
	if s.FontCatalog != "enabled" && s.FontCatalog != "disabled" {
		return fmt.Errorf("%w: fontCatalog must be enabled or disabled", ErrInvalid)
	}
	fields := s.fields()
	for _, name := range TuningVariables() {
		setting, _ := LookupServerSetting(name)
		if err := setting.Validate(fields[name]); err != nil {
			return fmt.Errorf("%w: %v", ErrInvalid, err)
		}
		if fields[name] == previous[name] {
			continue
		}
		var check func(string) error
		switch name {
		case "TILECAST_MEDIA_WORKERS":
			check = integer(1, 32)
		case "TILECAST_MEDIA_RESERVED_FREE_BYTES":
			check = integer(1, 1<<40)
		case "TILECAST_MAX_SCHEDULES":
			check = integer(1, 10000)
		case "TILECAST_MAX_SCHEDULE_TARGETS":
			check = integer(1, 1000)
		case "TILECAST_SCHEDULE_PREFETCH_DAYS":
			check = integer(1, 365)
		}
		if check != nil {
			if err := check(fields[name]); err != nil {
				return fmt.Errorf("%w: %s: %v", ErrInvalid, name, err)
			}
		}
	}
	return nil
}

// WithTuning preserves all other carried settings and removes overrides
// that equal the default. The previous desired state is never mutated.
func (d DesiredState) WithTuning(values TuningSettings) (DesiredState, error) {
	previous, err := d.Tuning()
	if err != nil {
		return d, err
	}
	old := previous.fields()
	if err := values.validateChange(old); err != nil {
		return d, err
	}
	d.Settings = maps.Clone(d.Settings)
	if d.Settings == nil {
		d.Settings = make(map[string]string)
	}
	for name, raw := range values.fields() {
		if raw == old[name] {
			continue
		}
		setting, _ := LookupServerSetting(name)
		if raw == setting.Default {
			delete(d.Settings, name)
		} else {
			d.Settings[name] = raw
		}
	}
	return d, d.Validate()
}
