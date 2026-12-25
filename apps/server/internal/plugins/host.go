package plugins

// The plugin host: the core side of the Tilecast Plugin API.
//
// Core owns installation, authorization, audit, manifest revisions, and
// migrations. A plugin owns its tables, status rules, removal rules, routes,
// and projections, and reaches core only through the plugin.Host services
// built here. The host never switches on a plugin's identity: it asks each
// plugin through the contribution interfaces the plugin chose to implement.

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/audit"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/authz"
	"github.com/tilecast/tilecast/apps/server/internal/targeting"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// hostedPlugin is one plugin instance owned by a Service.
type hostedPlugin struct {
	plugin     plugin.Plugin
	manifest   plugin.Manifest
	definition Definition
	// presentation is the release-owned Store listing for this plugin.
	presentation includedPresentation
	// pkg is set for an installed extension package. Its settings and
	// connection declarations come from the active installation.
	pkg *packageHosted
}

// Option configures a Service.
type Option func(*Service)

// WithLogger sets the logger plugins receive, tagged with their identifier.
func WithLogger(logger *slog.Logger) Option {
	return func(s *Service) { s.logger = logger }
}

// WithPlugins replaces the bundled plugins. Tests use it to host a plugin
// that is not part of the release.
func WithPlugins(bundle ...plugin.Plugin) Option {
	return func(s *Service) { s.bundle = bundle }
}

// WithClock replaces the server clock plugins receive.
func WithClock(clock plugin.Clock) Option {
	return func(s *Service) { s.clock = clock }
}

func WithTakeovers(service plugin.Takeovers) Option {
	return func(s *Service) { s.takeovers = service }
}
func WithManagedPresentations(service plugin.ManagedPresentations) Option {
	return func(s *Service) { s.managedPresentations = service }
}
func WithBackgroundJobs(gate plugin.BackgroundJobs) Option {
	return func(s *Service) { s.backgroundJobs = gate }
}

type backgroundGate func() bool

func (gate backgroundGate) Allowed() bool { return gate() }
func WithBackgroundJobsAllowed(allowed func() bool) Option {
	return WithBackgroundJobs(backgroundGate(allowed))
}
func WithPublicURL(url string) Option { return func(s *Service) { s.publicURL = url } }

// WithPublicVersion pins the release version Instance reports. It
// defaults to the running build; tests pin it.
func WithPublicVersion(version string) Option {
	return func(s *Service) { s.publicVersion = version }
}

type publicInstance struct {
	url     string
	version string
}

func (p publicInstance) PublicURL() string { return p.url }
func (p publicInstance) Version() string   { return p.version }

// ScreenLister projects live screens to shared non-secret facts. The
// devices domain implements it; the plugin host and external Tilecast
// services share the projection instead of each writing screen SQL.
type ScreenLister interface {
	PluginScreens(ctx context.Context, access *authz.ScreenAccess, query plugin.ScreenListQuery) (plugin.ScreenListResult, error)
	PluginScreen(ctx context.Context, id uuid.UUID) (plugin.ScreenFacts, error)
}

// WithScreens wires the fleet projection behind plugin.Screens.
func WithScreens(lister ScreenLister) Option {
	return func(s *Service) { s.screens = lister }
}

type systemClock struct{}

func (systemClock) Now() time.Time { return time.Now() }

