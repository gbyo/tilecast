package opstatus

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/google/uuid"
)

func readCorpus(t *testing.T, name string, into any) {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "packages", "api-schema", "operations", name))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, into); err != nil {
		t.Fatal(err)
	}
}

func TestRecapMatchesSharedCorpus(t *testing.T) {
	var corpus struct {
		Cases []struct {
			Name  string `json:"name"`
			Input struct {
				Total          int    `json:"total"`
				Online         int    `json:"online"`
				AttentionCount int    `json:"attentionCount"`
				Incidents      string `json:"incidents"`
				Playback       *struct {
					Healthy  int64 `json:"healthy"`
					Impaired int64 `json:"impaired"`
					Measured int64 `json:"measured"`
				} `json:"playback"`
			} `json:"input"`
			Expected *Recap `json:"expected"`
		} `json:"cases"`
	}
	readCorpus(t, "overview-recap.json", &corpus)
	if len(corpus.Cases) == 0 {
		t.Fatal("the corpus has no cases")
	}
	for _, testCase := range corpus.Cases {
		t.Run(testCase.Name, func(t *testing.T) {
			input := RecapInput{
				Total: testCase.Input.Total, Online: testCase.Input.Online,
				AttentionCount: testCase.Input.AttentionCount, IncidentsKnown: testCase.Input.Incidents == "ready",
			}
			if playback := testCase.Input.Playback; playback != nil {
				input.Playback = &RecapPlayback{Healthy: playback.Healthy, Impaired: playback.Impaired, Measured: playback.Measured}
			}
			if got := DeriveRecap(input); !reflect.DeepEqual(got, testCase.Expected) {
				t.Fatalf("got %+v, want %+v", got, testCase.Expected)
			}
		})
	}
}

func TestUpcomingChangesMatchSharedCorpus(t *testing.T) {
	var corpus struct {
		Cases []struct {
			Name            string    `json:"name"`
			Now             time.Time `json:"now"`
			DefaultTimezone string    `json:"defaultTimezone"`
			Limit           int       `json:"limit"`
			Schedules       []struct {
				ID               string     `json:"id"`
				Enabled          bool       `json:"enabled"`
				PresentationType string     `json:"presentationType"`
				Type             string     `json:"type"`
				Timezone         string     `json:"timezone"`
				StartDate        *string    `json:"startDate"`
				EndDate          *string    `json:"endDate"`
				OneTimeStart     *time.Time `json:"oneTimeStart"`
				OneTimeEnd       *time.Time `json:"oneTimeEnd"`
				DailyStart       *string    `json:"dailyStart"`
				DailyEnd         *string    `json:"dailyEnd"`
				DaysOfWeek       []int      `json:"daysOfWeek"`
			} `json:"schedules"`
			Expected []struct {
				ScheduleID string    `json:"scheduleId"`
				At         time.Time `json:"at"`
				Kind       string    `json:"kind"`
			} `json:"expected"`
		} `json:"cases"`
	}
	readCorpus(t, "upcoming-changes.json", &corpus)
	if len(corpus.Cases) == 0 {
		t.Fatal("the corpus has no cases")
	}
	for _, testCase := range corpus.Cases {
		t.Run(testCase.Name, func(t *testing.T) {
			schedules := make([]UpcomingSchedule, 0, len(testCase.Schedules))
			for _, schedule := range testCase.Schedules {
				schedules = append(schedules, UpcomingSchedule(schedule))
			}
			got := UpcomingChanges(schedules, testCase.Now, testCase.DefaultTimezone, testCase.Limit)
			if len(got) != len(testCase.Expected) {
				t.Fatalf("got %d changes, want %d: %+v", len(got), len(testCase.Expected), got)
			}
			for index, want := range testCase.Expected {
				change := got[index]
				if change.ScheduleID != want.ScheduleID || !change.At.Equal(want.At) || change.Kind != want.Kind {
					t.Errorf("change %d: got %+v, want %+v", index, change, want)
				}
			}
		})
	}
}

