package managed

import (
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/config"
)

func TestTuningBounds(t *testing.T) {
	min := TuningSettings{MediaWorkers: 1, MaxUploadBytes: 1 << 20, MediaReservedBytes: 1, UpdateRetentionDays: 1, VideoMaxWidth: 16, VideoMaxHeight: 16, VideoMaxFrameRate: 1, LogLevel: "debug", FontCatalog: "disabled", MaxSchedules: 1, MaxScheduleTargets: 1, PrefetchDays: 1}
	max := TuningSettings{MediaWorkers: 32, MaxUploadBytes: 1 << 40, MediaReservedBytes: 1 << 40, UpdateRetentionDays: 3650, VideoMaxWidth: 16384, VideoMaxHeight: 16384, VideoMaxFrameRate: 240, LogLevel: "error", FontCatalog: "enabled", MaxSchedules: 10000, MaxScheduleTargets: 1000, PrefetchDays: 365}
	for _, values := range []TuningSettings{min, max} {
		if err := values.Validate(); err != nil {
			t.Fatal(err)
		}
	}
	for name, change := range map[string]func(*TuningSettings){
		"workers":    func(s *TuningSettings) { s.MediaWorkers = 33 },
		"upload":     func(s *TuningSettings) { s.MaxUploadBytes = 0 },
		"reserve":    func(s *TuningSettings) { s.MediaReservedBytes = 0 },
		"retention":  func(s *TuningSettings) { s.UpdateRetentionDays = 3651 },
		"width":      func(s *TuningSettings) { s.VideoMaxWidth = 15 },
		"height":     func(s *TuningSettings) { s.VideoMaxHeight = 16385 },
		"frame rate": func(s *TuningSettings) { s.VideoMaxFrameRate = 241 },
		"log level":  func(s *TuningSettings) { s.LogLevel = "trace" },
		"catalog":    func(s *TuningSettings) { s.FontCatalog = "" },
		"schedules":  func(s *TuningSettings) { s.MaxSchedules = 10001 },
		"targets":    func(s *TuningSettings) { s.MaxScheduleTargets = 1001 },
		"prefetch":   func(s *TuningSettings) { s.PrefetchDays = 366 },
	} {
		t.Run(name, func(t *testing.T) {
			values := min
			change(&values)
			if err := values.Validate(); err == nil {
				t.Fatalf("accepted invalid tuning %+v", values)
			}
		})
	}
	if err := (TuningSettings{}).Validate(); err == nil {
		t.Fatal("accepted empty tuning")
	}
}

func TestTuningOwnership(t *testing.T) {
	variables := []config.Variable{
		{Name: "TILECAST_MEDIA_WORKERS", Section: "performance", Set: true, Value: "4"},
		{Name: "TILECAST_SESSION_TTL", Section: "general", Set: true, Value: "12h"},
	}
	owned := []string{"TILECAST_MEDIA_WORKERS", "TILECAST_SESSION_TTL"}
	editable := []string{"TILECAST_MEDIA_WORKERS"}
	managed := Describe(variables, true, owned, editable)
	if managed[0].Owner != OwnerInstallation || managed[0].EditableThrough != "tuning" || managed[1].Owner != OwnerInstallation || managed[1].EditableThrough != "" {
		t.Fatalf("managed settings = %+v", managed)
	}
	container := Describe(variables, false, nil, nil)
	for _, setting := range container {
		if setting.Owner != OwnerExternal || setting.EditableThrough != "" {
			t.Fatalf("Container setting = %+v", setting)
		}
	}
}

func TestTuningLegacyValuesOnlyAllowedUnchanged(t *testing.T) {
	old := TuningSettings{MediaWorkers: 64, MaxUploadBytes: 1 << 20, MediaReservedBytes: 0, UpdateRetentionDays: 1, VideoMaxWidth: 16, VideoMaxHeight: 16, VideoMaxFrameRate: 1, LogLevel: "debug", FontCatalog: "disabled", MaxSchedules: 1000000, MaxScheduleTargets: 1000000, PrefetchDays: 366}
	next := old
	next.LogLevel = "info"
	if err := next.ValidateChange(old); err != nil {
		t.Fatal(err)
	}
	next.MediaWorkers = 63
	if err := next.ValidateChange(old); err == nil {
		t.Fatal("accepted new out-of-range worker count")
	}
}
