package opstatus

import (
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/activityreport"
)

func TestClassifiedPlaybackSeparatesFaultsFromExpectedInactivity(t *testing.T) {
	cases := []struct {
		state, reason, want string
	}{
		{activityreport.FleetHealthy, "playing", PlaybackHealthy},
		{activityreport.FleetImpaired, "safe_mode", PlaybackDegraded},
		{activityreport.FleetImpaired, "playback_not_confirmed", PlaybackDegraded},
		{activityreport.FleetOffline, "heartbeat_grace_exceeded", PlaybackOffline},
		{activityreport.FleetUnmeasured, "playback_not_expected", PlaybackInactive},
		{activityreport.FleetUnmeasured, "never_reported", PlaybackUnknown},
		{activityreport.FleetUnmeasured, "no_player_status", PlaybackUnknown},
	}
	for _, testCase := range cases {
		got := ClassifiedPlayback(testCase.state, testCase.reason)
		if got.State != testCase.want || got.Reason != testCase.reason {
			t.Errorf("%s/%s = %+v, want %s", testCase.state, testCase.reason, got, testCase.want)
		}
	}
}

func TestDeploymentCountsSumToTargets(t *testing.T) {
	var counts DeploymentCounts
	for state, screens := range map[string]int64{
		"succeeded": 3, "already_current": 1, "failed": 2, "waiting_for_user": 1,
		"waiting_for_permission": 1, "incompatible": 1, "downloading": 2, "installing": 1,
		"reconnecting": 1, "pending": 4, "held": 1, "offline": 1, "cancelled": 1, "a_future_state": 1,
	} {
		counts.Add(state, screens)
	}
	want := DeploymentCounts{Targets: 21, Completed: 4, InProgress: 11, Failed: 2, Blocked: 3, Cancelled: 1}
	if counts != want {
		t.Fatalf("counts = %+v, want %+v", counts, want)
	}
	if sum := counts.Completed + counts.InProgress + counts.Failed + counts.Blocked + counts.Cancelled; sum != counts.Targets {
		t.Fatalf("groups sum to %d, targets %d", sum, counts.Targets)
	}
}

func TestDeploymentTerminal(t *testing.T) {
	for status, want := range map[string]bool{"completed": true, "cancelled": true, "active": false, "paused": false, "pending": false} {
		if DeploymentTerminal(status) != want {
			t.Errorf("%s terminal = %v", status, !want)
		}
	}
}
