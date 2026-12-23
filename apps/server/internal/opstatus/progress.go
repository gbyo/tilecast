package opstatus

import "github.com/tilecast/tilecast/apps/server/internal/activityreport"

// Playback states a projection reports for one screen. They restate the
// activityreport classification so a client can tell a fault from a screen
// that is correctly showing nothing:
//
//   - healthy: the Player confirms that content is playing.
//   - degraded: the Player reports, but playback is impaired.
//   - inactive: the Player reports, and nothing is expected to play now,
//     for example outside active hours or with playback disabled.
//   - offline: the heartbeat grace period passed.
//   - unknown: the Player has not reported enough to classify.
//   - not_measured: the screen is outside the operational population
//     (disabled, revoked, or never paired), so it has no playback state.
const (
	PlaybackHealthy     = "healthy"
	PlaybackDegraded    = "degraded"
	PlaybackInactive    = "inactive"
	PlaybackOffline     = "offline"
	PlaybackUnknown     = "unknown"
	PlaybackNotMeasured = "not_measured"
)

// PlaybackHealth is one screen's playback state and the classifier's reason.
type PlaybackHealth struct {
	State  string `json:"state"`
	Reason string `json:"reason,omitempty"`
}

// ClassifiedPlayback maps an activityreport classification onto the
// projection vocabulary.
func ClassifiedPlayback(state, reason string) PlaybackHealth {
	switch state {
	case activityreport.FleetHealthy:
		return PlaybackHealth{State: PlaybackHealthy, Reason: reason}
	case activityreport.FleetImpaired:
		return PlaybackHealth{State: PlaybackDegraded, Reason: reason}
	case activityreport.FleetOffline:
		return PlaybackHealth{State: PlaybackOffline, Reason: reason}
	}
	if reason == "playback_not_expected" {
		return PlaybackHealth{State: PlaybackInactive, Reason: reason}
	}
	return PlaybackHealth{State: PlaybackUnknown, Reason: reason}
}

// DeploymentCounts groups the screens of one Player update deployment the
// way Studio's deployment status does: finished, still moving, failed, or
// waiting on a person. Every state lands in exactly one group, so the groups
// sum to Targets. An unrecognized future state counts as in progress, which
// claims neither success nor failure.
type DeploymentCounts struct {
	Targets    int64 `json:"targets"`
	Completed  int64 `json:"completed"`
	InProgress int64 `json:"inProgress"`
	Failed     int64 `json:"failed"`
	Blocked    int64 `json:"blocked"`
	Cancelled  int64 `json:"cancelled"`
}

// Add counts one screen in its update state.
func (counts *DeploymentCounts) Add(state string, screens int64) {
	counts.Targets += screens
	switch state {
	case "succeeded", "already_current":
		counts.Completed += screens
	case "failed":
		counts.Failed += screens
	case "waiting_for_permission", "waiting_for_user", "incompatible":
		counts.Blocked += screens
	case "cancelled":
		counts.Cancelled += screens
	default:
		counts.InProgress += screens
	}
}

// DeploymentTerminal reports whether a deployment status ends its
// lifecycle. A client ends a progress presentation only on one of these.
func DeploymentTerminal(status string) bool {
	return status == "completed" || status == "cancelled"
}
