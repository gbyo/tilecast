package managed

import (
	"context"
	"fmt"
	"net/http"
)

// TuningSettings is the restricted non-secret settings document shared
// with the Supervisor. Both sides validate it independently.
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

type TuningView struct {
	Revision uint64         `json:"revision"`
	Settings TuningSettings `json:"settings"`
}

type TuningChange struct {
	TuningView
	Actor *ActorRequest `json:"actor,omitempty"`
}

func (s TuningSettings) Validate() error {
	return s.validateChange(nil)
}

// ValidateChange permits an unchanged legacy value, but never a new value
// outside the Studio edit bounds. The Supervisor independently checks the
// same precondition against the authoritative generation.
func (s TuningSettings) ValidateChange(current TuningSettings) error {
	return s.validateChange(&current)
}

func (s TuningSettings) validateChange(current *TuningSettings) error {
	switch s.LogLevel {
	case "debug", "info", "warn", "error":
	default:
		return fmt.Errorf("logLevel must be debug, info, warn or error")
	}
	if s.FontCatalog != "enabled" && s.FontCatalog != "disabled" {
		return fmt.Errorf("fontCatalog must be enabled or disabled")
	}
	var previous TuningSettings
	if current != nil {
		previous = *current
	}
	for _, field := range []struct {
		name                      string
		value, min, max, previous int64
	}{
		{"mediaWorkers", s.MediaWorkers, 1, 32, previous.MediaWorkers},
		{"maxUploadBytes", s.MaxUploadBytes, 1 << 20, 1 << 40, previous.MaxUploadBytes},
		{"mediaReservedBytes", s.MediaReservedBytes, 1, 1 << 40, previous.MediaReservedBytes},
		{"updateRetentionDays", s.UpdateRetentionDays, 1, 3650, previous.UpdateRetentionDays},
		{"videoMaxWidth", s.VideoMaxWidth, 16, 16384, previous.VideoMaxWidth},
		{"videoMaxHeight", s.VideoMaxHeight, 16, 16384, previous.VideoMaxHeight},
		{"videoMaxFrameRate", s.VideoMaxFrameRate, 1, 240, previous.VideoMaxFrameRate},
		{"maxSchedules", s.MaxSchedules, 1, 10000, previous.MaxSchedules},
		{"maxScheduleTargets", s.MaxScheduleTargets, 1, 1000, previous.MaxScheduleTargets},
		{"prefetchDays", s.PrefetchDays, 1, 365, previous.PrefetchDays},
	} {
		if field.value < field.min || field.value > field.max {
			if current != nil && field.value == field.previous {
				// Only the five ranges accepted by older releases are exempt.
				switch field.name {
				case "mediaWorkers":
					if field.value >= 1 && field.value <= 64 {
						continue
					}
				case "mediaReservedBytes":
					if field.value == 0 {
						continue
					}
				case "maxSchedules", "maxScheduleTargets":
					if field.value >= 1 && field.value <= 1000000 {
						continue
					}
				case "prefetchDays":
					if field.value == 366 {
						continue
					}
				}
			}
			return fmt.Errorf("%s must be between %d and %d", field.name, field.min, field.max)
		}
	}
	return nil
}

func (c *Client) Tuning(ctx context.Context) (TuningView, error) {
	var view TuningView
	err := c.do(ctx, http.MethodGet, "/v1/settings/tuning", nil, &view, true)
	return view, err
}

func (c *Client) UpdateTuning(ctx context.Context, change TuningChange) (Job, error) {
	var job Job
	err := c.do(ctx, http.MethodPut, "/v1/settings/tuning", change, &job, true)
	return job, err
}

func (l *Link) Tuning(ctx context.Context) (TuningView, error) {
	return call(ctx, l, func(c *Client) (TuningView, error) { return c.Tuning(ctx) })
}

func (l *Link) UpdateTuning(ctx context.Context, change TuningChange) (Job, error) {
	defer l.ForgetStatus()
	return call(ctx, l, func(c *Client) (Job, error) { return c.UpdateTuning(ctx, change) })
}
