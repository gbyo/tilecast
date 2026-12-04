package plugin

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
)

// AccessDeclaration is the access a Plugin Manifest API 3 plugin adds to the
// installation: plugin capabilities that roles can hold. See
// docs/adr/plugin-access-and-sessions.md.
type AccessDeclaration struct {
	Capabilities []CapabilityDeclaration `json:"capabilities,omitempty"`
	// Kiosks are the pages a shared device can show without a personal
	// account. An Owner or Administrator enrolls a kiosk for one of them.
	Kiosks []KioskPageDeclaration `json:"kiosks,omitempty"`
}

// KioskPageDeclaration is one page a kiosk can show.
type KioskPageDeclaration struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Description string `json:"description,omitempty"`
	// Route is the Studio standalone route (topLevel, with kiosk: true in
	// the plugin's Studio definition) that the kiosk shell renders.
	Route string `json:"route"`
	// Capabilities are the short names of this plugin's capabilities that a
	// kiosk of this page may hold. An operator picks a subset. A kiosk never
	// holds a core capability.
	Capabilities []string `json:"capabilities"`
	// InstanceKind, when set, makes the operator pick one instance of this
	// kind for the kiosk.
	InstanceKind string `json:"instanceKind,omitempty"`
}

// MaxKioskPages bounds the kiosk pages of one plugin.
const MaxKioskPages = 8

var kioskRoutePattern = regexp.MustCompile(`^/[a-z0-9][a-z0-9/-]{0,119}$`)

// KioskPage returns a declared kiosk page.
func (m Manifest) KioskPage(id string) (KioskPageDeclaration, bool) {
	if m.Access == nil {
		return KioskPageDeclaration{}, false
	}
	for _, page := range m.Access.Kiosks {
		if page.ID == id {
			return page, true
		}
	}
	return KioskPageDeclaration{}, false
}

// KioskCapability reports whether some kiosk page offers the capability.
func (m Manifest) KioskCapability(name string) bool {
	if m.Access == nil {
		return false
	}
	for _, page := range m.Access.Kiosks {
		for _, offered := range page.Capabilities {
			if offered == name {
				return true
			}
		}
	}
	return false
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
	if err := m.validateKiosks(); err != nil {
		return err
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

func (m Manifest) validateKiosks() error {
	if len(m.Access.Kiosks) > MaxKioskPages {
		return fmt.Errorf("access.kiosks declares %d pages; the limit is %d", len(m.Access.Kiosks), MaxKioskPages)
	}
	if len(m.Access.Kiosks) > 0 && (m.Studio == nil || m.Studio.Entrypoint == "") {
		return fmt.Errorf("access.kiosks needs a studio entrypoint that renders the pages")
	}
	seen := map[string]bool{}
	for _, page := range m.Access.Kiosks {
		where := "access.kiosks." + page.ID
		if !capabilityNamePattern.MatchString(page.ID) {
			return fmt.Errorf("access.kiosks: invalid id %q", page.ID)
		}
		if seen[page.ID] {
			return fmt.Errorf("access.kiosks: %q is declared twice", page.ID)
		}
		seen[page.ID] = true
		if err := bounded(where+".title", page.Title, 80); err != nil {
			return err
		}
		if len(page.Description) > 280 {
			return fmt.Errorf("%s.description is longer than 280 characters", where)
		}
		if !kioskRoutePattern.MatchString(page.Route) || page.Route == "/kiosk" || strings.HasPrefix(page.Route, "/kiosk/") {
			return fmt.Errorf("%s.route must be an absolute Studio path such as /now-serving/keypad, outside /kiosk", where)
		}
		if !slices.Contains(m.Studio.AdditionalRoutes, page.Route) {
			return fmt.Errorf("%s.route must be one of studio.additionalRoutes", where)
		}
		if len(page.Capabilities) == 0 {
			return fmt.Errorf("%s offers no capability", where)
		}
		offered := map[string]bool{}
		for _, name := range page.Capabilities {
			declared, ok := m.CapabilityByName(name)
			if !ok {
				return fmt.Errorf("%s offers %q, which is not a capability of this plugin", where, name)
			}
			if offered[name] {
				return fmt.Errorf("%s offers %q twice", where, name)
			}
			offered[name] = true
			for _, required := range declared.Requires {
				if strings.Contains(required, ".") {
					return fmt.Errorf("%s offers %q, which requires the core capability %q; a kiosk holds no core capability", where, name, required)
				}
			}
		}
		for _, name := range page.Capabilities {
			declared, _ := m.CapabilityByName(name)
			for _, required := range declared.Requires {
				if !offered[required] {
					return fmt.Errorf("%s offers %q but not its required capability %q", where, name, required)
				}
			}
		}
		if page.InstanceKind != "" {
			if _, ok := m.InstanceKindByName(page.InstanceKind); !ok {
				return fmt.Errorf("%s names instance kind %q, which the manifest does not declare", where, page.InstanceKind)
			}
		}
	}
	return nil
}
