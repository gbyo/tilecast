package plugin

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
)

// APIVersion is the newest Tilecast Plugin API this SDK implements. A
// manifest whose apiVersion this release does not support is rejected at
// build time by pluginctl and at startup by the host.
const APIVersion = 3

// SupportedAPIVersions lists the Plugin API versions this release can load.
// Plugin API v1 is retired: Plugin API v2 and Plugin Manifest API 3 are
// supported. The Player keeps the v1 manifest entries that a version 2 or 3
// plugin declares in player.v1ManifestTypes for Players without the Plugin
// API 2 host.
var SupportedAPIVersions = []int{2, 3}

// Manifest is a parsed tilecast.plugin.json. It mirrors the Zod schema in
// packages/plugin-sdk/src/manifest.ts; the shared fixtures in
// packages/plugin-sdk/testdata/manifests keep both parsers in agreement.
type Manifest struct {
	Schema            string        `json:"$schema,omitempty"`
	APIVersion        int           `json:"apiVersion"`
	ID                string        `json:"id"`
	DefinitionVersion int           `json:"definitionVersion"`
	Name              string        `json:"name"`
	Description       string        `json:"description"`
	Category          string        `json:"category"`
	Icon              string        `json:"icon"`
	Maintainers       []string      `json:"maintainers"`
	Installable       *bool         `json:"installable,omitempty"`
	InstanceNoun      InstanceNoun  `json:"instanceNoun"`
	Requirements      []Requirement `json:"requirements,omitempty"`
	Uses              []string      `json:"uses,omitempty"`
	Capabilities      Capabilities  `json:"capabilities"`
	Server            *ServerEntry  `json:"server,omitempty"`
	Migrations        string        `json:"migrations,omitempty"`
	API               *APIEntry     `json:"api,omitempty"`
	Studio            *StudioEntry  `json:"studio,omitempty"`
	// Runtime is the retired Plugin API v1 Player declaration. It is kept
	// only so that a manifest that still has it gets a clear refusal.
	Runtime json.RawMessage `json:"runtime,omitempty"`
	// Player is the Plugin API v2 and API 3 Player contribution.
	Player *PlayerEntry `json:"player,omitempty"`
	Docs   *DocsEntry   `json:"docs,omitempty"`
	// Services are the Server services (name@version) the plugin's typed
	// client calls. Plugin Manifest API 3 only.
	Services []string `json:"services,omitempty"`
	// Settings are host-owned plugin settings. Plugin Manifest API 3 only.
	Settings *Settings `json:"settings,omitempty"`
	// Instances are host-owned instance kinds. Plugin Manifest API 3 only.
	Instances []InstanceKind `json:"instances,omitempty"`
	// Connections are host-owned outbound connections. Plugin Manifest API
	// 3 only.
	Connections []Connection `json:"connections,omitempty"`
	// Feeds are datasets the plugin publishes through feeds.publish@1.
	// Plugin Manifest API 3 only.
	Feeds []Feed `json:"feeds,omitempty"`
	// Events are the Server events the plugin publishes and receives.
	// Plugin Manifest API 3 only.
	Events *Events `json:"events,omitempty"`
	// Webhooks are the inbound endpoints the host owns for the plugin.
	// Plugin Manifest API 3 only.
	Webhooks []WebhookDeclaration `json:"webhooks,omitempty"`
	// Providers are the core provider slots the plugin fills. Plugin
	// Manifest API 3 only.
	Providers *Providers `json:"providers,omitempty"`
	// Access declares plugin capabilities that roles can hold. Plugin
	// Manifest API 3 only.
	Access *AccessDeclaration `json:"access,omitempty"`
	// Links are the public link kinds the plugin creates with
	// links.create@1. Plugin Manifest API 3 only.
	Links []LinkDeclaration `json:"links,omitempty"`
	// Moderation declares the host-owned review queues of untrusted input.
	// Plugin Manifest API 3 only.
	Moderation []ModerationQueue `json:"moderation,omitempty"`
	// PersonalData declares the personal data rights the plugin serves.
	// Plugin Manifest API 3 only.
	PersonalData *PersonalDataDeclaration `json:"personalData,omitempty"`
}

