// Package studionav serves Studio's navigation catalog to native clients
// that have not loaded Studio.
//
// manifest.json is generated from Studio's route metadata, plugin
// secondary-navigation contributions, and navigation translations by
// apps/dashboard/src/navigation/navigationManifest.test.ts. Do not edit it:
// run `npm run studio-navigation:generate`. The Server only filters the
// manifest for a caller and localizes it.
package studionav

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"sync"

	"golang.org/x/text/language"
)

//go:embed manifest.json
var manifestJSON []byte

// SchemaVersion is the version of the manifest this package reads.
const SchemaVersion = 1

// Manifest is the generated description of every Studio destination.
type Manifest struct {
	SchemaVersion int           `json:"schemaVersion"`
	Languages     []string      `json:"languages"`
	Groups        []Group       `json:"groups"`
	Destinations  []Destination `json:"destinations"`
	PluginItems   []PluginItem  `json:"pluginItems"`
}

// Group is one of Studio's semantic navigation groups.
type Group struct {
	ID        string            `json:"id"`
	Placement string            `json:"placement"`
	Labels    map[string]string `json:"labels,omitempty"`
}

// Destination is one core Studio destination.
type Destination struct {
	ID        string `json:"id"`
	Group     string `json:"group"`
	Path      string `json:"path"`
	Icon      string `json:"icon"`
	Order     int    `json:"order"`
	Placement string `json:"placement"`
	// Requirement holds one capability group for each route on the path
	// that declares one. The caller needs one capability of every group.
	Requirement [][]string        `json:"requirement"`
	Labels      map[string]string `json:"labels"`
}

// PluginItem is one plugin secondary-navigation contribution.
type PluginItem struct {
	ID       string `json:"id"`
	PluginID string `json:"pluginId"`
	Path     string `json:"path"`
	Icon     string `json:"icon"`
	Order    int    `json:"order"`
	// StudioVisibility marks an item whose visibility Studio decides with a
	// query of its own. The Server cannot decide it and leaves it out.
	StudioVisibility bool              `json:"studioVisibility"`
	Labels           map[string]string `json:"labels"`
}

// Caller is what the Server knows about the account that asks.
type Caller struct {
	// Can reports whether the caller holds a capability.
	Can func(capability string) bool
	// InstalledPlugins reports whether a plugin is installed.
	InstalledPlugins func(pluginID string) bool
}

// Catalog is the navigation document for one caller.
type Catalog struct {
	SchemaVersion int            `json:"schemaVersion"`
	Language      string         `json:"language"`
	Groups        []CatalogGroup `json:"groups"`
	Features      []string       `json:"features"`
}

// CatalogGroup is a group with the destinations the caller may use.
type CatalogGroup struct {
	ID           string               `json:"id"`
	Title        string               `json:"title,omitempty"`
	Placement    string               `json:"placement"`
	Destinations []CatalogDestination `json:"destinations"`
}

// CatalogDestination is one destination, localized.
type CatalogDestination struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Icon      string `json:"icon"`
	Path      string `json:"path"`
	Placement string `json:"placement"`
}

var (
	loadOnce   sync.Once
	loaded     Manifest
	loadErr    error
	pathRule   = regexp.MustCompile(`^/[A-Za-z0-9._~/-]*$`)
	idRule     = regexp.MustCompile(`^[a-z0-9][a-z0-9:._-]{0,127}$`)
	iconRule   = regexp.MustCompile(`^[a-z][a-z0-9-]{0,63}$`)
	pluginRule = regexp.MustCompile(`^plugin:[a-z0-9_-]+:[a-z0-9][a-z0-9-]*$`)
)

// Load returns the embedded manifest. It is parsed and validated once.
func Load() (Manifest, error) {
	loadOnce.Do(func() { loaded, loadErr = Parse(manifestJSON) })
	return loaded, loadErr
}

// Parse reads and validates a manifest.
func Parse(raw []byte) (Manifest, error) {
	var manifest Manifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return Manifest{}, fmt.Errorf("studionav: %w", err)
	}
	return manifest, manifest.validate()
}

