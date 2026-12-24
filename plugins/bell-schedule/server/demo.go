package server

import (
	"context"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// DemoInstances adds one high school with a regular, an early-release, and a
// delay day.
func (p *Plugin) DemoInstances(_ context.Context, demo plugin.Demo) ([]plugin.DemoInstance, error) {
	period := func(dayType, name, kind, start, end string) map[string]any {
		return map[string]any{"dayType": dayType, "name": name, "kind": kind, "start": start, "end": end}
	}
	target := plugin.Target{Scope: plugin.TargetAll, IDs: []uuid.UUID{}}
	if id, ok := demo.Locations["high_school"]; ok {
		target = plugin.Target{Scope: plugin.TargetLocations, IDs: []uuid.UUID{id}}
	}
	return []plugin.DemoInstance{{Kind: Kind, Name: "High School", Enabled: true, Target: &target, Configuration: map[string]any{
		"barEnabled":  true,
		"timezone":    "America/New_York",
		"closedLabel": "No school",
		"dayTypes": []any{
			map[string]any{"name": "Regular", "weekdays": []any{1.0, 2.0, 3.0, 4.0}},
			map[string]any{"name": "Early release", "weekdays": []any{5.0}},
			map[string]any{"name": "2-hour delay", "weekdays": []any{}},
		},
		"rotation":     []any{},
		"rotationDays": []any{1.0, 2.0, 3.0, 4.0, 5.0},
		"calendar":     []any{},
		"periods": []any{
			period("Regular", "1st Period", "class", "08:00", "09:25"),
			period("Regular", "2nd Period", "class", "09:30", "10:55"),
			period("Regular", "Lunch", "lunch", "10:55", "11:30"),
			period("Regular", "3rd Period", "class", "11:35", "13:00"),
			period("Regular", "4th Period", "class", "13:05", "14:30"),
			period("Early release", "1st Period", "class", "08:00", "08:50"),
			period("Early release", "2nd Period", "class", "08:55", "09:45"),
			period("Early release", "3rd Period", "class", "09:50", "10:40"),
			period("Early release", "4th Period", "class", "10:45", "11:35"),
			period("Early release", "Lunch", "lunch", "11:35", "12:05"),
			period("2-hour delay", "1st Period", "class", "10:00", "10:55"),
			period("2-hour delay", "Lunch", "lunch", "10:55", "11:30"),
			period("2-hour delay", "2nd Period", "class", "11:35", "12:30"),
			period("2-hour delay", "3rd Period", "class", "12:35", "13:30"),
			period("2-hour delay", "4th Period", "class", "13:35", "14:30"),
		},
	}}}, nil
}