// host builds the plugin set and initializes every plugin. A plugin whose
// declarations do not match what it implements is a release defect and
// panics here, exactly like an invalid manifest; the conformance tests
// report it first.
func (s *Service) host() {
	definitions := mustDefinitions(s.bundle)
	byID := map[string]Definition{}
	for _, definition := range definitions {
		byID[definition.ID] = definition
	}
	s.definitions = definitions
	s.hosted = make([]hostedPlugin, 0, len(s.bundle))
	for _, p := range s.bundle {
		manifest := p.Manifest()
		if err := plugin.CheckDeclarations(p); err != nil {
			panic(err)
		}
		s.hosted = append(s.hosted, hostedPlugin{
			plugin: p, manifest: manifest, definition: byID[manifest.ID],
			presentation: loadIncludedPresentation(p, manifest.ID),
		})
	}
	// Catalog order, so every generic loop is deterministic.
	sort.SliceStable(s.hosted, func(i, j int) bool {
		return strings.ToLower(s.hosted[i].definition.Name) < strings.ToLower(s.hosted[j].definition.Name)
	})
	for _, hosted := range s.hosted {
		if initializer, ok := hosted.plugin.(plugin.Initializer); ok {
			if err := initializer.Init(context.Background(), s.hostFor(hosted.manifest.ID)); err != nil {
				panic(fmt.Errorf("plugin %s: init: %w", hosted.manifest.ID, err))
			}
		}
		// Plugin Manifest API 3 features arrive through the service client,
		// never through new Host fields.
		if consumer, ok := hosted.plugin.(plugin.ServiceConsumer); ok && hosted.manifest.APIVersion >= 3 {
			consumer.UseServices(plugin.NewServices(hosted.manifest, serviceTransport{
				service: s, pluginID: hosted.manifest.ID, grants: grantsOf(hosted.manifest),
			}))
		}
	}
}

func (s *Service) hostFor(id string) plugin.Host {
	// The Data Sources service is bound to the provider ID the plugin
	// contributes. A plugin that contributes none receives a service that
	// refuses every provider-scoped call, so it cannot accidentally operate
	// on another plugin's rows.
	provider := ""
	var takeovers plugin.Takeovers
	if hosted, ok := s.hostedPlugin(id); ok {
		if contributor, ok := hosted.plugin.(plugin.DataSourceProvider); ok {
			provider = contributor.ProviderID()
		}
		takeovers = takeoversFor(s.takeovers, hosted.plugin)
	}
	return plugin.Host{
		DB:                   s.db,
		Logger:               s.logger.With("plugin", id),
		Installation:         installationService{service: s, id: id},
		Audit:                auditService{},
		Manifests:            manifestService{service: s, id: id},
		Targets:              targetService{db: s.db},
		Takeovers:            takeovers,
		ManagedPresentations: s.managedPresentations,
		BackgroundJobs:       s.backgroundJobs,
		Instance:             publicInstance{url: s.publicURL, version: s.publicVersion},
		Screens:              screenService{service: s},
		Organization:         organizationService{service: s},
		Clock:                s.clock,
		DataSources:          dataSourceService{db: s.db, invalidator: s.dsInvalidator, pluginID: id, provider: provider},
		Users:                userService{db: s.db},
		PluginAssets:         pluginAssetService{db: s.db, backend: s.attachments, pluginID: id},
		Fonts:                fontService{pluginID: id},
		ScreenAccess:         screenAccessService{},
	}
}

// screenAccessService answers plugin routes with authz's directory rule,
// the rule every stored target in core uses.
type screenAccessService struct{}

func (screenAccessService) AuthorizeTargetInTx(ctx context.Context, tx pgx.Tx, principal plugin.Principal, target plugin.Target) error {
	directory, err := directoryOf(target)
	if err != nil {
		return err
	}
	return decideDirectory(ctx, tx, principal, directory)
}

func (screenAccessService) AuthorizeReachInTx(ctx context.Context, tx pgx.Tx, principal plugin.Principal, target plugin.Target) error {
	directory, err := directoryOf(target)
	if err != nil {
		return err
	}
	return scopeError(authz.New(tx).Tx(tx).DirectoryReach(ctx, actorOf(principal), directory))
}

func directoryOf(target plugin.Target) (authz.Directory, error) {
	directory := authz.Directory{}
	switch target.Scope {
	case plugin.TargetAll:
		directory.All = true
	case plugin.TargetScreens:
		directory.ScreenIDs = target.IDs
	case plugin.TargetSyncGroups:
		directory.GroupIDs = target.IDs
	case plugin.TargetLocations:
		directory.LocationIDs = target.IDs
	default:
		return directory, fmt.Errorf("%w: unknown target scope %q", plugin.ErrInvalid, target.Scope)
	}
	return directory, nil
}

