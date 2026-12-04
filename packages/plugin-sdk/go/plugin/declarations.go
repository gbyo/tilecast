package plugin

import (
	"fmt"
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"slices"
	"strings"
)

// CheckDeclarations compares what a plugin implements with what its manifest
// declares, so the manifest is an honest description of the plugin. The host
// refuses to start a plugin that fails it, and plugintest.Conformance runs it
// in the plugin's own tests.
func CheckDeclarations(p Plugin) error {
	m := p.Manifest()
	fail := func(format string, args ...any) error {
		return fmt.Errorf("plugin %s: %s", m.ID, fmt.Sprintf(format, args...))
	}
	if err := m.Validate(); err != nil {
		return err
	}
	_, projectsManifest := p.(ManifestProjector)
	_, projectsState := p.(PlayerStateProjector)
	if m.APIVersion >= 3 {
		if err := checkV3Declarations(p, m); err != nil {
			return fail("%v", err)
		}
	} else if m.APIVersion >= 2 {
		if projectsManifest && (m.Player == nil || len(m.Player.V1ManifestTypes) == 0) {
			return fail("implements the Plugin API 1 ManifestProjector without declaring player.v1ManifestTypes; a Plugin API 2 plugin projects Player state with PlayerStateProjector")
		}
		if m.Player != nil && len(m.Player.V1ManifestTypes) > 0 && !projectsManifest {
			return fail("declares player.v1ManifestTypes but does not implement ManifestProjector for Players without Plugin API 2")
		}
		if projectsState && m.Player == nil {
			return fail("projects Player state without declaring a player contribution")
		}
		if m.Player != nil && !projectsState {
			return fail("declares a player contribution but does not implement PlayerStateProjector, so no Player would ever activate it")
		}
	}

	if ceiling, ok := p.(TakeoverClassCeiling); ok {
		class := ceiling.MaximumTakeoverClass()
		if !class.Valid() {
			return fail("declares an unknown maximum Takeover class %q", class)
		}
		if class == TakeoverLifeSafety {
			return fail("declares the life_safety Takeover class, which needs an Owner-enabled life-safety integration that Tilecast does not provide yet")
		}
	}
	if _, ok := p.(WorkerProvider); ok && !m.Capabilities.BackgroundWorkers {
		return fail("runs background workers without declaring capabilities.backgroundWorkers")
	}
	if provider, ok := p.(DataSourceProvider); ok {
		if err := checkDataSourceProvider(m, provider); err != nil {
			return err
		}
	}
	if provider, ok := p.(RouteProvider); ok {
		if m.API == nil {
			return fail("registers routes without declaring api.basePaths")
		}
		routes, err := CollectRoutes(m, provider)
		if err != nil {
			return err
		}
		for _, route := range routes {
			for _, generated := range GeneratedRoutes(m) {
				if route.Method == generated.Method && RoutePatternsOverlap(route.Pattern, generated.Pattern) {
					return fail("route %s %s overlaps the host's generated route %s %s", route.Method, route.Pattern, generated.Method, generated.Pattern)
				}
			}
		}
	}
	if migrator, ok := p.(Migrator); ok && migrator.Migrations() != nil {
		if err := checkMigrations(migrator.Migrations()); err != nil {
			return fail("%v", err)
		}
	}
	return nil
}

// Route is one registered plugin route.
type Route struct {
	Method    string
	Pattern   string
	Access    Access
	RateLimit RateLimit
	Handler   Handler
}

var routeSegment = regexp.MustCompile(`^(?:[a-z0-9][a-z0-9._-]*|\{[a-zA-Z][a-zA-Z0-9]*\})$`)

type routeRecorder struct {
	manifest Manifest
	routes   []Route
	err      error
}

func (c *routeRecorder) Handle(method, pattern string, access Access, handler Handler) {
	c.HandleWithRateLimit(method, pattern, access, RateLimitNone, handler)
}

