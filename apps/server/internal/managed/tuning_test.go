package managed

import (
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/config"
)

func TestTuningBounds(t *testing.T) {
	min := TuningSettings{MediaWorkers: 1, MaxUploadBytes: 1 << 20, MediaReservedBytes: 1, UpdateRetentionDays: 1}
	max := TuningSettings{MediaWorkers: 32, MaxUploadBytes: 1 << 40, MediaReservedBytes: 1 << 40, UpdateRetentionDays: 3650}
	for _, values := range []TuningSettings{min, max} {
		if err := values.Validate(); err != nil {
			t.Fatal(err)
		}
	}
	for _, values := range []TuningSettings{
		{}, {MediaWorkers: 33, MaxUploadBytes: max.MaxUploadBytes, MediaReservedBytes: 1, UpdateRetentionDays: 1},
		{MediaWorkers: 1, MaxUploadBytes: 0, MediaReservedBytes: 1, UpdateRetentionDays: 1},
		{MediaWorkers: 1, MaxUploadBytes: min.MaxUploadBytes, MediaReservedBytes: 0, UpdateRetentionDays: 1},
		{MediaWorkers: 1, MaxUploadBytes: min.MaxUploadBytes, MediaReservedBytes: 1, UpdateRetentionDays: 3651},
	} {
		if err := values.Validate(); err == nil {
			t.Fatalf("accepted invalid tuning %+v", values)
		}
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