func (screenAccessService) AuthorizeScreenTargetsInTx(ctx context.Context, tx pgx.Tx, principal plugin.Principal, targets plugin.ScreenTargets) error {
	return decideDirectory(ctx, tx, principal, authz.Directory{ScreenIDs: targets.ScreenIDs, GroupIDs: targets.GroupIDs})
}

func decideDirectory(ctx context.Context, tx pgx.Tx, principal plugin.Principal, directory authz.Directory) error {
	return scopeError(authz.New(tx).Tx(tx).Directory(ctx, actorOf(principal), auth.CapScreenAssign, directory))
}

func actorOf(principal plugin.Principal) authz.Actor {
	held := make([]auth.Capability, 0, len(principal.Capabilities))
	for _, capability := range principal.Capabilities {
		held = append(held, auth.Capability(capability))
	}
	return authz.ActorForRole(principal.UserID, principal.Role, auth.NewCapabilitySet(held...))
}

func scopeError(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, authz.ErrOutOfScope), errors.Is(err, authz.ErrForbidden), errors.Is(err, authz.ErrNotFound):
		return fmt.Errorf("%w: %v", plugin.ErrOutOfScope, err)
	default:
		return err
	}
}

// Host returns the services a hosted plugin receives. Tests use it; the
// server gives each plugin its Host through Init.
func (s *Service) Host(id string) (plugin.Host, bool) {
	if _, ok := s.hostedPlugin(id); !ok {
		return plugin.Host{}, false
	}
	return s.hostFor(id), true
}

// lookup returns a definition this Service hosts.
func (s *Service) lookup(id string) (Definition, bool) {
	for _, definition := range s.definitions {
		if definition.ID == id {
			return definition, true
		}
	}
	return Definition{}, false
}

func (s *Service) hostedPlugin(id string) (hostedPlugin, bool) {
	for _, hosted := range s.hosted {
		if hosted.manifest.ID == id {
			return hosted, true
		}
	}
	return hostedPlugin{}, false
}

// ----------------------------------------------------------- host services

type installationService struct {
	service *Service
	id      string
}

func (i installationService) Installed(ctx context.Context) (bool, error) {
	return i.service.IsInstalled(ctx, i.id)
}

func (i installationService) Require(ctx context.Context) error {
	return i.service.RequireInstalled(ctx, i.id)
}

func (i installationService) LockInTx(ctx context.Context, tx pgx.Tx) error {
	return i.service.lockInstallation(ctx, tx, i.id)
}

type auditService struct{}

// RecordInTx writes a plugin audit event through the shared audit path, so
// plugin events gain the request's attribution automatically: the human
// user, the calling surface, and the request ID all flow from context. The
// plugin's explicit UserID wins when the plugin names an actor; otherwise
// the context principal applies.
func (auditService) RecordInTx(ctx context.Context, tx pgx.Tx, event plugin.AuditEvent) error {
	if strings.TrimSpace(event.Action) == "" || strings.TrimSpace(event.ResourceType) == "" {
		return errors.New("plugin audit event needs an action and a resource type")
	}
	record := audit.Event{
		Action:       event.Action,
		ResourceType: event.ResourceType,
		ResourceID:   event.ResourceID,
		ResourceName: event.ResourceName,
		Metadata:     event.Metadata,
	}
	if event.UserID != uuid.Nil {
		actor := event.UserID
		record.Actor = &actor
	}
	if audit.SurfaceFrom(ctx) == "" {
		// Worker callbacks have no HTTP principal. Name the server as the
		// initiating client instead of inventing a browser or API caller.
		record.Surface = audit.SurfaceSystem
		record.ClientID = "tilecast-server"
	}
	return audit.RecordTx(ctx, tx, record)
}

type manifestService struct {
	service *Service
	id      string
}

