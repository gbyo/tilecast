package deployment

import (
	"crypto/mldsa"
	"encoding/base64"
	"fmt"
	"maps"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// ServerSetting is a Server tuning variable that a Managed installation
// carries unchanged from Tilecast Container. Managed owns every other
// Server variable. A setting is stored in the desired state only when its
// value differs from the Server default, so a Container installation that
// never changed it renders exactly as a fresh Managed installation does.
type ServerSetting struct {
	Name    string
	Default string
	check   func(string) error
}

const playerReleasePolicySetting = "TILECAST_PLAYER_RELEASE_ML_DSA_POLICY"

// Validate reports why value is not acceptable for the setting.
func (s ServerSetting) Validate(value string) error {
	maximum := 2048
	if s.Name == playerReleasePolicySetting {
		maximum = len("ML-DSA-65:2099999999:") + base64.StdEncoding.EncodedLen(mldsa.MLDSA65PublicKeySize)
	}
	if len(value) > maximum || strings.ContainsAny(value, "\x00\r\n") {
		return fmt.Errorf("%s is too long or contains a line break", s.Name)
	}
	if err := s.check(value); err != nil {
		return fmt.Errorf("%s: %w", s.Name, err)
	}
	return nil
}

func integer(minimum, maximum int64) func(string) error {
	return func(value string) error {
		n, err := strconv.ParseInt(value, 10, 64)
		if err != nil || n < minimum || n > maximum {
			return fmt.Errorf("must be a whole number from %d to %d", minimum, maximum)
		}
		return nil
	}
}

func boolean(value string) error {
	if _, err := strconv.ParseBool(value); err != nil {
		return fmt.Errorf("must be true or false")
	}
	return nil
}

func oneOf(values ...string) func(string) error {
	return func(value string) error {
		if !slices.Contains(values, value) {
			return fmt.Errorf("must be one of %s", strings.Join(values, ", "))
		}
		return nil
	}
}

func duration(minimum, maximum time.Duration) func(string) error {
	return func(value string) error {
		d, err := time.ParseDuration(value)
		if err != nil || d < minimum || d > maximum {
			return fmt.Errorf("must be a duration from %s to %s", minimum, maximum)
		}
		return nil
	}
}

func httpsURL(value string) error {
	parsed, err := url.Parse(value)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return fmt.Errorf("must be an https URL without credentials or query")
	}
	return nil
}

