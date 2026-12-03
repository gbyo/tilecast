package supervisor_test

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/compose-spec/compose-go/v2/types"
	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor/supervisortest"
)

func TestTuningChangeAndReset(t *testing.T) {
	fixture := supervisortest.New(t)
	current, err := fixture.Store.Desired()
	if err != nil {
		t.Fatal(err)
	}
	next := current.Desired
	next.Settings = map[string]string{"TILECAST_SESSION_TTL": "12h"}
	if _, err := fixture.Store.PutDesiredAt(current.Number, next, "adopted settings"); err != nil {
		t.Fatal(err)
	}
	view, err := fixture.Supervisor.Tuning()
	if err != nil || view.Settings.MediaWorkers != 2 || view.Settings.MaxUploadBytes != 10<<30 {
		t.Fatalf("default tuning = %+v, %v", view, err)
	}
	values := view.Settings
	values.MediaWorkers = 4
	values.MaxUploadBytes = 20 << 30
	values.MediaReservedBytes = 2 << 30
	values.UpdateRetentionDays = 30
	values.VideoMaxWidth = 1280
	values.VideoMaxHeight = 720
	values.VideoMaxFrameRate = 30
	values.LogLevel = "debug"
	values.FontCatalog = "disabled"
	values.MaxSchedules = 2000
	values.MaxScheduleTargets = 500
	values.PrefetchDays = 21
	job, err := fixture.Supervisor.UpdateTuning(supervisor.Local("test"), view.Revision, values)
	if err != nil {
		t.Fatal(err)
	}
	if done := fixture.WaitJob(t, job.ID); done.Status != state.JobSucceeded {
		t.Fatalf("job = %+v", done)
	}
	changed, err := fixture.Supervisor.Tuning()
	if err != nil || changed.Settings != values || changed.Revision == view.Revision {
		t.Fatalf("tuning = %+v, %v", changed, err)
	}
	desired, _ := fixture.Store.Desired()
	if desired.Desired.Settings["TILECAST_SESSION_TTL"] != "12h" {
		t.Fatal("unrelated adopted setting was lost")
	}
	project := fixture.Engine.Projects[len(fixture.Engine.Projects)-1]
	if actual := project.Services["server"].Environment["TILECAST_MEDIA_WORKERS"]; actual == nil || *actual != "4" {
		t.Fatal("new worker count was not rendered")
	}
	for name, want := range map[string]string{"TILECAST_VIDEO_MAX_WIDTH": "1280", "TILECAST_VIDEO_MAX_HEIGHT": "720", "TILECAST_VIDEO_MAX_FRAME_RATE": "30", "TILECAST_LOG_LEVEL": "debug", "TILECAST_FONT_CATALOG_ENABLED": "false", "TILECAST_MAX_SCHEDULES": "2000", "TILECAST_MAX_SCHEDULE_TARGETS": "500", "TILECAST_SCHEDULE_PREFETCH_DAYS": "21"} {
		if actual := project.Services["server"].Environment[name]; actual == nil || *actual != want {
			t.Fatalf("%s was not rendered as %s", name, want)
		}
	}
	if _, err := fixture.Supervisor.UpdateTuning(supervisor.Local("test"), view.Revision, values); !errors.Is(err, supervisor.ErrRevisionConflict) {
		t.Fatalf("stale revision = %v", err)
	}
	invalid := values
	invalid.MediaWorkers = 33
	if _, err := fixture.Supervisor.UpdateTuning(supervisor.Local("test"), changed.Revision, invalid); !errors.Is(err, deployment.ErrInvalid) {
		t.Fatalf("invalid tuning = %v", err)
	}
	job, err = fixture.Supervisor.UpdateTuning(supervisor.Local("test"), changed.Revision, view.Settings)
	if err != nil {
		t.Fatal(err)
	}
	if done := fixture.WaitJob(t, job.ID); done.Status != state.JobSucceeded {
		t.Fatalf("reset job = %+v", done)
	}
	desired, _ = fixture.Store.Desired()
	if len(desired.Desired.Settings) != 1 || desired.Desired.Settings["TILECAST_SESSION_TTL"] != "12h" {
		t.Fatalf("reset settings = %v", desired.Desired.Settings)
	}
}

func TestTuningChangeRollsBackAndPreservesSecrets(t *testing.T) {
	fixture := supervisortest.New(t)
	before, err := fixture.Supervisor.Tuning()
	if err != nil {
		t.Fatal(err)
	}
	if err := fixture.Secrets.Replace(secrets.SMTPPassword, []byte("existing password")); err != nil {
		t.Fatal(err)
	}
	fixture.Engine.ApplyHook = func(project *types.Project) error {
		if workers := project.Services["server"].Environment["TILECAST_MEDIA_WORKERS"]; workers != nil && *workers == "4" {
			return errors.New("server exited")
		}
		return nil
	}
	values := before.Settings
	values.MediaWorkers = 4
	values.VideoMaxWidth = 1280
	values.VideoMaxHeight = 720
	values.VideoMaxFrameRate = 30
	values.LogLevel = "debug"
	values.FontCatalog = "disabled"
	values.MaxSchedules = 2000
	values.MaxScheduleTargets = 500
	values.PrefetchDays = 21
	job, err := fixture.Supervisor.UpdateTuning(supervisor.Local("test"), before.Revision, values)
	if err != nil {
		t.Fatal(err)
	}
	done := fixture.WaitJob(t, job.ID)
	if done.Status != state.JobFailed || done.Error == nil || done.Error.Code != "change_rolled_back" || !done.Reached(supervisor.CheckpointRolledBack) {
		t.Fatalf("job = %+v", done)
	}
	view, err := fixture.Supervisor.Tuning()
	if err != nil || view.Settings != before.Settings || fixture.Secrets.Exists(secrets.SettingsRollback) {
		t.Fatalf("rolled back tuning = %+v, %v", view, err)
	}
	if secret, err := fixture.Secrets.Read(secrets.SMTPPassword); err != nil || string(secret) != "existing password" {
		t.Fatal("tuning modified a credential")
	}
}

func TestTuningRecoveryRestoresGenerationAfterInterruption(t *testing.T) {
	for _, stage := range []string{"intent-only", "generation-written", "ready-before-commit"} {
		t.Run(stage, func(t *testing.T) {
			fixture := supervisortest.New(t)
			before, _ := fixture.Store.Desired()
			raw, _ := json.Marshal(map[string]any{"name": "", "generation": before.Number})
			if err := fixture.Secrets.Put(secrets.SettingsRollback, raw); err != nil {
				t.Fatal(err)
			}
			if stage != "intent-only" {
				values, _ := before.Desired.Tuning()
				values.MediaWorkers = 4
				next, err := before.Desired.WithTuning(values)
				if err != nil {
					t.Fatal(err)
				}
				generation, err := fixture.Store.PutDesiredAt(before.Number, next, "interrupted tuning")
				if err != nil {
					t.Fatal(err)
				}
				if stage == "ready-before-commit" {
					if err := fixture.Store.MarkApplied(generation.Number, true); err != nil {
						t.Fatal(err)
					}
				}
			}
			for range 2 {
				if err := fixture.Supervisor.RecoverSettings(); err != nil {
					t.Fatal(err)
				}
				view, err := fixture.Supervisor.Tuning()
				if err != nil || view.Settings.MediaWorkers != 2 || fixture.Secrets.Exists(secrets.SettingsRollback) {
					t.Fatalf("recovered tuning = %+v, %v", view, err)
				}
			}
		})
	}
}