func (m manifestService) InvalidateResourceInTx(ctx context.Context, tx pgx.Tx, resourceID uuid.UUID, reason string) (plugin.AfterCommit, error) {
	notes, hosted, err := m.service.bumpInstance(ctx, tx, m.id, resourceID, reason)
	if err == nil && !hosted {
		notes, err = m.service.bumpPlugin(ctx, tx, m.id, resourceID, reason)
	}
	if err != nil {
		return nil, err
	}
	return func() { m.service.notify(notes) }, nil
}

func (m manifestService) InvalidateAllInTx(ctx context.Context, tx pgx.Tx, reason string) (plugin.AfterCommit, error) {
	notes, err := bumpAllScreens(ctx, tx, reason)
	if err != nil {
		return nil, err
	}
	return func() { m.service.notify(notes) }, nil
}

func (m manifestService) InvalidateScreensInTx(ctx context.Context, tx pgx.Tx, screenIDs []uuid.UUID, reason string) (plugin.AfterCommit, error) {
	notes, err := bumpScreens(ctx, tx, screenIDs, reason)
	if err != nil {
		return nil, err
	}
	return func() { m.service.notify(notes) }, nil
}

type targetService struct{ db *pgxpool.Pool }

func (targetService) ValidateInTx(ctx context.Context, tx pgx.Tx, target plugin.Target) error {
	if err := target.Validate(); err != nil {
		return err
	}
	return validateTargets(ctx, tx, target.Scope, target.IDs)
}

func (targetService) ValidateScreenTargetsInTx(ctx context.Context, tx pgx.Tx, targets plugin.ScreenTargets) error {
	err := targeting.ValidateScreenGroups(ctx, tx, targets.ScreenIDs, targets.GroupIDs)
	if errors.Is(err, targeting.ErrInvalid) {
		return fmt.Errorf("%w: %v", plugin.ErrInvalid, err)
	}
	return err
}

func (targetService) ResolveScreensInTx(ctx context.Context, tx pgx.Tx, targets plugin.ScreenTargets) ([]uuid.UUID, error) {
	return targeting.Resolve(ctx, tx, targeting.Definition{Mode: "selected", ScreenIDs: targets.ScreenIDs, GroupIDs: targets.GroupIDs})
}

func (targetService) ScreenTargetsInTx(ctx context.Context, tx pgx.Tx, target plugin.Target) (plugin.ScreenTargets, error) {
	out := plugin.ScreenTargets{ScreenIDs: []uuid.UUID{}, GroupIDs: []uuid.UUID{}}
	if err := target.Validate(); err != nil {
		return out, err
	}
	switch target.Scope {
	case plugin.TargetScreens:
		out.ScreenIDs = append(out.ScreenIDs, target.IDs...)
		return out, nil
	case plugin.TargetSyncGroups:
		out.GroupIDs = append(out.GroupIDs, target.IDs...)
		return out, nil
	}
	query := `SELECT id FROM screens WHERE archived_at IS NULL ORDER BY id`
	args := []any{}
	if target.Scope == plugin.TargetLocations {
		query = `SELECT id FROM screens WHERE location_id=ANY($1) AND archived_at IS NULL ORDER BY id`
		args = append(args, target.IDs)
	}
	rows, err := tx.Query(ctx, query, args...)
	if err != nil {
		return out, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return out, err
	}
	out.ScreenIDs = append(out.ScreenIDs, ids...)
	return out, nil
}

func (t targetService) AppliesToScreen(ctx context.Context, screenID uuid.UUID, targets plugin.ScreenTargets) (bool, error) {
	return targeting.Applies(ctx, t.db, targeting.Definition{Mode: "selected", ScreenIDs: targets.ScreenIDs, GroupIDs: targets.GroupIDs}, screenID)
}

type screenService struct{ service *Service }

func (s screenService) lister() (ScreenLister, error) {
	if s.service.screens == nil {
		return nil, errors.New("screen listing is not wired")
	}
	return s.service.screens, nil
}

func (s screenService) List(ctx context.Context, query plugin.ScreenListQuery) (plugin.ScreenListResult, error) {
	lister, err := s.lister()
	if err != nil {
		return plugin.ScreenListResult{}, err
	}
	return lister.PluginScreens(ctx, nil, query)
}