func (c *routeRecorder) HandleWithRateLimit(method, pattern string, access Access, rateLimit RateLimit, handler Handler) {
	if c.err != nil {
		return
	}
	fail := func(format string, args ...any) {
		c.err = fmt.Errorf("plugin %s: %s %s: %s", c.manifest.ID, method, pattern, fmt.Sprintf(format, args...))
	}
	switch method {
	case http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete, http.MethodHead:
	default:
		fail("unsupported method")
		return
	}
	if !access.Valid() {
		fail("no access level")
		return
	}
	if access.IsCapability() {
		if err := c.manifest.checkRouteCapability(access.Capability()); err != nil {
			fail("%v", err)
			return
		}
	}
	if access.IsKiosk() && !c.manifest.KioskCapability(access.Capability()) {
		fail("AccessKiosk(%q) names no capability that a kiosk page of the manifest offers", access.Capability())
		return
	}
	if access == AccessViewer && method != http.MethodGet && method != http.MethodHead {
		fail("changes state with viewer access")
		return
	}
	if handler == nil {
		fail("no handler")
		return
	}
	if rateLimit != RateLimitNone && rateLimit != RateLimitOperations {
		fail("unsupported rate limit %q", rateLimit)
		return
	}
	for _, segment := range strings.Split(strings.TrimPrefix(pattern, "/"), "/") {
		if !routeSegment.MatchString(segment) {
			fail("unsupported segment %q; use plain segments and {name} parameters", segment)
			return
		}
	}
	inside := false
	for _, base := range c.manifest.API.BasePaths {
		if pattern == base || strings.HasPrefix(pattern, base+"/") {
			inside = true
		}
	}
	if !inside {
		fail("outside api.basePaths")
		return
	}
	// Within one plugin a literal may sit beside a parameter (the router
	// prefers the literal, and the plugin owns both), but two patterns with
	// one shape are the same route.
	for _, existing := range c.routes {
		if existing.Method == method && RouteShape(existing.Pattern) == RouteShape(pattern) {
			fail("registered twice (as %s)", existing.Pattern)
			return
		}
	}
	c.routes = append(c.routes, Route{Method: method, Pattern: pattern, Access: access, RateLimit: rateLimit, Handler: handler})
}

// CollectRoutes records and validates a plugin's routes. Patterns are below
// /api/v1 and must start with one of the manifest's api.basePaths.
func CollectRoutes(m Manifest, provider RouteProvider) ([]Route, error) {
	if m.API == nil {
		return nil, fmt.Errorf("plugin %s: registers routes without declaring api.basePaths", m.ID)
	}
	recorder := &routeRecorder{manifest: m}
	provider.Routes(recorder)
	return recorder.routes, recorder.err
}

// ProviderIDPattern is the stored shape of a plugin-owned Data Source
// provider identifier. The host enforces it again at composition, so a
// malformed contribution fails startup even when declaration checks are
// skipped.
var ProviderIDPattern = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)

var canonicalParamSegment = regexp.MustCompile(`^:[a-zA-Z][a-zA-Z0-9]*$`)

// checkDataSourceProvider validates the generic parts of a Data Source
// provider contribution: the stored provider identity, the gallery wording,
// and the canonical authoring routes against the plugin's declared Studio
// route ownership. Cross-plugin uniqueness and collisions with static core
// providers are composition checks the host runs at startup.
func checkDataSourceProvider(m Manifest, provider DataSourceProvider) error {
	fail := func(format string, args ...any) error {
		return fmt.Errorf("plugin %s: %s", m.ID, fmt.Sprintf(format, args...))
	}
	id := provider.ProviderID()
	if !ProviderIDPattern.MatchString(id) {
		return fail("malformed data source provider id %q: must match %s", id, ProviderIDPattern)
	}
	label, group, description := provider.Catalog()
	if strings.TrimSpace(label) == "" || strings.TrimSpace(group) == "" || strings.TrimSpace(description) == "" {
		return fail("data source provider %q needs a catalog label, group, and description", id)
	}
	for _, field := range []struct{ name, route string }{
		{"canonical editor", provider.CanonicalEditor()},
		{"canonical creator", provider.CanonicalCreator()},
	} {
		if field.route == "" {
			continue
		}
		if m.Studio == nil {
			return fail("data source provider %q names a %s route %q without declaring studio routes", id, field.name, field.route)
		}
		if err := checkCanonicalRoute(field.name, field.route, m.Studio); err != nil {
			return fail("%v", err)
		}
	}
	return nil
}

// checkCanonicalRoute requires a provider's canonical authoring route to be
// an absolute Studio path inside the plugin's declared route ownership: its
// management route, one of its additional routes, or below either. A single
// ":id" style parameter segment is allowed for the instance route.
func checkCanonicalRoute(field, route string, studio *StudioEntry) error {
	if !strings.HasPrefix(route, "/") || strings.Contains(route, "//") {
		return fmt.Errorf("data source %s route %q must be an absolute Studio path", field, route)
	}
	normalized := []string{}
	for _, segment := range strings.Split(strings.TrimPrefix(route, "/"), "/") {
		if canonicalParamSegment.MatchString(segment) {
			segment = "x"
		} else if !routeSegment.MatchString(segment) {
			return fmt.Errorf("data source %s route %q has unsupported segment %q", field, route, segment)
		}
		normalized = append(normalized, segment)
	}
	concrete := "/" + strings.Join(normalized, "/")
	owned := []string{studio.Route}
	owned = append(owned, studio.AdditionalRoutes...)
	for _, base := range owned {
		if concrete == base || strings.HasPrefix(concrete, base+"/") {
			return nil
		}
	}
	return fmt.Errorf("data source %s route %q is outside the plugin's declared studio routes", field, route)
}

