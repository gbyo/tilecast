package server

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// BarState is the Player state type of the countdown bar, version 1.
const BarState = "bell_schedule_bar"

// maxBarBytes leaves room for the envelope below plugin.MaxPlayerStateBytes,
// and maxBarPeriods does the same for plugin.MaxPlayerStateValues.
const (
	maxBarBytes   = plugin.MaxPlayerStateBytes - 2048
	maxBarPeriods = 400
)

// Bar is what a Player needs to run the bar alone for the coming days.
type Bar struct {
	Timezone    string `json:"timezone"`
	When        string `json:"when"`
	LeadSeconds int    `json:"leadSeconds"`
	WarnSeconds int    `json:"warnSeconds"`
	ShowNext    bool   `json:"showNext"`
	DisplayMode string `json:"displayMode"`
	HeightPX    int    `json:"heightPx"`
	EndsText    string `json:"endsText"`
	StartsText  string `json:"startsText"`
	NextText    string `json:"nextText"`
	// Days holds the periods of each day with classes, in time order. Each
	// period is its name, start, and end, in Unix seconds, which keeps a week
	// inside the state limit.
	Days [][]BarPeriod `json:"days"`
}

// BarPeriod is [name, start, end].
type BarPeriod [3]any

func (c Config) bar(days []Day) Bar {
	bar := Bar{Timezone: c.Timezone, When: c.BarWhen, LeadSeconds: c.BarMinutes * 60, WarnSeconds: c.BarWarnMinutes * 60,
		ShowNext: c.BarNext, DisplayMode: c.BarMode, HeightPX: c.BarHeight, EndsText: c.BarEndsText,
		StartsText: c.BarStartsText, NextText: c.BarNextText, Days: [][]BarPeriod{}}
	size, count := 0, 0
	for _, day := range days {
		if day.Closed {
			continue
		}
		periods := make([]BarPeriod, 0, len(day.Periods))
		for _, period := range day.Periods {
			periods = append(periods, BarPeriod{period.Name, period.Start.Unix(), period.End.Unix()})
		}
		encoded, err := json.Marshal(periods)
		// A very long schedule carries fewer days ahead, never half a day.
		if err != nil || size+len(encoded) > maxBarBytes || count+len(periods) > maxBarPeriods {
			break
		}
		size, count = size+len(encoded), count+len(periods)
		bar.Days = append(bar.Days, periods)
	}
	return bar
}

// ProjectInstance gives a target screen the bar of a schedule. The changes
// staff made count, so a delay moves the bar with the bells.
func (p *Plugin) ProjectInstance(ctx context.Context, instance plugin.HostedInstance, _ plugin.ProjectionTarget) (plugin.InstanceProjection, error) {
	var config Config
	if err := instance.Decode(&config); err != nil {
		return plugin.InstanceProjection{}, fmt.Errorf("decode bell schedule %s: %w", instance.ID, err)
	}
	services := p.client()
	if !config.BarEnabled || services == nil {
		return plugin.InstanceProjection{}, nil
	}
	changes := map[string]DayChange{}
	if err := readJSON(ctx, services, changesKey(instance.ID), &changes); err != nil {
		return plugin.InstanceProjection{}, err
	}
	return plugin.InstanceProjection{State: &plugin.PlayerState{
		Type: BarState, Version: 1, State: config.bar(config.Days(p.Now(), publishedDays, changes)),
	}}, nil
}

// refreshBar tells the screens of a schedule to fetch its bar again.
func (p *Plugin) refreshBar(ctx context.Context, school uuid.UUID) error {
	if p.host.DB == nil || p.host.Manifests == nil {
		return nil
	}
	var after plugin.AfterCommit
	err := pgx.BeginFunc(ctx, p.host.DB, func(tx pgx.Tx) (err error) {
		after, err = p.host.Manifests.InvalidateResourceInTx(ctx, tx, school, "bell_schedule.changed")
		return err
	})
	if err == nil && after != nil {
		after()
	}
	return err
}
