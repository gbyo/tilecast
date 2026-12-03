package config

import (
	"fmt"
	"os"
	"time"
)

// Variable is one deployment setting that System settings explains. It
// records where the value came from, never a secret value.
type Variable struct {
	Name    string
	Section string
	Secret  bool
	// Set reports that the process environment names the variable or its
	// _FILE form. An unset variable uses its built-in default.
	Set      bool
	FromFile bool
	// Value is the effective value. It is empty for a secret.
	Value   string
	Default string
}

// Sections of System settings that deployment settings belong to.
const (
	SectionNetwork     = "network"
	SectionEmail       = "email"
	SectionStorage     = "storage"
	SectionPerformance = "performance"
	SectionGeneral     = "general"
	SectionSecurity    = "security"
)

type inventoryEntry struct {
	name, section, fallback string
	secret                  bool
}

// inventoryEntries is the closed list of settings that Studio describes.
// It is not every variable: limits for operators and development switches
// stay in the documentation.
var inventoryEntries = []inventoryEntry{
	{"TILECAST_PUBLIC_URL", SectionNetwork, "http://localhost:8080", false},
	{"TILECAST_LOCAL_PLAYER_URL", SectionNetwork, "", false},
	{"TILECAST_HTTP_ADDR", SectionNetwork, ":8080", false},
	{"TILECAST_COOKIE_SECURE", SectionNetwork, "false", false},
	{"TILECAST_MDNS_ENABLED", SectionNetwork, "", false},
	{"TILECAST_WEBAUTHN_RP_ID", SectionNetwork, "", false},
	{"TILECAST_WEBAUTHN_ORIGINS", SectionNetwork, "", false},
	{"TILECAST_SMTP_HOST", SectionEmail, "", false},
	{"TILECAST_SMTP_PORT", SectionEmail, "587", false},
	{"TILECAST_SMTP_USERNAME", SectionEmail, "", false},
	{"TILECAST_SMTP_TLS", SectionEmail, "starttls", false},
	{"TILECAST_SMTP_ALLOW_INSECURE", SectionEmail, "false", false},
	{"TILECAST_SMTP_ALLOW_PLAINTEXT_AUTH", SectionEmail, "false", false},
	{"TILECAST_SMTP_PASSWORD", SectionEmail, "", true},
	{"TILECAST_MEDIA_ROOT", SectionStorage, "/data/media", false},
	{"TILECAST_BACKUP_ROOT", SectionStorage, "/data/backups", false},
	{"TILECAST_UPDATE_ROOT", SectionStorage, "/data/updates", false},
	{"TILECAST_PACKAGES_ROOT", SectionStorage, "/data/packages", false},
	{"TILECAST_MAX_UPLOAD_BYTES", SectionStorage, "10737418240", false},
	{"TILECAST_MEDIA_RESERVED_FREE_BYTES", SectionStorage, "1073741824", false},
	{"TILECAST_BACKUP_RESERVED_FREE_BYTES", SectionStorage, "1073741824", false},
	{"TILECAST_KEEP_ORIGINALS", SectionStorage, "true", false},
	{"TILECAST_UPDATE_RETENTION_DAYS", SectionStorage, "90", false},
	{"TILECAST_MEDIA_WORKERS", SectionPerformance, "2", false},
	{"TILECAST_VIDEO_MAX_WIDTH", SectionPerformance, "1920", false},
	{"TILECAST_VIDEO_MAX_HEIGHT", SectionPerformance, "1080", false},
	{"TILECAST_VIDEO_MAX_FRAME_RATE", SectionPerformance, "60", false},
	{"TILECAST_MAX_SCHEDULES", SectionPerformance, "1000", false},
	{"TILECAST_MAX_SCHEDULE_TARGETS", SectionPerformance, "250", false},
	{"TILECAST_SCHEDULE_PREFETCH_DAYS", SectionPerformance, "14", false},
	{"TILECAST_ENV", SectionGeneral, "development", false},
	{"TILECAST_LOG_LEVEL", SectionGeneral, "info", false},
	{"TILECAST_SESSION_TTL", SectionGeneral, "24h", false},
	{"TILECAST_FONT_CATALOG_ENABLED", SectionGeneral, "true", false},
	{"TILECAST_MOSAIC_DISABLED", SectionGeneral, "false", false},
	{"TILECAST_DATABASE_URL", SectionSecurity, "", true},
	{"TILECAST_PRESENTATION_NETWORK_KEY", SectionSecurity, "", true},
	{"TILECAST_SUPERVISOR_TOKEN", SectionSecurity, "", true},
	{"TILECAST_SECRETS_KEY_FILE", SectionSecurity, "/data/secrets/kek.json", false},
	{"TILECAST_MAINTENANCE_MODE", SectionGeneral, "", false},
}

