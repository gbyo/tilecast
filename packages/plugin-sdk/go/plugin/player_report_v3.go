package plugin

import (
	"context"
	"encoding/json"
	"time"
)

// Player reports (docs/plugin-player-reports.md). The Player part of a
// plugin, in the Shared Runtime or in a native contribution, sends a small
// JSON object to the Server part of the same plugin with player.report@1.
// Player Core sends it on the device credential; the host accepts it only
// from a screen that holds the plugin's Player state and delivers it to
// HandlePlayerReport through the delivery engine.

// PlayerReportService is the Player service that sends reports.
const PlayerReportService = "player.report"

// Player report bounds.
const (
	// MaxPlayerReportBytes bounds the encoded JSON object of one report.
	MaxPlayerReportBytes = 2 << 10
	// PlayerReportLimit reports in each PlayerReportWindow are accepted for
	// one plugin and one screen. The Server refuses the rest.
	PlayerReportLimit  = 60
	PlayerReportWindow = time.Minute
	// MaxPendingPlayerReports bounds the undelivered reports of a plugin.
	MaxPendingPlayerReports = 1000
)

// PlayerReport is one report as the plugin receives it. The host delivers it
// at least once: HandlePlayerReport can run again for the same ID.
type PlayerReport struct {
	ID         string          `json:"id"`
	ScreenID   string          `json:"screenId"`
	ReceivedAt time.Time       `json:"receivedAt"`
	Body       json.RawMessage `json:"body"`
	// Attempt is 1 for the first delivery.
	Attempt int `json:"attempt"`
}

// PlayerReportHandler is implemented by a Plugin Manifest API 3 plugin
// whose Player contribution requests player.report@1. The host calls it in
// the system context, in the order the reports of one screen arrived. A
// returned error retries the report with the delivery engine's backoff.
type PlayerReportHandler interface {
	HandlePlayerReport(ctx context.Context, report PlayerReport) error
}

// RequestsPlayerService reports whether any Player contribution of the
// manifest, Runtime or native, requests the service by name.
func (m Manifest) RequestsPlayerService(name string) bool {
	if m.Player == nil {
		return false
	}
	requests := []ServiceRequests{}
	if m.Player.Runtime != nil {
		requests = append(requests, m.Player.Runtime.Services)
	}
	for _, native := range m.Player.Native {
		requests = append(requests, native.Services)
	}
	for _, request := range requests {
		for _, value := range append(append([]string(nil), request.Required...), request.Optional...) {
			if reference, ok := ParseServiceReference(value); ok && reference.Name == name {
				return true
			}
		}
	}
	return false
}