type InstanceNoun struct {
	Singular string `json:"singular"`
	Plural   string `json:"plural"`
}

// Requirement is advice shown before installation. It is never evaluated: a
// requirement a site cannot meet produces advice, not a refusal.
type Requirement struct {
	Kind        string `json:"kind"`
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
}

// Capabilities are machine-readable declarations. The host checks each
// contribution a plugin implements against them, so a plugin cannot, for
// example, run a background worker it never declared. PlayerManifest is a
// retired Plugin API v1 member, kept so that a manifest that still has it gets
// a clear refusal; a plugin declares Player state in Player.
type Capabilities struct {
	PlayerManifest    bool     `json:"playerManifest,omitempty"`
	BackgroundWorkers bool     `json:"backgroundWorkers,omitempty"`
	Network           []string `json:"network,omitempty"`
}

type ServerEntry struct {
	Entrypoint string `json:"entrypoint"`
}

type APIEntry struct {
	BasePaths []string `json:"basePaths"`
	OpenAPI   string   `json:"openapi,omitempty"`
}

type StudioEntry struct {
	Route string `json:"route"`
	// Entrypoint is the plugin's Studio module. A Plugin Manifest API 3
	// plugin may omit it when the host's generated pages are all it needs.
	Entrypoint string `json:"entrypoint,omitempty"`
	// AdditionalRoutes are absolute Studio routes outside /plugins/<id> the
	// plugin owns, such as a portal or inbox.
	AdditionalRoutes []string `json:"additionalRoutes,omitempty"`
}

// PlayerEntry is a Plugin API v2 Player contribution: the Player state the
// plugin consumes and the Shared Runtime and native parts that consume it.
type PlayerEntry struct {
	State   []PlayerStateDeclaration `json:"state"`
	Runtime *PlayerRuntimeEntry      `json:"runtime,omitempty"`
	Native  []NativeContribution     `json:"native,omitempty"`
	Events  []PlayerEventDeclaration `json:"events,omitempty"`
	// V1ManifestTypes are Plugin API v1 entry types the plugin still projects
	// with ManifestProjector for Players that do not host Plugin API v2. Its
	// Shared Runtime contribution consumes them too.
	V1ManifestTypes []string `json:"v1ManifestTypes,omitempty"`
}

// PlayerEventDeclaration is one ephemeral, typed event between a plugin's
// native and Shared Runtime parts. Source names the side that raises it.
type PlayerEventDeclaration struct {
	Name    string `json:"name"`
	Version int    `json:"version"`
	Source  string `json:"source"`
}

type PlayerStateDeclaration struct {
	Type    string `json:"type"`
	Version int    `json:"version"`
	// Untrusted marks state that can hold moderated input. The host limits
	// its validUntil to UntrustedValidity after each projection.
	Untrusted bool `json:"untrusted,omitempty"`
	// Sensitive marks state that holds personal data. The Server sends it
	// only to a Player that reports PlayerSensitiveStateCapability, which
	// keeps it in memory only; every other Player shows the plugin fallback.
	Sensitive bool `json:"sensitive,omitempty"`
}

// PlayerSensitiveStateCapability is what a Player reports when it keeps
// sensitive state in memory only, never writes it to its cache, and hides
// the plugin's surfaces from screenshots, previews, and Watch Live while it
// is shown. No Player host reports it yet (docs/plugin-api-v3.md).
const PlayerSensitiveStateCapability = "plugin.state.sensitive"

// ServiceRequests are name@version references to Player services. A Player
// that lacks a required service does not activate the contribution; a
// missing optional service is null to the contribution.
type ServiceRequests struct {
	Required []string `json:"required,omitempty"`
	Optional []string `json:"optional,omitempty"`
}

type PlayerRuntimeEntry struct {
	Entrypoint string                 `json:"entrypoint"`
	Services   ServiceRequests        `json:"services"`
	Surfaces   []SurfaceContribution  `json:"surfaces,omitempty"`
	Providers  []ProviderContribution `json:"providers,omitempty"`
}