func (m Manifest) validate() error {
	if m.SchemaVersion != SchemaVersion {
		return fmt.Errorf("studionav: schema version %d, want %d", m.SchemaVersion, SchemaVersion)
	}
	if len(m.Languages) == 0 || m.Languages[0] != "en" {
		return fmt.Errorf("studionav: English must be the first language")
	}
	groups := map[string]bool{}
	for _, group := range m.Groups {
		groups[group.ID] = true
	}
	seen := map[string]bool{}
	check := func(id, path, icon string, labels map[string]string) error {
		switch {
		case !idRule.MatchString(id):
			return fmt.Errorf("studionav: invalid destination id %q", id)
		case seen[id]:
			return fmt.Errorf("studionav: destination %q is declared twice", id)
		case !pathRule.MatchString(path) || strings.Contains(path, "//") || strings.Contains(path, "/.") || strings.HasPrefix(path, "/__native"):
			return fmt.Errorf("studionav: destination %q has invalid path %q", id, path)
		case !iconRule.MatchString(icon):
			return fmt.Errorf("studionav: destination %q has invalid icon %q", id, icon)
		case strings.TrimSpace(labels["en"]) == "":
			return fmt.Errorf("studionav: destination %q has no English label", id)
		}
		seen[id] = true
		return nil
	}
	for _, destination := range m.Destinations {
		if err := check(destination.ID, destination.Path, destination.Icon, destination.Labels); err != nil {
			return err
		}
		if !groups[destination.Group] {
			return fmt.Errorf("studionav: destination %q names unknown group %q", destination.ID, destination.Group)
		}
		if destination.Placement != "primary" && destination.Placement != "more" {
			return fmt.Errorf("studionav: destination %q has invalid placement %q", destination.ID, destination.Placement)
		}
	}
	for _, item := range m.PluginItems {
		if !pluginRule.MatchString(item.ID) || !strings.HasPrefix(item.ID, "plugin:"+item.PluginID+":") {
			return fmt.Errorf("studionav: invalid plugin destination id %q", item.ID)
		}
		if err := check(item.ID, item.Path, item.Icon, item.Labels); err != nil {
			return err
		}
	}
	if !groups["secondary"] {
		return fmt.Errorf("studionav: the secondary group is missing")
	}
	return nil
}

// Language chooses the catalog language: the account's stored preference
// when it names a manifest language, otherwise the best match for the
// request's Accept-Language header, otherwise English.
func (m Manifest) Language(preference, acceptLanguage string) string {
	for _, candidate := range m.Languages {
		if candidate == preference {
			return candidate
		}
	}
	tags := make([]language.Tag, 0, len(m.Languages))
	for _, code := range m.Languages {
		tags = append(tags, language.Make(code))
	}
	desired, _, err := language.ParseAcceptLanguage(acceptLanguage)
	if err != nil || len(desired) == 0 {
		return m.Languages[0]
	}
	_, index, confidence := language.NewMatcher(tags).Match(desired...)
	if confidence == language.No {
		return m.Languages[0]
	}
	return m.Languages[index]
}

// Resolve filters the manifest for a caller and localizes it.
func (m Manifest) Resolve(caller Caller, lang string, features []string) Catalog {
	label := func(labels map[string]string) string {
		if value := labels[lang]; value != "" {
			return value
		}
		return labels["en"]
	}
	type entry struct {
		order       int
		destination CatalogDestination
	}
	entries := map[string][]entry{}
	for _, destination := range m.Destinations {
		if !met(destination.Requirement, caller.Can) {
			continue
		}
		entries[destination.Group] = append(entries[destination.Group], entry{destination.Order, CatalogDestination{
			ID: destination.ID, Title: label(destination.Labels), Icon: destination.Icon,
			Path: destination.Path, Placement: destination.Placement,
		}})
	}
	if caller.Can("plugins.use") {
		for _, item := range m.PluginItems {
			if item.StudioVisibility || caller.InstalledPlugins == nil || !caller.InstalledPlugins(item.PluginID) {
				continue
			}
			entries["secondary"] = append(entries["secondary"], entry{item.Order, CatalogDestination{
				ID: item.ID, Title: label(item.Labels), Icon: item.Icon, Path: item.Path, Placement: "more",
			}})
		}
	}
	catalog := Catalog{SchemaVersion: SchemaVersion, Language: lang, Groups: []CatalogGroup{}, Features: append([]string{}, features...)}
	for _, group := range m.Groups {
		items := entries[group.ID]
		if len(items) == 0 {
			continue
		}
		// Stable, so equal orders keep core destinations before plugin items.
		sort.SliceStable(items, func(i, j int) bool { return items[i].order < items[j].order })
		out := CatalogGroup{ID: group.ID, Placement: group.Placement, Destinations: make([]CatalogDestination, 0, len(items))}
		if group.Labels != nil {
			out.Title = label(group.Labels)
		}
		for _, item := range items {
			out.Destinations = append(out.Destinations, item.destination)
		}
		catalog.Groups = append(catalog.Groups, out)
	}
	return catalog
}

// met applies Studio's requirement rule: one capability of every group.
func met(requirement [][]string, can func(string) bool) bool {
	for _, group := range requirement {
		satisfied := len(group) == 0
		for _, capability := range group {
			if can(capability) {
				satisfied = true
				break
			}
		}
		if !satisfied {
			return false
		}
	}
	return true
}