func (s screenService) Get(ctx context.Context, id uuid.UUID) (plugin.ScreenFacts, error) {
	lister, err := s.lister()
	if err != nil {
		return plugin.ScreenFacts{}, err
	}
	return lister.PluginScreen(ctx, id)
}

func (s screenService) PairedPlatforms(ctx context.Context) (map[string]int, error) {
	rows, err := s.service.db.Query(ctx, `SELECT platform,count(*) FROM screens WHERE archived_at IS NULL GROUP BY platform`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	counts := map[string]int{}
	for rows.Next() {
		var platform string
		var count int
		if err = rows.Scan(&platform, &count); err != nil {
			return nil, err
		}
		counts[platform] = count
	}
	return counts, rows.Err()
}

type organizationService struct{ service *Service }

func (o organizationService) ID(ctx context.Context) (uuid.UUID, error) {
	var id uuid.UUID
	err := o.service.db.QueryRow(ctx, `SELECT id FROM organization_settings WHERE singleton=TRUE`).Scan(&id)
	return id, err
}

func (o organizationService) Get(ctx context.Context) (plugin.OrganizationFacts, error) {
	var facts plugin.OrganizationFacts
	err := o.service.db.QueryRow(ctx, `SELECT id,organization_name FROM organization_settings WHERE singleton=TRUE`).Scan(&facts.ID, &facts.Name)
	return facts, err
}

func (o organizationService) Timezone(ctx context.Context) (*time.Location, error) {
	var name string
	if err := o.service.db.QueryRow(ctx, `SELECT default_timezone FROM organization_settings WHERE singleton=TRUE`).Scan(&name); err != nil {
		return nil, err
	}
	location, err := time.LoadLocation(name)
	if err != nil {
		return nil, fmt.Errorf("organization time zone %q: %w", name, err)
	}
	return location, nil
}

// SharedHost exposes the plugin-agnostic host services external Tilecast
// services reuse: screens, targets, users, organization, instance,
// takeovers, and managed presentations. Plugin-scoped services (store,
// data sources, assets, manifests) stay behind Host.
type SharedHost struct {
	Screens              plugin.Screens
	Targets              plugin.Targets
	Takeovers            plugin.Takeovers
	ManagedPresentations plugin.ManagedPresentations
	Instance             plugin.Instance
	Organization         plugin.Organization
	Users                plugin.Users
	Audit                plugin.Audit
}

// Shared returns the host services external callers may reuse. Takeovers
// and managed presentations are nil until wired with their options.
func (s *Service) Shared() SharedHost {
	return SharedHost{
		Screens:              screenService{service: s},
		Targets:              targetService{db: s.db},
		Takeovers:            s.takeovers,
		ManagedPresentations: s.managedPresentations,
		Instance:             publicInstance{url: s.publicURL, version: s.publicVersion},
		Organization:         organizationService{service: s},
		Users:                userService{db: s.db},
		Audit:                auditService{},
	}
}

// ----------------------------------------------------------- routes

// Route is one plugin HTTP route for the API layer to mount below /api/v1.
type Route struct {
	PluginID string
	Method   string
	Pattern  string
	Access   plugin.Access
	// Capability is the role key an AccessCapability route requires.
	Capability auth.Capability
	RateLimit  plugin.RateLimit
	Handler    plugin.Handler
}

// Routes collects every plugin's routes. Routes are mounted whether or not
// the plugin is installed: reads and deletes keep working so leftover data
// can be inspected and cleaned up, and every configuration write refuses an
// uninstalled plugin itself through Installation.
func (s *Service) Routes() ([]Route, error) {
	out := []Route{}
	for _, hosted := range s.hosted {
		routes := []Route{}
		for _, generated := range s.generatedRoutes(hosted) {
			routes = append(routes, generated)
		}
		if provider, ok := hosted.plugin.(plugin.RouteProvider); ok {
			own, err := plugin.CollectRoutes(hosted.manifest, provider)
			if err != nil {
				return nil, err
			}
			for _, route := range own {
				handler := route.Handler
				if hosted.manifest.APIVersion >= 3 {
					handler = s.invokeRoute(hosted.manifest.ID, handler)
				}
				next := Route{PluginID: hosted.manifest.ID, Method: route.Method, Pattern: route.Pattern, Access: route.Access, RateLimit: route.RateLimit, Handler: handler}
				if route.Access.IsCapability() {
					if next.Capability, err = capabilityRoute(hosted.manifest, route.Access); err != nil {
						return nil, fmt.Errorf("plugin %s: route %s %s: %w", hosted.manifest.ID, route.Method, route.Pattern, err)
					}
				}
				routes = append(routes, next)
			}
		}
		for _, route := range routes {
			// Two plugins must never answer one path: compare route shapes,
			// not spellings, so /a/{id} also collides with /a/install.
			for _, other := range out {
				if other.Method == route.Method && plugin.RoutePatternsOverlap(other.Pattern, route.Pattern) {
					return nil, fmt.Errorf("plugin %s: route %s %s overlaps %s %s of plugin %s",
						hosted.manifest.ID, route.Method, route.Pattern, other.Method, other.Pattern, other.PluginID)
				}
			}
			out = append(out, route)
		}
	}
	return out, nil
}

// ----------------------------------------------------------- workers and maintenance

// Worker is a plugin background worker with its owner's identity.
type Worker struct {
	PluginID string
	plugin.Worker
}

// Workers lists every plugin background worker. Each worker gates its own
// work on installation, so an uninstalled plugin makes no upstream request.
func (s *Service) Workers() []Worker {
	out := []Worker{}
	for _, hosted := range s.hosted {
		if provider, ok := hosted.plugin.(plugin.WorkerProvider); ok {
			for _, worker := range provider.Workers() {
				if hosted.manifest.APIVersion >= 3 {
					worker = s.backgroundWorker(hosted.manifest.ID, worker)
				}
				out = append(out, Worker{PluginID: hosted.manifest.ID, Worker: worker})
			}
		}
	}
	return out
}

// RunWorkers starts every plugin worker and returns when all of them have
// stopped. A worker that fails is logged; the others keep running.
func (s *Service) RunWorkers(ctx context.Context) {
	workers := s.Workers()
	done := make(chan struct{}, len(workers))
	for _, worker := range workers {
		go func(worker Worker) {
			defer func() { done <- struct{}{} }()
			if err := worker.Run(ctx); err != nil && !errors.Is(err, context.Canceled) {
				s.logger.Error("plugin worker stopped", "plugin", worker.PluginID, "worker", worker.Name, "error", err)
			}
		}(worker)
	}
	for range workers {
		<-done
	}
}

// ----------------------------------------------------------- demo

// SeedDemo installs every plugin that contributes Demo Mode data and asks it
// to seed. It is called only while a demo scenario is being built.
func (s *Service) SeedDemo(ctx context.Context, demo plugin.Demo) error {
	for _, hosted := range s.hosted {
		if instanceSeeder, ok := hosted.plugin.(plugin.InstanceDemoSeeder); ok && hosted.manifest.HostOwnsInstances() {
			if err := s.seedDemoInstances(ctx, hosted, instanceSeeder, demo); err != nil {
				return err
			}
		}
		seeder, ok := hosted.plugin.(plugin.DemoSeeder)
		if !ok {
			continue
		}
		if _, _, err := s.Install(ctx, hosted.manifest.ID, demo.OwnerID); err != nil {
			return fmt.Errorf("install plugin %s: %w", hosted.manifest.ID, err)
		}
		seedCtx, done := s.backgroundInvocation(ctx, hosted.manifest.ID)
		err := seeder.SeedDemo(seedCtx, demo)
		done()
		if err != nil {
			return fmt.Errorf("plugin %s: seed demo: %w", hosted.manifest.ID, err)
		}
	}
	return nil
}