func TestGuidanceMatchesSharedCorpus(t *testing.T) {
	var corpus struct {
		Cases []struct {
			Name    string    `json:"name"`
			Now     time.Time `json:"now"`
			Screens []struct {
				ID                  string  `json:"id"`
				Enabled             bool    `json:"enabled"`
				HasActiveCredential bool    `json:"hasActiveCredential"`
				PlayerFamily        *string `json:"playerFamily"`
				Platform            string  `json:"platform"`
				Contacted           bool    `json:"contacted"`
				NowPlayingName      *string `json:"nowPlayingName"`
				NowPlayingType      *string `json:"nowPlayingType"`
				SyncGroupID         *string `json:"syncGroupId"`
			} `json:"screens"`
			Updates []struct {
				ScreenID  string  `json:"screenId"`
				ReleaseID *string `json:"releaseId"`
				Status    string  `json:"status"`
			} `json:"updates"`
			Backups *struct {
				Running        bool `json:"running"`
				LastSuccessful *struct {
					ID        string    `json:"id"`
					CreatedAt time.Time `json:"createdAt"`
				} `json:"lastSuccessful"`
				NextRunAt *time.Time `json:"nextRunAt"`
			} `json:"backups"`
			UnassignedScreenIDs []string `json:"unassignedScreenIds"`
			Attention           []struct {
				ScreenID uuid.UUID         `json:"screenId"`
				Reasons  []AttentionReason `json:"reasons"`
			} `json:"attention"`
			Insecure    bool           `json:"insecure"`
			CanManage   bool           `json:"canManage"`
			CanAssign   bool           `json:"canAssign"`
			CanUpdate   bool           `json:"canUpdate"`
			CanActivity bool           `json:"canActivity"`
			GroupCount  *int           `json:"groupCount"`
			Expected    []GuidanceItem `json:"expected"`
		} `json:"cases"`
	}
	readCorpus(t, "guidance.json", &corpus)
	if len(corpus.Cases) == 0 {
		t.Fatal("the corpus has no cases")
	}
	text := func(value *string) string {
		if value == nil {
			return ""
		}
		return *value
	}
	for _, testCase := range corpus.Cases {
		t.Run(testCase.Name, func(t *testing.T) {
			input := GuidanceInput{
				Now: testCase.Now, Insecure: testCase.Insecure, CanManage: testCase.CanManage, CanAssign: testCase.CanAssign,
				CanUpdate: testCase.CanUpdate, CanActivity: testCase.CanActivity, GroupCount: testCase.GroupCount,
				UnassignedScreenIDs: testCase.UnassignedScreenIDs,
			}
			for _, screen := range testCase.Screens {
				input.Screens = append(input.Screens, GuidanceScreen{
					ID: screen.ID, Enabled: screen.Enabled, HasActiveCredential: screen.HasActiveCredential,
					PlayerFamily: text(screen.PlayerFamily), Platform: screen.Platform, Contacted: screen.Contacted,
					NowPlayingName: text(screen.NowPlayingName), NowPlayingType: text(screen.NowPlayingType), SyncGroupID: text(screen.SyncGroupID),
				})
			}
			if testCase.Updates != nil {
				input.Updates = []GuidanceUpdate{}
				for _, update := range testCase.Updates {
					input.Updates = append(input.Updates, GuidanceUpdate{ScreenID: update.ScreenID, ReleaseID: text(update.ReleaseID), Status: update.Status})
				}
			}
			if backups := testCase.Backups; backups != nil {
				input.Backups = &GuidanceBackups{Running: backups.Running, ScheduledNextRunAt: backups.NextRunAt}
				if last := backups.LastSuccessful; last != nil {
					input.Backups.LastSuccessfulID, input.Backups.LastSuccessfulAt = last.ID, &last.CreatedAt
				}
			}
			for _, item := range testCase.Attention {
				input.Attention = append(input.Attention, AttentionItem{ScreenID: item.ScreenID, Reasons: item.Reasons})
			}
			got := Guidance(input)
			if len(got) == 0 && len(testCase.Expected) == 0 {
				return
			}
			if !reflect.DeepEqual(got, testCase.Expected) {
				t.Fatalf("got %+v, want %+v", got, testCase.Expected)
			}
		})
	}
}