// ProviderContribution is one presentation provider for
// player.presentation.provide@1.
type ProviderContribution struct {
	ID string `json:"id"`
}

// SurfaceContribution is one visual contribution for player.surface@1. Its
// tier is declared here and never chosen by a claim.
type SurfaceContribution struct {
	ID    string   `json:"id"`
	Slots []string `json:"slots"`
	Tier  string   `json:"tier"`
}

// NativeContribution names first-party native Player behavior that Player
// builds compile in and register through typed Player Core interfaces.
type NativeContribution struct {
	ID       string          `json:"id"`
	Services ServiceRequests `json:"services"`
}

type DocsEntry struct {
	Reference string    `json:"reference,omitempty"`
	Pages     []DocPage `json:"pages,omitempty"`
}

type DocPage struct {
	Source  string       `json:"source"`
	Slug    string       `json:"slug"`
	Label   string       `json:"label,omitempty"`
	Sidebar *DocsSidebar `json:"sidebar,omitempty"`
}

// DocsSidebar places a public docs page in one of the docs site's plugin
// sidebar groups.
type DocsSidebar struct {
	Group string `json:"group,omitempty"`
	Badge string `json:"badge,omitempty"`
}

// IsInstallable reports the manifest's installable flag, which defaults to true.
func (m Manifest) IsInstallable() bool {
	return m.Installable == nil || *m.Installable
}

// StudioRoute is the Studio route that manages the plugin, or "" when the
// plugin has no Studio pages.
func (m Manifest) StudioRoute() string {
	if m.Studio == nil {
		return ""
	}
	return m.Studio.Route
}

// ManifestTypes lists the Player manifest entry types the plugin owns: the
// distinct player.state types and player.v1ManifestTypes. Both share one
// namespace.
func (m Manifest) ManifestTypes() []string {
	if m.Player == nil {
		return nil
	}
	var types []string
	seen := map[string]bool{}
	add := func(kind string) {
		if !seen[kind] {
			seen[kind] = true
			types = append(types, kind)
		}
	}
	for _, state := range m.Player.State {
		add(state.Type)
	}
	for _, kind := range m.Player.V1ManifestTypes {
		add(kind)
	}
	return types
}

// PlayerStateVersions lists the versions of one v2 state type the plugin
// declares, or nil.
func (m Manifest) PlayerStateVersions(stateType string) []int {
	if m.Player == nil {
		return nil
	}
	var versions []int
	for _, state := range m.Player.State {
		if state.Type == stateType {
			versions = append(versions, state.Version)
		}
	}
	return versions
}

// PlayerFacing reports whether the Server sends Player manifest data for the
// plugin: a plugin with a player contribution.
func (m Manifest) PlayerFacing() bool {
	return m.Player != nil
}

// Conventional entry points. Each build finds plugin code by these fixed
// paths (the Go registry generator, and Vite import.meta.glob for Studio and
// the Player runtime), so a manifest may only name the path the build
// actually discovers.
const (
	ServerEntrypoint  = "./plugin.go"
	StudioEntrypoint  = "./studio/index.tsx"
	RuntimeEntrypoint = "./runtime/index.ts"
)

var (
	IDPattern           = regexp.MustCompile(`^[a-z][a-z0-9_]{0,79}$`)
	ContributionPattern = regexp.MustCompile(`^[a-z][a-z0-9-]{0,39}$`)
	EventNamePattern    = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)
	iconPattern         = regexp.MustCompile(`^[a-z][a-z0-9-]{0,39}$`)
	routePattern        = regexp.MustCompile(`^/[a-z0-9][a-z0-9/-]{0,119}$`)
	slugPattern         = regexp.MustCompile(`^[a-z0-9][a-z0-9/-]{0,119}$`)
	pathPattern         = regexp.MustCompile(`^\.(?:/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$`)
	maintainerPattern   = regexp.MustCompile(`^@[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:/[A-Za-z0-9][A-Za-z0-9._-]{0,99})?$`)
	hostnamePattern     = regexp.MustCompile(`^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$`)

	categories       = set("Display", "Automation", "Workflow", "Hardware")
	requirementKinds = set("platform", "hardware", "region", "network", "provider", "player")
	surfaceSlots     = set("strip.top", "strip.bottom", "corner.top-left", "corner.top-right",
		"corner.bottom-left", "corner.bottom-right", "overlay")
	surfaceTiers  = set("emergency", "live", "scheduled", "ambient")
	sidebarGroups = set("plugins", "review-and-collect")

	// ReservedPlayerEntryTypes are Player manifest entry types the host owns.
	// No plugin may use them as a manifest or state type.
	ReservedPlayerEntryTypes = set("plugin_state", "external_plugin")
)

