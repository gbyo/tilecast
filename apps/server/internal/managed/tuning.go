package managed

import (
	"context"
	"fmt"
	"net/http"
)

// TuningSettings is the restricted non-secret settings document shared
// with the Supervisor. Both sides validate it independently.
type TuningSettings struct {
	MediaWorkers        int64 `json:"mediaWorkers"`
	MaxUploadBytes      int64 `json:"maxUploadBytes"`
	MediaReservedBytes  int64 `json:"mediaReservedBytes"`
	UpdateRetentionDays int64 `json:"updateRetentionDays"`
	VideoMaxWidth       int64 `json:"videoMaxWidth"`
	VideoMaxHeight      int64 `json:"videoMaxHeight"`
	VideoMaxFrameRate   int64 `json:"videoMaxFrameRate"`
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
	for _, field := range []struct {
		name            string
		value, min, max int64
	}{
		{"mediaWorkers", s.MediaWorkers, 1, 32},
		{"maxUploadBytes", s.MaxUploadBytes, 1 << 20, 1 << 40},
		{"mediaReservedBytes", s.MediaReservedBytes, 1, 1 << 40},
		{"updateRetentionDays", s.UpdateRetentionDays, 1, 3650},
		{"videoMaxWidth", s.VideoMaxWidth, 16, 16384},
		{"videoMaxHeight", s.VideoMaxHeight, 16, 16384},
		{"videoMaxFrameRate", s.VideoMaxFrameRate, 1, 240},
	} {
		if field.value < field.min || field.value > field.max {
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
