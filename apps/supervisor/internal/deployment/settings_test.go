package deployment

import (
	"context"
	"crypto/mldsa"
	"encoding/base64"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"github.com/compose-spec/compose-go/v2/loader"
	"github.com/compose-spec/compose-go/v2/types"
)

func loadContainerCompose(t *testing.T, environment types.Mapping) *types.Project {
	t.Helper()
	_, file, _, _ := runtime.Caller(0)
	canonical := filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "deploy", "docker", "compose.yml")
	content, err := os.ReadFile(canonical)
	if err != nil {
		t.Fatalf("read canonical compose file: %v", err)
	}
	if environment == nil {
		environment = types.Mapping{}
	}
	if environment["POSTGRES_PASSWORD"] == "" {
		environment["POSTGRES_PASSWORD"] = "placeholder"
	}
	project, err := loader.LoadWithContext(context.Background(), types.ConfigDetails{
		WorkingDir:  filepath.Dir(canonical),
		ConfigFiles: []types.ConfigFile{{Filename: canonical, Content: content}},
		Environment: environment,
	}, func(options *loader.Options) { options.SkipInclude = true })
	if err != nil {
		t.Fatalf("load canonical compose file: %v", err)
	}
	return project
}

// The defaults of the carried settings are the defaults of Tilecast
// Container, so an unchanged Container installation carries nothing.
func TestCarriedSettingDefaultsMatchTilecastContainer(t *testing.T) {
	server := loadContainerCompose(t, nil).Services[ServiceServer]
	for _, setting := range ServerSettings() {
		value, ok := server.Environment[setting.Name]
		if !ok {
			t.Errorf("%s is not in the Container compose file", setting.Name)
			continue
		}
		got := ""
		if value != nil {
			got = *value
		}
		if got != setting.Default {
			t.Errorf("%s default %q, Container uses %q", setting.Name, setting.Default, got)
		}
		if setting.Default != "" {
			if err := setting.Validate(setting.Default); err != nil {
				t.Errorf("default of %s is invalid: %v", setting.Name, err)
			}
		}
	}
}

// A carried setting never names a variable Managed owns.
func TestCarriedSettingsAreNotManagedVariables(t *testing.T) {
	for _, setting := range ServerSettings() {
		if slices.Contains(ServerManagedVariables(), setting.Name) {
			t.Errorf("%s is both managed and carried", setting.Name)
		}
	}
}