// ParseManifest decodes and validates a tilecast.plugin.json. Unknown fields
// are rejected so a misspelled declaration fails the build rather than being
// ignored.
func ParseManifest(data []byte) (Manifest, error) {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	var manifest Manifest
	if err := decoder.Decode(&manifest); err != nil {
		return Manifest{}, fmt.Errorf("plugin manifest: %w", err)
	}
	if decoder.More() {
		return Manifest{}, errors.New("plugin manifest: trailing data")
	}
	if err := manifest.Validate(); err != nil {
		return Manifest{}, err
	}
	return manifest, nil
}

// Validate checks every rule the JSON Schema expresses.
func (m Manifest) Validate() error {
	fail := func(format string, args ...any) error {
		id := m.ID
		if id == "" {
			id = "<unnamed>"
		}
		return fmt.Errorf("plugin manifest %s: %s", id, fmt.Sprintf(format, args...))
	}
	if m.APIVersion == 1 {
		return fail("Plugin API v1 is retired; use Plugin Manifest API 3 (apiVersion 3)")
	}
	if !contains(SupportedAPIVersions, m.APIVersion) {
		return fail("apiVersion %d is not supported by this release", m.APIVersion)
	}
	if !IDPattern.MatchString(m.ID) {
		return fail("invalid id")
	}
	if m.DefinitionVersion < 1 {
		return fail("definitionVersion must be positive")
	}
	if err := bounded("name", m.Name, 80); err != nil {
		return fail("%v", err)
	}
	if err := bounded("description", m.Description, 280); err != nil {
		return fail("%v", err)
	}
	if !categories[m.Category] {
		return fail("unknown category %q", m.Category)
	}
	if !iconPattern.MatchString(m.Icon) {
		return fail("invalid icon %q", m.Icon)
	}
	if len(m.Maintainers) == 0 {
		return fail("at least one maintainer is required")
	}
	for _, maintainer := range m.Maintainers {
		if !maintainerPattern.MatchString(maintainer) {
			return fail("invalid maintainer %q", maintainer)
		}
	}
	if err := bounded("instanceNoun.singular", m.InstanceNoun.Singular, 40); err != nil {
		return fail("%v", err)
	}
	if err := bounded("instanceNoun.plural", m.InstanceNoun.Plural, 40); err != nil {
		return fail("%v", err)
	}
	for _, requirement := range m.Requirements {
		if !requirementKinds[requirement.Kind] {
			return fail("unknown requirement kind %q", requirement.Kind)
		}
		if err := bounded("requirement label", requirement.Label, 80); err != nil {
			return fail("%v", err)
		}
		if requirement.Description != "" {
			if err := bounded("requirement description", requirement.Description, 280); err != nil {
				return fail("%v", err)
			}
		}
	}
	for _, use := range m.Uses {
		if err := bounded("uses entry", use, 80); err != nil {
			return fail("%v", err)
		}
	}
	if m.APIVersion < 3 && (len(m.Services) > 0 || m.Settings != nil || len(m.Instances) > 0 || len(m.Connections) > 0 || len(m.Feeds) > 0 || m.Events != nil || len(m.Webhooks) > 0 || m.Providers != nil || m.Access != nil || len(m.Links) > 0 || len(m.Moderation) > 0 || m.PersonalData != nil) {
		return fail("services, settings, instances, connections, feeds, events, webhooks, providers, access, links, moderation, and personalData are Plugin Manifest API 3 members")
	}
	if m.APIVersion < 3 && m.RequestsPlayerService(PlayerReportService) {
		return fail("player.report@1 needs Plugin Manifest API 3")
	}
	switch m.APIVersion {
	case 3:
		if err := m.validateV3(); err != nil {
			return fail("%v", err)
		}
	case 2:
		if m.Capabilities.PlayerManifest {
			return fail("capabilities.playerManifest is a Plugin API 1 member; declare player.state instead")
		}
		if m.Runtime != nil {
			return fail("runtime is a Plugin API 1 member; declare a player contribution instead")
		}
		if err := m.Player.validate(); err != nil {
			return fail("%v", err)
		}
	}
	for _, host := range m.Capabilities.Network {
		if len(host) > 253 || !hostnamePattern.MatchString(host) {
			return fail("invalid network host %q", host)
		}
	}

	checkPath := func(field, value string) error {
		if !pathPattern.MatchString(value) {
			return fail("%s must be a ./relative path inside the plugin directory", field)
		}
		return nil
	}
	conventional := func(field, value, want string) error {
		if value != want {
			return fail("%s must be %s", field, want)
		}
		return nil
	}
	if m.Server != nil {
		if err := conventional("server.entrypoint", m.Server.Entrypoint, ServerEntrypoint); err != nil {
			return err
		}
	}
	if m.Migrations != "" {
		if err := checkPath("migrations", m.Migrations); err != nil {
			return err
		}
	}
	if m.API != nil {
		if len(m.API.BasePaths) == 0 {
			return fail("api.basePaths needs at least one path")
		}
		for _, base := range m.API.BasePaths {
			if !routePattern.MatchString(base) || strings.Contains(base, "//") {
				return fail("invalid api base path %q", base)
			}
		}
		if m.API.OpenAPI != "" {
			if err := checkPath("api.openapi", m.API.OpenAPI); err != nil {
				return err
			}
		}
	}
	if m.Studio != nil {
		if !routePattern.MatchString(m.Studio.Route) || strings.Contains(m.Studio.Route, "//") {
			return fail("invalid studio route %q", m.Studio.Route)
		}
		if m.Studio.Entrypoint != "" || m.APIVersion < 3 {
			if err := conventional("studio.entrypoint", m.Studio.Entrypoint, StudioEntrypoint); err != nil {
				return err
			}
		}
		for _, route := range m.Studio.AdditionalRoutes {
			if !routePattern.MatchString(route) || strings.Contains(route, "//") {
				return fail("invalid studio additional route %q", route)
			}
			if route == "/plugins" || strings.HasPrefix(route, "/plugins/") {
				return fail("studio additional route %q must not live below /plugins", route)
			}
		}
	}
	if m.Docs != nil {
		if len(m.Docs.Reference) > 200 {
			return fail("docs.reference is too long")
		}
		for _, page := range m.Docs.Pages {
			if err := checkPath("docs.pages.source", page.Source); err != nil {
				return err
			}
			if !slugPattern.MatchString(page.Slug) {
				return fail("invalid docs slug %q", page.Slug)
			}
			if page.Label != "" {
				if err := bounded("docs label", page.Label, 80); err != nil {
					return fail("%v", err)
				}
			}
			if page.Sidebar != nil {
				if page.Sidebar.Group != "" && !sidebarGroups[page.Sidebar.Group] {
					return fail("unknown docs sidebar group %q", page.Sidebar.Group)
				}
				if page.Sidebar.Badge != "" {
					if err := bounded("docs badge", page.Sidebar.Badge, 12); err != nil {
						return fail("%v", err)
					}
				}
			}
		}
	}
	return nil
}

func bounded(field, value string, max int) error {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" || len([]rune(trimmed)) > max {
		return fmt.Errorf("%s must be 1-%d characters", field, max)
	}
	return nil
}

func set(values ...string) map[string]bool {
	out := make(map[string]bool, len(values))
	for _, value := range values {
		out[value] = true
	}
	return out
}

func contains(values []int, value int) bool {
	for _, candidate := range values {
		if candidate == value {
			return true
		}
	}
	return false
}
