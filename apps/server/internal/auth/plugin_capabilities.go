package auth

import (
	"context"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"sync"

	"github.com/jackc/pgx/v5"
)

// GroupPlugin holds plugin capabilities. Studio groups them by plugin.
const GroupPlugin CapabilityGroup = "plugin"

// PluginCapabilityPrefix starts every plugin capability key.
const PluginCapabilityPrefix = "plugin."

var pluginCapabilityKeyPattern = regexp.MustCompile(`^plugin\.[a-z0-9][a-z0-9._-]{0,126}$`)

// IsPluginCapabilityKey reports whether value has the shape of a plugin
// capability key. It says nothing about whether the key is defined.
func IsPluginCapabilityKey(value string) bool {
	return pluginCapabilityKeyPattern.MatchString(value)
}

// PluginCapability is a capability that a plugin declares. The core
// vocabulary stays closed: a plugin key exists only while a stored
// definition names it, and it grants something only while it is active,
// which is while a plugin that declares it is installed.
type PluginCapability struct {
	Key         Capability   `json:"key"`
	Plugin      string       `json:"plugin"`
	Title       string       `json:"title"`
	Description string       `json:"description"`
	Requires    []Capability `json:"requires"`
	Active      bool         `json:"active"`
}

// definition is the vocabulary entry of an active plugin capability. Every
// plugin capability requires plugins.use.
func (c PluginCapability) definition() CapabilityDefinition {
	requires := []Capability{CapPluginsUse}
	for _, requirement := range c.Requires {
		if requirement != CapPluginsUse {
			requires = append(requires, requirement)
		}
	}
	return CapabilityDefinition{Key: c.Key, Group: GroupPlugin, Requires: requires, Delegable: true}
}

// pluginCapabilities is the process view of the stored definitions. The
// plugin service loads it at startup and after every install and removal.
// One process serves one installation, so one view is enough.
var pluginCapabilities = struct {
	sync.RWMutex
	byKey map[Capability]PluginCapability
}{byKey: map[Capability]PluginCapability{}}

// SetPluginCapabilities replaces the process view of plugin capabilities.
func SetPluginCapabilities(definitions []PluginCapability) {
	byKey := make(map[Capability]PluginCapability, len(definitions))
	for _, definition := range definitions {
		byKey[definition.Key] = definition
	}
	pluginCapabilities.Lock()
	pluginCapabilities.byKey = byKey
	pluginCapabilities.Unlock()
}

// PluginCapabilities returns every known plugin capability, active or not,
// ordered by plugin and then key.
func PluginCapabilities() []PluginCapability {
	pluginCapabilities.RLock()
	out := make([]PluginCapability, 0, len(pluginCapabilities.byKey))
	for _, definition := range pluginCapabilities.byKey {
		out = append(out, definition)
	}
	pluginCapabilities.RUnlock()
	sort.Slice(out, func(i, j int) bool {
		if out[i].Plugin != out[j].Plugin {
			return out[i].Plugin < out[j].Plugin
		}
		return out[i].Key < out[j].Key
	})
	return out
}

// LookupPluginCapability returns a known plugin capability, active or not.
func LookupPluginCapability(key string) (PluginCapability, bool) {
	pluginCapabilities.RLock()
	defer pluginCapabilities.RUnlock()
	definition, ok := pluginCapabilities.byKey[Capability(key)]
	return definition, ok
}

func activePluginCapability(key Capability) (CapabilityDefinition, bool) {
	if !strings.HasPrefix(string(key), PluginCapabilityPrefix) {
		return CapabilityDefinition{}, false
	}
	pluginCapabilities.RLock()
	defer pluginCapabilities.RUnlock()
	definition, ok := pluginCapabilities.byKey[key]
	if !ok || !definition.Active {
		return CapabilityDefinition{}, false
	}
	return definition.definition(), true
}

func activePluginCapabilityKeys() []Capability {
	pluginCapabilities.RLock()
	defer pluginCapabilities.RUnlock()
	out := []Capability{}
	for key, definition := range pluginCapabilities.byKey {
		if definition.Active {
			out = append(out, key)
		}
	}
	return out
}

func inactivePluginCapabilityKeys() []string {
	pluginCapabilities.RLock()
	defer pluginCapabilities.RUnlock()
	out := []string{}
	for key, definition := range pluginCapabilities.byKey {
		if !definition.Active {
			out = append(out, string(key))
		}
	}
	sort.Strings(out)
	return out
}

// definitionOf returns the vocabulary entry of a core capability or an
// active plugin capability.
func definitionOf(key Capability) (CapabilityDefinition, bool) {
	if definition, ok := capabilityIndex[key]; ok {
		return definition, true
	}
	return activePluginCapability(key)
}

var pluginCapabilityLoadMu sync.Mutex

// LoadPluginCapabilities reads the stored definitions into the process view.
func LoadPluginCapabilities(ctx context.Context, db interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}) error {
	pluginCapabilityLoadMu.Lock()
	defer pluginCapabilityLoadMu.Unlock()
	rows, err := db.Query(ctx, `SELECT key, plugin, title, description, requires, active
		FROM plugin_capability_definitions`)
	if err != nil {
		return fmt.Errorf("load plugin capabilities: %w", err)
	}
	defer rows.Close()
	definitions := []PluginCapability{}
	for rows.Next() {
		var definition PluginCapability
		var key string
		var requires []string
		if err := rows.Scan(&key, &definition.Plugin, &definition.Title, &definition.Description, &requires, &definition.Active); err != nil {
			return fmt.Errorf("load plugin capabilities: %w", err)
		}
		definition.Key = Capability(key)
		definition.Requires = make([]Capability, 0, len(requires))
		for _, requirement := range requires {
			definition.Requires = append(definition.Requires, Capability(requirement))
		}
		definitions = append(definitions, definition)
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("load plugin capabilities: %w", err)
	}
	SetPluginCapabilities(definitions)
	return nil
}
