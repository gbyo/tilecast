package plugin

import (
	"fmt"
	"regexp"
	"strings"
)

// AccessDeclaration is the access a Plugin Manifest API 3 plugin adds to the
// installation: plugin capabilities that roles can hold. See
// docs/adr/plugin-access-and-sessions.md.
type AccessDeclaration struct {
	Capabilities []CapabilityDeclaration `json:"capabilities,omitempty"`
}

// CapabilityDeclaration is one plugin capability. Its key is
// plugin.<plugin id>.<name>, and the meaning of a key never changes: a plugin
// that needs another meaning declares another name.
type CapabilityDeclaration struct {
	Name        string `json:"name"`
	Title       string `json:"title"`
	Description string `json:"description"`
	// Requires lists other capabilities that must accompany this one: short
	// names of this plugin's capabilities, or full core capability keys such
	// as "screen.read". plugins.use is always required and is implied.
	Requires []string `json:"requires,omitempty"`
}

// MaxPluginCapabilities bounds the capabilities one plugin declares.
const MaxPluginCapabilities = 32

// PluginCapabilityPrefix starts every plugin capability key.
const PluginCapabilityPrefix = "plugin."

var (
	capabilityNamePattern = regexp.MustCompile(`^[a-z][a-z0-9_]{0,31}$`)
	coreCapabilityPattern = regexp.MustCompile(`^[a-z][a-z0-9_.]{1,63}$`)
)

// PluginCapabilityKey is the role capability key of a plugin capability.
func PluginCapabilityKey(pluginID, name string) string {
	return PluginCapabilityPrefix + pluginID + "." + name
}

// CapabilityByName returns a declared plugin capability.
func (m Manifest) CapabilityByName(name string) (CapabilityDeclaration, bool) {
	if m.Access == nil {
		return CapabilityDeclaration{}, false
	}
	for _, declared := range m.Access.Capabilities {
		if declared.Name == name {
			return declared, true
		}
	}
	return CapabilityDeclaration{}, false
}

// ResolveCapabilityReference turns a short name of this plugin or a full core
// key into a role capability key. A core key has a dot; a short name has
// none. A key of another plugin is refused.
func (m Manifest) ResolveCapabilityReference(reference string) (string, error) {
	if strings.HasPrefix(reference, PluginCapabilityPrefix) {
		return "", fmt.Errorf("capability %q names a plugin key; use the short name of a capability of this plugin", reference)
	}
	if strings.Contains(reference, ".") {
		if !coreCapabilityPattern.MatchString(reference) {
			return "", fmt.Errorf("capability %q is not a core capability key", reference)
		}
		return reference, nil
	}
	if _, ok := m.CapabilityByName(reference); !ok {
		return "", fmt.Errorf("capability %q is not declared in access.capabilities", reference)
	}
	return PluginCapabilityKey(m.ID, reference), nil
}

func (m Manifest) checkRouteCapability(reference string) error {
	_, err := m.ResolveCapabilityReference(reference)
	return err
}

func (m Manifest) validateAccess() error {
	if m.Access == nil {
		return nil
	}
	if len(m.Access.Capabilities) > MaxPluginCapabilities {
		return fmt.Errorf("access.capabilities declares %d capabilities; the limit is %d", len(m.Access.Capabilities), MaxPluginCapabilities)
	}
	seen := map[string]bool{}
	for _, declared := range m.Access.Capabilities {
		if !capabilityNamePattern.MatchString(declared.Name) {
			return fmt.Errorf("access.capabilities: invalid name %q", declared.Name)
		}
		if seen[declared.Name] {
			return fmt.Errorf("access.capabilities: %q is declared twice", declared.Name)
		}
		seen[declared.Name] = true
		if key := PluginCapabilityKey(m.ID, declared.Name); len(key) > 128 {
			return fmt.Errorf("access.capabilities: key %q is longer than 128 characters", key)
		}
		if err := bounded("access.capabilities."+declared.Name+".title", declared.Title, 80); err != nil {
			return err
		}
		if err := bounded("access.capabilities."+declared.Name+".description", declared.Description, 280); err != nil {
			return err
		}
	}
	for _, declared := range m.Access.Capabilities {
		requires := map[string]bool{}
		for _, reference := range declared.Requires {
			if reference == declared.Name {
				return fmt.Errorf("access.capabilities.%s requires itself", declared.Name)
			}
			if requires[reference] {
				return fmt.Errorf("access.capabilities.%s requires %q twice", declared.Name, reference)
			}
			requires[reference] = true
			if _, err := m.ResolveCapabilityReference(reference); err != nil {
				return fmt.Errorf("access.capabilities.%s: %w", declared.Name, err)
			}
		}
	}
	// A cycle of requirements could never be granted one step at a time.
	state := map[string]int{}
	var visit func(name string) error
	visit = func(name string) error {
		switch state[name] {
		case 1:
			return fmt.Errorf("access.capabilities: %q is part of a requirement cycle", name)
		case 2:
			return nil
		}
		state[name] = 1
		declared, _ := m.CapabilityByName(name)
		for _, reference := range declared.Requires {
			if !strings.Contains(reference, ".") {
				if err := visit(reference); err != nil {
					return err
				}
			}
		}
		state[name] = 2
		return nil
	}
	for _, declared := range m.Access.Capabilities {
		if err := visit(declared.Name); err != nil {
			return err
		}
	}
	return nil
}
