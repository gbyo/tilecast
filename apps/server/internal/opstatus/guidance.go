package opstatus

import (
	"sort"
	"strings"
	"time"
)

// GuidanceScreen is the part of a screen the recommendations read.
type GuidanceScreen struct {
	ID                  string
	Enabled             bool
	HasActiveCredential bool
	PlayerFamily        string
	Platform            string
	Contacted           bool
	NowPlayingName      string
	NowPlayingType      string
	SyncGroupID         string
}

// GuidanceUpdate is one screen's Player update recommendation.
type GuidanceUpdate struct {
	ScreenID  string
	ReleaseID string
	Status    string
}

// GuidanceBackups is the backup state the backup recommendation reads.
type GuidanceBackups struct {
	Running            bool
	LastSuccessfulID   string
	LastSuccessfulAt   *time.Time
	ScheduledNextRunAt *time.Time
}

// GuidanceInput is everything the recommendations read. A nil Updates,
// Backups, UnassignedScreenIDs, or GroupCount means the fact is unknown or
// not readable by the caller, and its recommendation is left out.
type GuidanceInput struct {
	Screens             []GuidanceScreen
	Updates             []GuidanceUpdate
	Backups             *GuidanceBackups
	UnassignedScreenIDs []string
	Attention           []AttentionItem
	Insecure            bool
	CanManage           bool
	CanAssign           bool
	CanUpdate           bool
	CanActivity         bool
	GroupCount          *int
	Now                 time.Time
}

// GuidanceItem is one recommendation. Subject names the affected set, so a
// person's dismissal applies to this set and the recommendation returns when
// the set changes. Count is zero for a recommendation without a count.
type GuidanceItem struct {
	ID         string `json:"id"`
	StudioPath string `json:"studioPath"`
	Count      int    `json:"count,omitempty"`
	Subject    string `json:"subject"`
}

// Studio pages the recommendations open. They are in the shared list
// packages/api-schema/operations/studio-paths.json.
const (
	studioLegacyScreenPath = "/screens/{id}?panel=diagnostics&section=device"
	studioLegacyFleetPath  = "/screens?platform=electron-linux"
	StudioPlayerUpdates    = "/settings/player/updates"
	StudioBackupsPath      = "/settings/operations/backups"
	StudioNetworkPath      = "/settings/system/network"
	StudioActivityPath     = "/activity"
	StudioGroupsPath       = "/groups"
)

// fleetPlatform is Studio's screenFleetPlatform for the legacy check.
func fleetPlatform(screen GuidanceScreen) string {
	platform := strings.ToLower(screen.Platform)
	switch screen.PlayerFamily {
	case "edge", "electron-linux", "windows", "browser":
		return screen.PlayerFamily
	case "":
		if platform == "linux" {
			return "electron-linux"
		}
		if platform == "windows" || platform == "browser" {
			return platform
		}
		if !strings.Contains(platform, "android") && !strings.Contains(platform, "fire") && !strings.Contains(platform, "google") {
			return "other"
		}
	case "android":
	default:
		return "other"
	}
	if strings.Contains(platform, "fire") {
		return "fire-tv"
	}
	if strings.Contains(platform, "google") {
		return "google-tv"
	}
	return "android-tv"
}

// LegacyScreen reports a screen that runs the retired Electron Player.
func LegacyScreen(screen GuidanceScreen) bool {
	return screen.Enabled && screen.HasActiveCredential &&
		(screen.PlayerFamily == "electron-linux" || (screen.Contacted && fleetPlatform(screen) == "electron-linux"))
}

const backupMaxAge = 7 * 24 * time.Hour

// Guidance is Studio's Overview recommendation rule, run on the Server so
// native clients recommend the same things. Studio
// (apps/dashboard/src/guidance/model.ts) and this function run the shared
// corpus in packages/api-schema/operations/guidance.json.
func Guidance(input GuidanceInput) []GuidanceItem {
	items := []GuidanceItem{}
	active := map[string]bool{}
	activeScreens := []GuidanceScreen{}
	for _, screen := range input.Screens {
		if screen.Enabled && screen.HasActiveCredential {
			active[screen.ID] = true
			activeScreens = append(activeScreens, screen)
		}
	}
	add := func(id, path string, affected []string) {
		if len(affected) == 0 {
			return
		}
		sort.Strings(affected)
		items = append(items, GuidanceItem{ID: id, StudioPath: path, Count: len(affected), Subject: strings.Join(affected, ",")})
	}
	if input.CanManage {
		legacy := []string{}
		for _, screen := range activeScreens {
			if LegacyScreen(screen) {
				legacy = append(legacy, screen.ID)
			}
		}
		path := studioLegacyFleetPath
		if len(legacy) == 1 {
			path = strings.Replace(studioLegacyScreenPath, "{id}", legacy[0], 1)
		}
		add("legacy", path, legacy)
	}
	if input.CanUpdate && input.Updates != nil {
		available := []string{}
		for _, update := range input.Updates {
			if update.Status == "available" && active[update.ScreenID] {
				available = append(available, update.ScreenID+":"+update.ReleaseID)
			}
		}
		add("updates", StudioPlayerUpdates, available)
	}
	if backups := input.Backups; backups != nil && !backups.Running {
		stale := backups.LastSuccessfulAt == nil || input.Now.Sub(*backups.LastSuccessfulAt) > backupMaxAge
		if stale || backups.ScheduledNextRunAt == nil {
			subject := backups.LastSuccessfulID
			if subject == "" {
				subject = "none"
			}
			items = append(items, GuidanceItem{ID: "backups", StudioPath: StudioBackupsPath, Subject: subject})
		}
	}
	if input.Insecure {
		items = append(items, GuidanceItem{ID: "https", StudioPath: StudioNetworkPath, Subject: "http"})
	}
	if input.CanAssign && input.UnassignedScreenIDs != nil {
		unassigned := []string{}
		for _, id := range input.UnassignedScreenIDs {
			if active[id] {
				unassigned = append(unassigned, id)
			}
		}
		path := StudioFleetPath
		if len(unassigned) == 1 {
			path = strings.Replace(studioScreenPath, "{id}", unassigned[0], 1)
		}
		add("unassigned", path, unassigned)
	}
	if input.CanActivity {
		playback := []string{}
		for _, item := range input.Attention {
			id := item.ScreenID.String()
			if !active[id] {
				continue
			}
			for _, reason := range item.Reasons {
				if reason.Kind == "incident" && reason.IncidentType == "playback" {
					playback = append(playback, id)
					break
				}
			}
		}
		add("playback", StudioActivityPath, playback)
	}
	if input.CanManage && input.GroupCount != nil && *input.GroupCount == 0 {
		assigned := []GuidanceScreen{}
		for _, screen := range activeScreens {
			if screen.NowPlayingName != "" && screen.SyncGroupID == "" {
				assigned = append(assigned, screen)
			}
		}
		repeated := []string{}
		for _, screen := range assigned {
			for _, other := range assigned {
				if other.ID != screen.ID && other.NowPlayingName == screen.NowPlayingName && other.NowPlayingType == screen.NowPlayingType {
					repeated = append(repeated, screen.ID)
					break
				}
			}
		}
		if len(repeated) >= 2 {
			add("groups", StudioGroupsPath, repeated)
		}
	}
	return items
}