var migrationFile = regexp.MustCompile(`^\d{5}_[a-z0-9_]+\.sql$`)

func checkMigrations(fsys fs.FS) error {
	entries, err := fs.ReadDir(fsys, ".")
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if entry.IsDir() || path.Ext(entry.Name()) != ".sql" {
			continue
		}
		if !migrationFile.MatchString(entry.Name()) {
			return fmt.Errorf("migration %s is not named NNNNN_snake_case.sql", entry.Name())
		}
		content, err := fs.ReadFile(fsys, entry.Name())
		if err != nil {
			return err
		}
		text := string(content)
		if !strings.Contains(text, "-- +goose Up") || !strings.Contains(text, "-- +goose Down") {
			return fmt.Errorf("migration %s needs -- +goose Up and -- +goose Down sections", entry.Name())
		}
	}
	return nil
}

// checkV3Declarations holds a Plugin Manifest API 3 plugin to the hooks its
// declarations need, and its hooks to the declarations they need.
func checkV3Declarations(p Plugin, m Manifest) error {
	_, projectsManifest := p.(ManifestProjector)
	_, projectsState := p.(PlayerStateProjector)
	_, projectsInstances := p.(InstanceProjector)
	_, validates := p.(InstanceValidator)
	_, validatesSettings := p.(SettingsValidator)
	declaresSettings := m.Settings != nil && (len(m.Settings.Organization) > 0 || len(m.Settings.Screen) > 0)
	_, consumes := p.(ServiceConsumer)
	_, handlesEvents := p.(EventHandler)
	subscribes := m.Events != nil && len(m.Events.Subscribes) > 0
	_, handlesWebhooks := p.(WebhookHandler)
	_, verifiesWebhooks := p.(WebhookVerifier)
	_, deliversNotifications := p.(NotificationChannelProvider)
	_, reportsChannels := p.(NotificationChannelStatus)
	_, checksContent := p.(ContentChecker)
	channels, checks := len(m.NotificationChannels()) > 0, len(m.ContentChecks()) > 0
	verifyScheme, deliveredWebhooks := false, false
	for _, webhook := range m.Webhooks {
		verifyScheme = verifyScheme || (webhook.Signature != nil && webhook.Signature.Scheme == SignatureVerify)
		// A public webhook's requests go to moderation, not to the plugin.
		deliveredWebhooks = deliveredWebhooks || webhook.Authentication != WebhookAuthPublic
	}
	_, handlesTimers := p.(TimerHandler)
	schedulesTimers := slices.Contains(m.Services, "timers.schedule@1")
	_, handlesModeration := p.(ModerationHandler)
	_, handlesPersonalData := p.(PersonalDataHandler)
	ownsPersonalData := m.PersonalData != nil && m.PersonalData.RetentionDays > 0
	_, handlesReports := p.(PlayerReportHandler)
	sendsReports := m.RequestsPlayerService(PlayerReportService)
	screens := false
	for _, kind := range m.Instances {
		screens = screens || kind.Targeting == TargetingScreens
	}
	switch {
	case len(m.Moderation) > 0 && !handlesModeration:
		return fmt.Errorf("declares moderation queues but does not implement ModerationHandler, so no decision could be recorded")
	case len(m.Moderation) == 0 && handlesModeration:
		return fmt.Errorf("implements ModerationHandler without declaring a moderation queue")
	case ownsPersonalData && !handlesPersonalData:
		return fmt.Errorf("declares personalData.retentionDays but does not implement PersonalDataHandler, so nothing would purge it")
	case !ownsPersonalData && handlesPersonalData:
		return fmt.Errorf("implements PersonalDataHandler without declaring personalData.retentionDays")
	case sendsReports && !handlesReports:
		return fmt.Errorf("requests player.report@1 but does not implement PlayerReportHandler, so no report could be delivered")
	case !sendsReports && handlesReports:
		return fmt.Errorf("implements PlayerReportHandler without a Player contribution that requests player.report@1")
	case projectsManifest:
		return fmt.Errorf("implements ManifestProjector; a Plugin Manifest API 3 plugin returns Plugin API 1 entries as InstanceProjection.Legacy")
	case projectsInstances && m.Player == nil:
		return fmt.Errorf("implements InstanceProjector without declaring a player contribution")
	case projectsInstances && !screens:
		return fmt.Errorf("implements InstanceProjector without an instance kind that targets screens")
	case m.Player != nil && !projectsInstances && !projectsState:
		return fmt.Errorf("declares a player contribution but implements neither InstanceProjector nor PlayerStateProjector, so no Player would ever activate it")
	case m.Player != nil && len(m.Player.V1ManifestTypes) > 0 && !projectsInstances:
		return fmt.Errorf("declares player.v1ManifestTypes but does not implement InstanceProjector, which returns the Plugin API 1 entries")
	case len(m.Instances) == 0 && implementsDemoInstances(p):
		return fmt.Errorf("implements InstanceDemoSeeder without declaring instances")
	case validates && len(m.Instances) == 0:
		return fmt.Errorf("implements InstanceValidator without declaring instances")
	case validatesSettings && !declaresSettings:
		return fmt.Errorf("implements SettingsValidator without declaring settings")
	case consumes && len(m.Services) == 0:
		return fmt.Errorf("implements ServiceConsumer without declaring services")
	case !consumes && len(m.Services) > 0:
		return fmt.Errorf("declares services but does not implement ServiceConsumer to receive its client")
	case subscribes && !handlesEvents:
		return fmt.Errorf("subscribes to events but does not implement EventHandler")
	case handlesEvents && !subscribes:
		return fmt.Errorf("implements EventHandler without subscribing to an event")
	case deliveredWebhooks && !handlesWebhooks:
		return fmt.Errorf("declares webhooks but does not implement WebhookHandler")
	case handlesWebhooks && !deliveredWebhooks:
		return fmt.Errorf("implements WebhookHandler without declaring a webhook that is not public")
	case verifyScheme && !verifiesWebhooks:
		return fmt.Errorf("declares a webhook with signature scheme verify but does not implement WebhookVerifier")
	case verifiesWebhooks && !verifyScheme:
		return fmt.Errorf("implements WebhookVerifier without a webhook of signature scheme verify")
	case channels && !deliversNotifications:
		return fmt.Errorf("declares notification channels but does not implement NotificationChannelProvider")
	case (deliversNotifications || reportsChannels) && !channels:
		return fmt.Errorf("implements a notification channel hook without declaring providers.notifications.channels")
	case checks && !checksContent:
		return fmt.Errorf("declares content checks but does not implement ContentChecker")
	case checksContent && !checks:
		return fmt.Errorf("implements ContentChecker without declaring providers.contentHealth.checks")
	case schedulesTimers && !handlesTimers:
		return fmt.Errorf("declares timers.schedule@1 but does not implement TimerHandler, so no timer would ever run")
	case handlesTimers && !schedulesTimers:
		return fmt.Errorf("implements TimerHandler without declaring timers.schedule@1")
	}
	return nil
}

