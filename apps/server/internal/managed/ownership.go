package managed

import (
	"slices"
	"strings"

	"github.com/tilecast/tilecast/apps/server/internal/config"
)

// Owner names who controls a deployment setting. Studio uses it to decide
// whether a setting is editable and how to explain it.
type Owner string

const (
	// OwnerInstallation: the Tilecast Supervisor sets the value from its
	// typed desired state. Only the Supervisor operations change it.
	OwnerInstallation Owner = "installation"
	// OwnerExternal: the host administrator set the value in the
	// environment of a Tilecast Container installation. Studio never
	// overwrites it.
	OwnerExternal Owner = "external"
	// OwnerDefault: nothing sets the value; the built-in default applies.
	OwnerDefault Owner = "default"
)

// Setting is one deployment setting as Studio shows it. Secret values are
// never included: Configured reports only whether one exists.
type Setting struct {
	Key     string `json:"key"`
	Section string `json:"section"`
	Owner   Owner  `json:"owner"`
	Secret  bool   `json:"secret"`
	// Value is the effective value. It is absent for a secret.
	Value *string `json:"value,omitempty"`
	// Default is the built-in value. It is absent for a secret.
	Default *string `json:"default,omitempty"`
	// Configured reports that the deployment sets the value. For a secret
	// it reports that a secret exists.
	Configured bool `json:"configured"`
	// MatchesDefault marks a configured value that only repeats the
	// built-in default.
	MatchesDefault bool `json:"matchesDefault"`
	// EditableThrough names the Studio operation that changes the
	// setting. It is empty for a setting Studio cannot change.
	EditableThrough string `json:"editableThrough,omitempty"`
	// RestartRequired: the Server reads the value at start, so a change
	// takes effect when the Server restarts.
	RestartRequired bool `json:"restartRequired"`
}

// Describe classifies the settings of a Server. managed reports a Managed
// deployment; editable lists the settings the Supervisor lets Studio
// change, from the handshake, or nil when the Supervisor is unreachable.
//
// The handshake lists variables owned by the Supervisor. Any other
// environment value is external and read-only. Without a handshake,
// conservatively treat configured Managed values as installation-owned.
func Describe(variables []config.Variable, managed bool, managedNames, editable []string) []Setting {
	settings := make([]Setting, 0, len(variables))
	for _, variable := range variables {
		setting := Setting{
			Key: variable.Name, Section: variable.Section, Secret: variable.Secret,
			Configured: variable.Set, RestartRequired: true,
		}
		if !variable.Secret {
			value, fallback := variable.Value, variable.Default
			setting.Value, setting.Default = &value, &fallback
			setting.MatchesDefault = variable.Set && value == fallback
		}
		owned := slices.ContainsFunc(managedNames, func(name string) bool {
			return strings.TrimSuffix(name, "_FILE") == variable.Name
		})
		switch {
		case managed && (owned || (managedNames == nil && variable.Set) || slices.Contains(editable, variable.Name)):
			setting.Owner = OwnerInstallation
		case variable.Set:
			setting.Owner = OwnerExternal
		default:
			setting.Owner = OwnerDefault
		}
		if managed && slices.Contains(editable, variable.Name) {
			setting.Owner = OwnerInstallation
			if strings.HasPrefix(variable.Name, "TILECAST_SMTP_") {
				setting.EditableThrough = "email"
			} else {
				setting.EditableThrough = "tuning"
			}
		}
		settings = append(settings, setting)
	}
	return settings
}