// takeInventory records the source of each described setting. Load calls
// it, so it reflects the environment the Server started with.
func takeInventory(lookup func(string) (string, bool)) []Variable {
	variables := make([]Variable, 0, len(inventoryEntries))
	for _, entry := range inventoryEntries {
		fallback := entry.fallback
		if entry.name == "TILECAST_MDNS_ENABLED" {
			fallback = mdnsDefault()
		}
		value, set := lookup(entry.name)
		set = set && value != ""
		_, fromFile := lookup(entry.name + "_FILE")
		variable := Variable{Name: entry.name, Section: entry.section, Secret: entry.secret, Default: fallback, Set: set || fromFile, FromFile: fromFile}
		switch {
		case entry.secret:
		case set:
			variable.Value = value
		default:
			variable.Value = fallback
		}
		variables = append(variables, variable)
	}
	return variables
}

// processInventory reads the process environment.
func processInventory() []Variable { return takeInventory(os.LookupEnv) }

// effectiveInventory describes the values Load actually validated and will use.
func effectiveInventory(cfg Config) []Variable {
	variables := processInventory()
	effective := map[string]any{
		"TILECAST_PUBLIC_URL":                 cfg.PublicURL,
		"TILECAST_LOCAL_PLAYER_URL":           cfg.LocalPlayerURL,
		"TILECAST_HTTP_ADDR":                  cfg.HTTPAddr,
		"TILECAST_COOKIE_SECURE":              cfg.CookieSecure,
		"TILECAST_MDNS_ENABLED":               cfg.MDNSEnabled,
		"TILECAST_WEBAUTHN_RP_ID":             cfg.WebAuthn.RPID,
		"TILECAST_WEBAUTHN_ORIGINS":           cfg.WebAuthn.Origins,
		"TILECAST_SMTP_HOST":                  cfg.Notifications.SMTPHost,
		"TILECAST_SMTP_PORT":                  cfg.Notifications.SMTPPort,
		"TILECAST_SMTP_USERNAME":              cfg.Notifications.SMTPUsername,
		"TILECAST_SMTP_TLS":                   cfg.Notifications.SMTPTLS,
		"TILECAST_SMTP_ALLOW_INSECURE":        cfg.Notifications.SMTPAllowInsecure,
		"TILECAST_SMTP_ALLOW_PLAINTEXT_AUTH":  cfg.Notifications.SMTPAllowPlaintextAuth,
		"TILECAST_MEDIA_ROOT":                 cfg.Media.Root,
		"TILECAST_BACKUP_ROOT":                cfg.Backup.Root,
		"TILECAST_UPDATE_ROOT":                cfg.Updates.Root,
		"TILECAST_PACKAGES_ROOT":              cfg.Packages.Root,
		"TILECAST_MAX_UPLOAD_BYTES":           cfg.Media.MaxUploadBytes,
		"TILECAST_MEDIA_RESERVED_FREE_BYTES":  cfg.Media.ReservedFreeBytes,
		"TILECAST_BACKUP_RESERVED_FREE_BYTES": cfg.Backup.ReservedFreeBytes,
		"TILECAST_KEEP_ORIGINALS":             cfg.Media.KeepOriginals,
		"TILECAST_UPDATE_RETENTION_DAYS":      cfg.Updates.RetentionDays,
		"TILECAST_MEDIA_WORKERS":              cfg.Media.Workers,
		"TILECAST_VIDEO_MAX_WIDTH":            cfg.Media.VideoMaxWidth,
		"TILECAST_VIDEO_MAX_HEIGHT":           cfg.Media.VideoMaxHeight,
		"TILECAST_VIDEO_MAX_FRAME_RATE":       cfg.Media.VideoMaxFrameRate,
		"TILECAST_MAX_SCHEDULES":              cfg.Scheduling.MaxSchedules,
		"TILECAST_MAX_SCHEDULE_TARGETS":       cfg.Scheduling.MaxTargetsPerSchedule,
		"TILECAST_SCHEDULE_PREFETCH_DAYS":     cfg.Scheduling.PrefetchDays,
		"TILECAST_ENV":                        cfg.Environment,
		"TILECAST_LOG_LEVEL":                  cfg.LogLevel,
		"TILECAST_SESSION_TTL":                cfg.SessionTTL,
		"TILECAST_FONT_CATALOG_ENABLED":       cfg.FontCatalogEnabled,
		"TILECAST_MOSAIC_DISABLED":            cfg.Mosaic.Disabled,
		"TILECAST_SECRETS_KEY_FILE":           cfg.SecretsKeyFile,
	}
	for i := range variables {
		v := &variables[i]
		if v.Secret {
			continue
		}
		if value, ok := effective[v.Name]; ok {
			v.Value = fmt.Sprint(value)
		}
		if v.Name == "TILECAST_SESSION_TTL" {
			if duration, err := time.ParseDuration(v.Default); err == nil {
				v.Default = duration.String()
			}
		}
	}
	return variables
}