func TestTuningVariablesAreOwnedAndBounded(t *testing.T) {
	for _, setting := range ServerSettings() {
		if !slices.Contains(ServerOwnedVariables(), setting.Name) {
			t.Errorf("carried setting %s is not owned by the Supervisor", setting.Name)
		}
	}
	for _, name := range TuningVariables() {
		if !slices.Contains(ServerEditableVariables(), name) {
			t.Errorf("tuning setting %s is not advertised", name)
		}
	}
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

func TestRenderCarriesSettings(t *testing.T) {
	desired := testDesired()
	desired.Settings = map[string]string{"TILECAST_MEDIA_WORKERS": "4", "TILECAST_SESSION_TTL": "12h"}
	project, err := Render(context.Background(), desired, testSecrets(), DefaultPolicy(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	server := project.Services[ServiceServer]
	if got := server.Environment["TILECAST_MEDIA_WORKERS"]; got == nil || *got != "4" {
		t.Fatalf("media workers = %v", got)
	}

	// The policy refuses a project whose carried value differs.
	value := "8"
	server.Environment["TILECAST_MEDIA_WORKERS"] = &value
	project.Services[ServiceServer] = server
	if err := CheckProject(project, desired, DefaultPolicy()); err == nil || !strings.Contains(err.Error(), "TILECAST_MEDIA_WORKERS") {
		t.Fatalf("CheckProject = %v", err)
	}
	delete(server.Environment, "TILECAST_MEDIA_WORKERS")
	if err := CheckProject(project, desired, DefaultPolicy()); err == nil || !strings.Contains(err.Error(), "missing setting") {
		t.Fatalf("CheckProject without the setting = %v", err)
	}
}

func TestPlayerReleasePolicySetting(t *testing.T) {
	const name = "TILECAST_PLAYER_RELEASE_ML_DSA_POLICY"
	key, err := mldsa.GenerateKey(mldsa.MLDSA65())
	if err != nil {
		t.Fatal(err)
	}
	encoded := base64.StdEncoding.EncodeToString(key.PublicKey().Bytes())
	policy := "ML-DSA-65:2099999999:" + encoded
	setting, ok := LookupServerSetting(name)
	if !ok {
		t.Fatal("Player release policy is not carried")
	}
	if err := setting.Validate(policy); err != nil {
		t.Fatalf("valid full-length policy: %v", err)
	}
	for _, invalid := range []string{
		"ML-DSA-44:1:" + encoded,
		"ML-DSA-65:0:" + encoded,
		"ML-DSA-65:01:" + encoded,
		"ML-DSA-65:2100000000:" + encoded,
		"ML-DSA-65:1:" + encoded[:len(encoded)-4],
		"ML-DSA-65:1:" + encoded + "AAAA",
		"ML-DSA-65:1:" + strings.Repeat("!", len(encoded)),
		"ML-DSA-65:1:" + encoded[:4] + "\n" + encoded[4:],
		policy + "\x00",
	} {
		if err := setting.Validate(invalid); err == nil {
			t.Error("accepted invalid Player release policy")
		}
	}
	opaque, _ := LookupServerSetting("TILECAST_UPDATE_MANIFEST_PUBLIC_KEY")
	if err := opaque.Validate(strings.Repeat("A", 2049)); err == nil {
		t.Fatal("increased the size limit of an unrelated setting")
	}
	desired := testDesired()
	desired.Settings = map[string]string{name: policy}
	project, err := Render(t.Context(), desired, testSecrets(), DefaultPolicy(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if got := project.Services[ServiceServer].Environment[name]; got == nil || *got != policy {
		t.Fatal("Managed render did not preserve the full policy")
	}
	env := exportEnvironment(t, ExportContainer(desired, ContainerSecrets{PostgresPassword: testSecrets().PostgresPassword}))
	if env[name] != policy {
		t.Fatal("return to Container did not preserve the full policy")
	}
	container := loadContainerCompose(t, env)
	if got := container.Services[ServiceServer].Environment[name]; got == nil || *got != policy {
		t.Fatal("Container render did not preserve the full policy")
	}
}

func TestLegacyTuningGenerationRemainsUsable(t *testing.T) {
	desired := testDesired()
	desired.Settings = map[string]string{
		"TILECAST_MEDIA_WORKERS": "64", "TILECAST_MEDIA_RESERVED_FREE_BYTES": "0",
		"TILECAST_MAX_SCHEDULES": "1000000", "TILECAST_MAX_SCHEDULE_TARGETS": "1000000",
		"TILECAST_SCHEDULE_PREFETCH_DAYS": "366",
	}
	if _, err := Render(context.Background(), desired, testSecrets(), DefaultPolicy(), t.TempDir()); err != nil {
		t.Fatal(err)
	}
	values, err := desired.Tuning()
	if err != nil || values.MediaWorkers != 64 || values.MediaReservedBytes != 0 || values.MaxSchedules != 1000000 || values.MaxScheduleTargets != 1000000 || values.PrefetchDays != 366 {
		t.Fatalf("legacy tuning = %+v, error = %v", values, err)
	}
	values.LogLevel = "debug"
	next, err := desired.WithTuning(values)
	if err != nil {
		t.Fatal(err)
	}
	for key, value := range desired.Settings {
		if next.Settings[key] != value {
			t.Errorf("%s changed to %q", key, next.Settings[key])
		}
	}
	values.MediaWorkers = 63
	if _, err := desired.WithTuning(values); err == nil {
		t.Fatal("accepted a new out-of-range edit")
	}
}

func TestDesiredStateRefusesUnknownOrInvalidSettings(t *testing.T) {
	for name, settings := range map[string]map[string]string{
		"unknown":  {"TILECAST_DATABASE_URL": "postgres://x"},
		"managed":  {"TILECAST_PUBLIC_URL": "https://example.org"},
		"default":  {"TILECAST_MEDIA_WORKERS": "2"},
		"range":    {"TILECAST_MEDIA_WORKERS": "0"},
		"duration": {"TILECAST_SESSION_TTL": "forever"},
		"newline":  {"TILECAST_GITHUB_CLIENT_ID": "abc\ndef"},
		"url":      {"TILECAST_AIR_QUALITY_BASE_URL": "http://example.org"},
	} {
		desired := testDesired()
		desired.Settings = settings
		if err := desired.Validate(); err == nil {
			t.Errorf("%s: Validate accepted %v", name, settings)
		}
	}
}

func FuzzServerSettingValidate(f *testing.F) {
	f.Add("TILECAST_MEDIA_WORKERS", "4")
	f.Add("TILECAST_WEBAUTHN_ORIGINS", "https://a.example,https://b.example")
	f.Add("TILECAST_SESSION_TTL", "1h")
	f.Fuzz(func(t *testing.T, name, value string) {
		setting, ok := LookupServerSetting(name)
		if !ok {
			return
		}
		if setting.Validate(value) != nil {
			return
		}
		// An accepted value never carries a line break or control
		// character into the container environment.
		if strings.ContainsAny(value, "\x00\r\n") {
			t.Fatalf("accepted %q", value)
		}
	})
}

// A maintenance container runs with the settings of the Server, and with
// nothing else the desired state does not carry.
func TestMaintenanceProjectCarriesSettings(t *testing.T) {
	desired := testDesired()
	desired.Settings = map[string]string{"TILECAST_MEDIA_WORKERS": "4"}
	project, err := Render(context.Background(), desired, testSecrets(), DefaultPolicy(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	command, err := BackupCreate(ArchivePreUpdate)
	if err != nil {
		t.Fatal(err)
	}
	derived, err := MaintenanceProject(project, desired, DefaultPolicy(), command)
	if err != nil {
		t.Fatal(err)
	}
	server := derived.Services[MaintenanceService]
	if got := server.Environment["TILECAST_MEDIA_WORKERS"]; got == nil || *got != "4" {
		t.Fatalf("media workers = %v", got)
	}
	value := "8"
	server.Environment["TILECAST_MEDIA_WORKERS"] = &value
	derived.Services[MaintenanceService] = server
	if err := CheckMaintenanceProject(derived, desired, DefaultPolicy()); err == nil || !strings.Contains(err.Error(), "TILECAST_MEDIA_WORKERS") {
		t.Fatalf("CheckMaintenanceProject = %v", err)
	}
	delete(desired.Settings, "TILECAST_MEDIA_WORKERS")
	if err := CheckMaintenanceProject(derived, desired, DefaultPolicy()); err == nil {
		t.Fatal("a setting the desired state does not carry was accepted")
	}
}