var (
	hostnamePattern = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$`)
	tokenPattern    = regexp.MustCompile(`^[A-Za-z0-9+/=._:-]+$`)
)

func hostname(value string) error {
	if len(value) > 253 || !hostnamePattern.MatchString(value) {
		return fmt.Errorf("must be a lowercase host name")
	}
	return nil
}

func origins(value string) error {
	for origin := range strings.SplitSeq(value, ",") {
		parsed, err := url.Parse(strings.TrimSpace(origin))
		if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.Host == "" || (parsed.Path != "" && parsed.Path != "/") || parsed.User != nil || parsed.RawQuery != "" {
			return fmt.Errorf("must be a comma-separated list of origins")
		}
	}
	return nil
}

func opaque(value string) error {
	if !tokenPattern.MatchString(value) {
		return fmt.Errorf("must be a single printable token")
	}
	return nil
}

// playerReleasePolicy validates the same public policy format as the Server's
// releasesignature.ParsePolicy. The Server remains responsible for enforcing
// its embedded trust policy and verifying signatures.
func playerReleasePolicy(value string) error {
	fields := strings.Split(value, ":")
	if len(fields) != 3 || fields[0] != "ML-DSA-65" {
		return fmt.Errorf("must be ML-DSA-65:<last legacy version code>:<base64 public key>")
	}
	cutoff, err := strconv.ParseInt(fields[1], 10, 64)
	if err != nil || cutoff <= 0 || cutoff >= 2100000000 || strconv.FormatInt(cutoff, 10) != fields[1] {
		return fmt.Errorf("invalid last legacy Player version code")
	}
	key, err := base64.StdEncoding.Strict().DecodeString(fields[2])
	if err != nil || base64.StdEncoding.EncodeToString(key) != fields[2] {
		return fmt.Errorf("invalid ML-DSA-65 public key encoding")
	}
	if _, err := mldsa.NewPublicKey(mldsa.MLDSA65(), key); err != nil {
		return fmt.Errorf("invalid ML-DSA-65 public key")
	}
	return nil
}

// serverSettings is the closed list. The defaults are those of
// deploy/docker/compose.yml; a test keeps them equal.
var serverSettings = []ServerSetting{
	{"TILECAST_SESSION_TTL", "24h", duration(5*time.Minute, 90*24*time.Hour)},
	{"TILECAST_WEBAUTHN_RP_ID", "", hostname},
	{"TILECAST_WEBAUTHN_ORIGINS", "", origins},
	{"TILECAST_LOG_LEVEL", "info", oneOf("debug", "info", "warn", "error")},
	{"TILECAST_FONT_CATALOG_ENABLED", "true", boolean},
	{"TILECAST_MOSAIC_DISABLED", "false", boolean},
	{"TILECAST_MAX_UPLOAD_BYTES", "10737418240", integer(1<<20, 1<<40)},
	{"TILECAST_MEDIA_WORKERS", "2", integer(1, 64)},
	{"TILECAST_MEDIA_RESERVED_FREE_BYTES", "1073741824", integer(0, 1<<40)},
	{"TILECAST_VIDEO_MAX_WIDTH", "1920", integer(16, 16384)},
	{"TILECAST_VIDEO_MAX_HEIGHT", "1080", integer(16, 16384)},
	{"TILECAST_VIDEO_MAX_FRAME_RATE", "60", integer(1, 240)},
	{"TILECAST_KEEP_ORIGINALS", "true", boolean},
	{"TILECAST_MAX_SCHEDULES", "1000", integer(1, 1_000_000)},
	{"TILECAST_MAX_SCHEDULE_TARGETS", "250", integer(1, 1_000_000)},
	{"TILECAST_MAX_GROUPS_PER_SCREEN", "50", integer(1, 100_000)},
	{"TILECAST_SCHEDULE_PREFETCH_DAYS", "14", integer(1, 366)},
	{"TILECAST_SCHEDULE_ACTIVATION_GRACE_SECONDS", "30", integer(0, 86_400)},
	{"TILECAST_CLOCK_SKEW_WARNING_SECONDS", "300", integer(1, 86_400)},
	{"TILECAST_WEBSITE_ALLOW_PRIVATE_HTTP", "false", boolean},
	{"TILECAST_WEBSITE_DEFAULT_TIMEOUT_SECONDS", "20", integer(1, 3_600)},
	{"TILECAST_WEBSITE_MAX_TIMEOUT_SECONDS", "120", integer(1, 3_600)},
	{"TILECAST_WEBSITE_MIN_REFRESH_SECONDS", "30", integer(1, 86_400)},
	{"TILECAST_WEBSITE_MAX_ALLOWED_HOSTS", "25", integer(1, 10_000)},
	{"TILECAST_WEBSITE_MAX_ASSETS", "500", integer(1, 100_000)},
	{"TILECAST_SOURCE_ALLOW_PRIVATE_NETWORKS", "false", boolean},
	{"TILECAST_SOURCE_FETCH_TIMEOUT_SECONDS", "15", integer(1, 3_600)},
	{"TILECAST_SOURCE_MAX_RESPONSE_BYTES", "2097152", integer(1_024, 1<<30)},
	{"TILECAST_SOURCE_MAX_REDIRECTS", "3", integer(0, 20)},
	{"TILECAST_SOURCE_MIN_REFRESH_SECONDS", "300", integer(1, 86_400*30)},
	{"TILECAST_SOURCE_MAX_REFRESH_SECONDS", "86400", integer(1, 86_400*30)},
	{"TILECAST_AIR_QUALITY_BASE_URL", "https://air-quality-api.open-meteo.com", httpsURL},
	{"TILECAST_MAX_TAKEOVER_DURATION_HOURS", "24", integer(1, 24*366)},
	{"TILECAST_MAX_TAKEOVER_TARGETS", "250", integer(1, 1_000_000)},
	{"TILECAST_MAX_PENDING_COMMANDS_PER_SCREEN", "50", integer(1, 10_000)},
	{"TILECAST_DEFAULT_COMMAND_EXPIRY_MINUTES", "10", integer(1, 24*60*30)},
	{"TILECAST_IDENTIFY_SCREEN_MAX_SECONDS", "120", integer(1, 3_600)},
	{"TILECAST_COMMAND_RETENTION_DAYS", "30", integer(1, 3_650)},
	{"TILECAST_UPDATE_MANIFEST_PUBLIC_KEY", "", opaque},
	{playerReleasePolicySetting, "", playerReleasePolicy},
	{"TILECAST_UPDATE_MAX_APK_BYTES", "536870912", integer(1<<20, 1<<34)},
	{"TILECAST_UPDATE_RETENTION_DAYS", "90", integer(1, 3_650)},
	{"TILECAST_GITHUB_CLIENT_ID", "", opaque},
}

var serverSettingIndex = func() map[string]ServerSetting {
	index := make(map[string]ServerSetting, len(serverSettings))
	for _, setting := range serverSettings {
		index[setting.Name] = setting
	}
	return index
}()

// ServerSettings returns the closed list of carried Server settings.
func ServerSettings() []ServerSetting { return slices.Clone(serverSettings) }

// LookupServerSetting returns the setting named name.
func LookupServerSetting(name string) (ServerSetting, bool) {
	setting, ok := serverSettingIndex[name]
	return setting, ok
}

func validateSettings(settings map[string]string, add func(string, ...any)) {
	if len(settings) > len(serverSettings) {
		add("settings has more entries than the known Server settings")
	}
	for _, name := range slices.Sorted(maps.Keys(settings)) {
		setting, ok := serverSettingIndex[name]
		if !ok {
			add("settings: %s is not a carried Server setting", name)
			continue
		}
		if settings[name] == setting.Default {
			add("settings: %s repeats its default", name)
			continue
		}
		if err := setting.Validate(settings[name]); err != nil {
			add("settings: %v", err)
		}
	}
}