// GeneratedRoute is a dashboard route the host mounts for a Plugin
// Manifest API 3 plugin, below /api/v1.
type GeneratedRoute struct {
	Method  string
	Pattern string
}

// GeneratedRoutes lists the routes the host mounts for a Plugin Manifest
// API 3 plugin's settings and instance kinds, below its first API base path.
func GeneratedRoutes(m Manifest) []GeneratedRoute {
	base := m.APIBasePath()
	if m.APIVersion < 3 || base == "" {
		return nil
	}
	out := []GeneratedRoute{}
	if m.Settings != nil && len(m.Settings.Organization) > 0 {
		out = append(out, GeneratedRoute{http.MethodGet, base + "/settings/organization"}, GeneratedRoute{http.MethodPut, base + "/settings/organization"})
	}
	if m.Settings != nil && len(m.Settings.Screen) > 0 {
		out = append(out, GeneratedRoute{http.MethodGet, base + "/settings/screens/{screenId}"}, GeneratedRoute{http.MethodPut, base + "/settings/screens/{screenId}"})
	}
	for _, kind := range m.Instances {
		collection := base + "/" + kind.Path
		out = append(out,
			GeneratedRoute{http.MethodGet, collection}, GeneratedRoute{http.MethodPost, collection},
			GeneratedRoute{http.MethodGet, collection + "/{id}"}, GeneratedRoute{http.MethodPut, collection + "/{id}"},
			GeneratedRoute{http.MethodDelete, collection + "/{id}"})
	}
	return out
}

func implementsDemoInstances(p Plugin) bool {
	_, ok := p.(InstanceDemoSeeder)
	return ok
}
