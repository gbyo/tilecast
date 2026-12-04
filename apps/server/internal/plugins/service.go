package plugins

import (
	"context"
	"fmt"
	"log/slog"
	"slices"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/contentdefs"
	"github.com/tilecast/tilecast/apps/server/internal/outbound"
	"github.com/tilecast/tilecast/apps/server/internal/plugindelivery"
	"github.com/tilecast/tilecast/apps/server/internal/pluginsecrets"
	"github.com/tilecast/tilecast/apps/server/internal/version"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
	bundled "github.com/tilecast/tilecast/plugins"
)

// The SDK's sentinel errors, so a plugin and the legacy built-ins in this
// package answer with the same API errors.
var (
	ErrNotFound = plugin.ErrNotFound
	ErrInvalid  = plugin.ErrInvalid
)

type Notifier interface{ ManifestChanged(uuid.UUID, int64) }

// ManifestInvalidator is implemented by the playlist service so plugin
// mutations use the same transactional dependency-version traversal as media,
// layouts, schedules, and presentation overrides.
type ManifestInvalidator interface {
	InvalidatePluginInTx(context.Context, pgx.Tx, string, uuid.UUID, string, func(uuid.UUID, int64)) error
}

type Service struct {
	db                   *pgxpool.Pool
	notifier             Notifier
	invalidator          ManifestInvalidator
	logger               *slog.Logger
	clock                plugin.Clock
	takeovers            plugin.Takeovers
	managedPresentations plugin.ManagedPresentations
	backgroundJobs       plugin.BackgroundJobs
	publicURL            string
	publicVersion        string
	screens              ScreenLister
	dsInvalidator        DataSourceInvalidator
	attachments          AttachmentBackend

	bundle      []plugin.Plugin
	definitions []Definition
	hosted      []hostedPlugin
	// marketplace joins cached marketplace listings into the store. Nil
	// disables marketplace entries.
	marketplace MarketplaceSource
	// custom joins custom repository bindings into the store. Nil
	// disables custom entries.
	custom CustomSource
	// content is the release content catalog static contributions are
	// read from. It defaults to the embedded catalog; tests inject a
	// synthetic one through SetContentDefinitions.
	content contentdefs.Catalogs

	// Plugin Manifest API 3: the secret store, the service registry caller
	// for bundled plugins, and the live host invocations.
	secrets       *pluginsecrets.Store
	serviceCaller BundledServiceCaller
	invocations   invocationSet

	// Inbound webhooks: the verify hook time limit (tests shorten it) and
	// the process-local fetch-back address limit.
	verifyTimeout      time.Duration
	webhookLimiterOnce sync.Once
	fetchBackLimiter   *addressLimiter
	// publicLimiterOnce creates the process-local limits of public
	// webhooks: for each address, and in total for each webhook.
	publicLimiterOnce    sync.Once
	publicAddressLimiter *addressLimiter
	publicTotalLimiter   *addressLimiter
	// Player reports: the process-local limit for each plugin and screen,
	// and recent positive answers of holdsPlayerState.
	reportLimiterOnce sync.Once
	reportLimiter     *addressLimiter
	reportHolders     sync.Map
	// outbound sends connection requests; it is built on first use unless
	// WithOutbound supplied one.
	outbound     *outbound.Engine
	outboundOnce sync.Once
	// deliveries is the plugin delivery engine (v3_deliveries.go).
	deliveries      *plugindelivery.Engine
	deliveriesOnce  sync.Once
	deliveryOptions []plugindelivery.Option
}

// WithSecrets wires the plugin secret store.
func WithSecrets(store *pluginsecrets.Store) Option {
	return func(s *Service) { s.secrets = store }
}

// Settings scopes stored in plugin_settings.
const (
	scopeOrganization = "organization"
	scopeScreen       = "screen"
)

// SetContentDefinitions injects the effective content catalog generic
// lifecycle decisions (removal blockers, manifest invalidation) derive
// static Widget and Data Source contributions from.
func (s *Service) SetContentDefinitions(catalog contentdefs.Catalogs) {
	s.content = catalog
}

func (s *Service) catalog() contentdefs.Catalogs {
	if s.content == nil {
		return contentdefs.MustLoad()
	}
	return s.content
}

// NewService hosts the plugins bundled with this release, or the ones given
// with WithPlugins, and initializes each of them.
func NewService(db *pgxpool.Pool, notifier Notifier, options ...Option) *Service {
	s := &Service{db: db, notifier: notifier, logger: slog.Default(), clock: systemClock{}, publicVersion: version.Display()}
	for _, option := range options {
		option(s)
	}
	if s.bundle == nil {
		s.bundle = bundled.Bundled()
	}
	s.host()
	return s
}

func (s *Service) SetManifestInvalidator(invalidator ManifestInvalidator) {
	s.invalidator = invalidator
}

// SetMarketplaceSource joins cached marketplace listings into the store.
// A nil source disables marketplace entries.
func (s *Service) SetMarketplaceSource(source MarketplaceSource) {
	s.marketplace = source
}

// SetCustomSource joins custom repository bindings into the store.
func (s *Service) SetCustomSource(source CustomSource) {
	s.custom = source
}

// CatalogPlugin is one registry definition joined with this installation's
// state. Installed, configured, and active are separate questions: an installed
// Emergency Alerts plugin with monitoring switched off is valid, and a plugin is
// never "enabled" by being installed.
type CatalogPlugin struct {
	ID          string `json:"id"`
	Version     int    `json:"version"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Category    string `json:"category"`
	Icon        string `json:"icon"`

	ManagementPath string `json:"managementPath"`

	InstanceNounSingular string `json:"instanceNounSingular"`
	InstanceNounPlural   string `json:"instanceNounPlural"`

	Requirements  []Requirement `json:"requirements"`
	Capabilities  []string      `json:"capabilities"`
	Documentation string        `json:"documentation,omitempty"`

	Installed   bool `json:"installed"`
	Installable bool `json:"installable"`

	Configured    bool `json:"configured"`
	Active        bool `json:"active"`
	InstanceCount int  `json:"instanceCount"`

	Attention []PluginAttention `json:"attention"`

	// Connections are the outbound connections the plugin declares. The
	// install review shows each one, separating what changes where data can
	// go from display text.
	Connections []ConnectionReview `json:"connections"`

	// Feeds are the datasets the plugin publishes as Data Sources, with
	// the personal fields and their retention.
	Feeds []FeedReview `json:"feeds"`

	// Events are the Server events the plugin publishes and the events it
	// receives, with the publisher of each.
	Events EventReview `json:"events"`

	// Webhooks are the inbound endpoints the host owns for the plugin,
	// with the authentication of each and whether it needs a public HTTPS
	// address.
	Webhooks []WebhookReview `json:"webhooks"`

	// Providers are the core provider slots the plugin fills: notification
	// channels and Content Health checks with the item kinds they read.
	Providers ProviderReview `json:"providers"`

	// Services are the Server services the plugin declares, with the
	// contexts each may run in.
	Services []ServiceReview `json:"services"`

	// AccessCapabilities are the plugin capabilities the plugin declares.
	// Owner and Administrator hold each one while the plugin is installed;
	// custom roles hold those an operator grants.
	AccessCapabilities []CapabilityReview `json:"accessCapabilities"`

	// CapabilityHolders are the custom roles that still hold a capability
	// of a plugin that is not installed. Installing it again returns their
	// grants, so the install review lists them.
	CapabilityHolders []CapabilityHolder `json:"capabilityHolders"`
}

// PluginAttention is a bounded, advisory status note. It never blocks
// installation or configuration.
type PluginAttention struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type Catalog struct {
	Items []CatalogPlugin `json:"items"`
	// UnsupportedInstallations are installation rows this release does not
	// recognize. They are preserved and inert.
	UnsupportedInstallations []UnsupportedInstallation `json:"unsupportedInstallations"`
}

// ManifestPlugin is one entry of the manifest's discriminated `plugins`
// array: a screen may be delivered a Countdown Bar and an Emergency Alerts
// ticker at the same time. It is the SDK's ManifestEntry,
// so plugins in plugins/ and the remaining built-ins here share one shape.
type ManifestPlugin = plugin.ManifestEntry

// PlayerStateEntry is one Plugin API v2 plugin_state member of the Player
// manifest's plugins array.
type PlayerStateEntry = plugin.PlayerStateEntry

// pluginStatus is the plugin-specific part of a catalog entry.
type pluginStatus struct {
	configured bool
	active     bool
	count      int
	attention  []PluginAttention
}

// Catalog reports every plugin this release can run with its installation and
// status. A plugin that is not installed still appears: the catalog is the list
// of what Tilecast can do, and Studio decides how to separate installed from
// available.
func (s *Service) Catalog(ctx context.Context) (Catalog, error) {
	installed, unsupported, err := s.installations(ctx)
	if err != nil {
		return Catalog{}, err
	}
	items := []CatalogPlugin{}
	for _, hosted := range s.hosted {
		status, reported, err := s.statusFor(ctx, hosted)
		if err != nil {
			return Catalog{}, err
		}
		if !reported {
			// A plugin that does not report its own status has no
			// plugin-specific state to show: the zero status stands in,
			// and the catalog still answers configured and active from
			// installation state alone.
			status = pluginStatus{}
		}
		entry := catalogEntry(hosted.definition, installed[hosted.manifest.ID], status)
		if err = s.fillCapabilityHolders(ctx, &entry); err != nil {
			return Catalog{}, err
		}
		items = append(items, entry)
	}
	return Catalog{Items: items, UnsupportedInstallations: unsupported}, nil
}

// CatalogItem reports one known plugin in the catalog shape.
func (s *Service) CatalogItem(ctx context.Context, id string) (CatalogPlugin, error) {
	catalog, err := s.Catalog(ctx)
	if err != nil {
		return CatalogPlugin{}, err
	}
	for _, item := range catalog.Items {
		if item.ID == id {
			return item, nil
		}
	}
	return CatalogPlugin{}, ErrPluginNotFound
}

// reportedStatus asks a plugin that reports its own status.
func reportedStatus(ctx context.Context, hosted hostedPlugin) (pluginStatus, bool, error) {
	reporter, ok := hosted.plugin.(plugin.StatusReporter)
	if !ok {
		return pluginStatus{}, false, nil
	}
	return reporterStatus(ctx, hosted, reporter)
}

// statusFor answers a plugin's catalog status: the host's own counts for a
// Plugin Manifest API 3 plugin whose instances it stores, with any
// attention notes the plugin reports, or the plugin's own report.
func (s *Service) statusFor(ctx context.Context, hosted hostedPlugin) (pluginStatus, bool, error) {
	if !hosted.manifest.HostOwnsInstances() {
		return reportedStatus(ctx, hosted)
	}
	status, err := s.instanceStatus(ctx, hosted.manifest.ID)
	if err != nil {
		return pluginStatus{}, true, fmt.Errorf("plugin %s: status: %w", hosted.manifest.ID, err)
	}
	if reporter, ok := hosted.plugin.(plugin.StatusReporter); ok {
		own, _, err := reporterStatus(ctx, hosted, reporter)
		if err != nil {
			return pluginStatus{}, true, err
		}
		status.attention = own.attention
	}
	return status, true, nil
}

func reporterStatus(ctx context.Context, hosted hostedPlugin, reporter plugin.StatusReporter) (pluginStatus, bool, error) {
	reported, err := reporter.Status(ctx)
	if err != nil {
		return pluginStatus{}, true, fmt.Errorf("plugin %s: status: %w", hosted.manifest.ID, err)
	}
	status := pluginStatus{configured: reported.Configured, active: reported.Active, count: reported.InstanceCount}
	for _, note := range reported.Attention {
		status.attention = append(status.attention, PluginAttention{Code: note.Code, Message: note.Message})
	}
	return status, true, nil
}

func catalogEntry(d Definition, installed bool, status pluginStatus) CatalogPlugin {
	requirements := append([]Requirement{}, d.Requirements...)
	capabilities := append([]string{}, d.Capabilities...)
	attention := []PluginAttention{}
	if installed {
		attention = append(attention, status.attention...)
	} else if status.count > 0 {
		// Feature data without an installation does nothing at runtime. Say so,
		// rather than letting the data look like a working feature.
		attention = append(attention, PluginAttention{
			Code:    "data_without_installation",
			Message: fmt.Sprintf("%d %s exist but %s is not installed, so they have no effect.", status.count, nounFor(d, status.count), d.Name),
		})
	}
	return CatalogPlugin{
		ID: d.ID, Version: d.Version, Name: d.Name, Description: d.Description,
		Category: d.Category, Icon: d.Icon, ManagementPath: d.ManagementPath,
		InstanceNounSingular: d.InstanceNounSingular, InstanceNounPlural: d.InstanceNounPlural,
		Requirements: requirements, Capabilities: capabilities, Documentation: d.Documentation,
		Installed: installed, Installable: d.Installable,
		Configured: status.configured, Active: status.active, InstanceCount: status.count,
		Attention: attention, Connections: append([]ConnectionReview{}, d.Connections...),
		Feeds: append([]FeedReview{}, d.Feeds...), Events: d.Events.clone(),
		Webhooks: append([]WebhookReview{}, d.Webhooks...), Providers: d.Providers.clone(),
		Services:           cloneServiceReviews(d.Services),
		AccessCapabilities: append([]CapabilityReview{}, d.AccessCapabilities...),
		CapabilityHolders:  []CapabilityHolder{},
	}
}

func nounFor(d Definition, count int) string {
	if count == 1 {
		return d.InstanceNounSingular
	}
	return d.InstanceNounPlural
}

func validateTargets(ctx context.Context, tx pgx.Tx, scope string, ids []uuid.UUID) error {
	if scope == "all" {
		return nil
	}
	table := map[string]string{"screens": "screens", "sync_groups": "screen_groups", "locations": "locations"}[scope]
	var count int
	query := `SELECT count(*) FROM ` + table + ` WHERE id=ANY($1)`
	if table == "screens" {
		query += ` AND archived_at IS NULL`
	} else if table == "screen_groups" {
		query += ` AND deleted_at IS NULL`
	}
	if err := tx.QueryRow(ctx, query, ids).Scan(&count); err != nil {
		return err
	}
	if count != len(ids) {
		return fmt.Errorf("%w: one or more targets do not exist", ErrInvalid)
	}
	return nil
}

type note struct {
	id      uuid.UUID
	version int64
}

func bumpAllScreens(ctx context.Context, tx pgx.Tx, reason string) ([]note, error) {
	rows, err := tx.Query(ctx, `INSERT INTO screen_manifest_state(screen_id,manifest_version,change_reason)
		SELECT id,1,$1 FROM screens WHERE archived_at IS NULL
		ON CONFLICT(screen_id) DO UPDATE SET previous_manifest_version=screen_manifest_state.manifest_version,
		manifest_version=screen_manifest_state.manifest_version+1,changed_at=now(),change_reason=$1
		RETURNING screen_id,manifest_version`, reason)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	notes := []note{}
	for rows.Next() {
		var n note
		if err = rows.Scan(&n.id, &n.version); err != nil {
			return nil, err
		}
		notes = append(notes, n)
	}
	return notes, rows.Err()
}

func bumpScreens(ctx context.Context, tx pgx.Tx, screenIDs []uuid.UUID, reason string) ([]note, error) {
	if len(screenIDs) == 0 {
		return []note{}, nil
	}
	rows, err := tx.Query(ctx, `INSERT INTO screen_manifest_state(screen_id,manifest_version,change_reason)
		SELECT id,1,$2 FROM screens WHERE id=ANY($1) AND organization_id=(SELECT id FROM organization_settings WHERE singleton) AND deleted_at IS NULL AND archived_at IS NULL
		ON CONFLICT(screen_id) DO UPDATE SET previous_manifest_version=screen_manifest_state.manifest_version,
		manifest_version=screen_manifest_state.manifest_version+1,changed_at=now(),change_reason=$2
		RETURNING screen_id,manifest_version`, screenIDs, reason)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	notes := []note{}
	for rows.Next() {
		var n note
		if err = rows.Scan(&n.id, &n.version); err != nil {
			return nil, err
		}
		notes = append(notes, n)
	}
	return notes, rows.Err()
}

func (s *Service) notify(notes []note) {
	if s.notifier == nil {
		return
	}
	for _, n := range notes {
		s.notifier.ManifestChanged(n.id, n.version)
	}
}

func (s *Service) bumpPlugin(ctx context.Context, tx pgx.Tx, pluginType string, pluginID uuid.UUID, reason string) ([]note, error) {
	if s.invalidator == nil {
		return bumpAllScreens(ctx, tx, reason)
	}
	notes := []note{}
	err := s.invalidator.InvalidatePluginInTx(ctx, tx, pluginType, pluginID, reason, func(id uuid.UUID, version int64) {
		notes = append(notes, note{id: id, version: version})
	})
	return notes, err
}

// ManifestForScreen projects every enabled instance of every installed built-in
// plugin that applies to one screen, in a stable order. Installation is checked
// first: configuration left behind for a plugin that is not installed — after a
// restore, a downgrade, or a manual edit — never reaches a Player. Bars from
// different plugins travel in one array and carry their own priority, so the
// player decides what occupies the bar from the manifest alone rather than from
// the order the server happened to query in.
//
// This is the projection for a Player that does not host Plugin API v2: it
// includes the v1 compatibility entries of v2 plugins that declare
// player.v1ManifestTypes. A Player that reports the v2 host receives
// ManifestForPluginHost and PlayerStateForScreen instead.
func (s *Service) ManifestForScreen(ctx context.Context, screenID uuid.UUID) ([]ManifestPlugin, error) {
	return s.manifestForScreen(ctx, screenID, false)
}

// ManifestForPluginHost projects v1 entries for a Player that reports the
// Plugin API v2 host. A v2 plugin's v1 compatibility entries are left out:
// that Player receives the same data as plugin_state.
func (s *Service) ManifestForPluginHost(ctx context.Context, screenID uuid.UUID) ([]ManifestPlugin, error) {
	return s.manifestForScreen(ctx, screenID, true)
}

func (s *Service) manifestForScreen(ctx context.Context, screenID uuid.UUID, pluginHost bool) ([]ManifestPlugin, error) {
	installed, _, err := s.installations(ctx)
	if err != nil {
		return nil, err
	}
	out := []ManifestPlugin{}
	for _, hosted := range s.hosted {
		id := hosted.manifest.ID
		if !installed[id] || (pluginHost && hosted.manifest.APIVersion >= 2) {
			continue
		}
		var items []ManifestPlugin
		if hosted.manifest.HostOwnsInstances() {
			items, err = s.instanceLegacyEntries(ctx, hosted, screenID)
			if err == nil {
				err = checkManifestTypes(hosted.manifest, items)
			}
		} else if projector, ok := hosted.plugin.(plugin.ManifestProjector); ok {
			items, err = projector.ProjectManifest(ctx, screenID)
			if err == nil {
				err = checkManifestTypes(hosted.manifest, items)
			}
		}
		if err != nil {
			return nil, err
		}
		out = append(out, items...)
	}
	return out, nil
}

// PlayerStateForScreen projects Plugin API v2 Player state for one screen,
// in plugin order. The caller has already established that the Player hosts
// Plugin API v2 contributions; reported is the Player's capability report.
// A plugin whose Player contribution is Shared Runtime only and needs a
// service the Player does not report is left out: the Player could not
// activate it, so its state would only cause useless revisions. A plugin
// with native contributions is always included, because native support is
// decided by the Player build. Configuration left behind for an uninstalled
// plugin never reaches a Player.
func (s *Service) PlayerStateForScreen(ctx context.Context, screenID uuid.UUID, reported map[string]int) ([]PlayerStateEntry, error) {
	installed, _, err := s.installations(ctx)
	if err != nil {
		return nil, err
	}
	out := []PlayerStateEntry{}
	for _, hosted := range s.hosted {
		projector, projectsState := hosted.plugin.(plugin.PlayerStateProjector)
		_, projectsInstances := hosted.plugin.(plugin.InstanceProjector)
		if (!projectsState && !projectsInstances) || !installed[hosted.manifest.ID] || hosted.manifest.Player == nil {
			continue
		}
		player := hosted.manifest.Player
		if len(player.Native) == 0 && !plugin.ServicesAvailable(reported, player.RequiredServices()) {
			continue
		}
		states := []plugin.PlayerState{}
		if projectsInstances && hosted.manifest.HostOwnsInstances() {
			projected, err := s.instancePlayerState(ctx, hosted, screenID)
			if err != nil {
				return nil, err
			}
			states = append(states, projected...)
		}
		if projectsState {
			own, err := s.projectOwnState(ctx, hosted, projector, screenID)
			if err != nil {
				return nil, err
			}
			states = append(states, own...)
		}
		entries, err := plugin.EncodePlayerState(hosted.manifest, states, s.clock.Now())
		if err != nil {
			return nil, err
		}
		// Sensitive state fails closed: a Player that cannot keep it in
		// memory only never receives it and shows the plugin fallback.
		if reported[plugin.PlayerSensitiveStateCapability] < 1 {
			entries = slices.DeleteFunc(entries, func(entry PlayerStateEntry) bool { return entry.Sensitive })
		}
		out = append(out, entries...)
	}
	return out, nil
}

// checkManifestTypes keeps a projector to the entry types its manifest
// declares, so a Player's renderer registry and the server always agree on
// which plugin a manifest entry belongs to.
func checkManifestTypes(manifest plugin.Manifest, items []ManifestPlugin) error {
	declared := map[string]bool{}
	for _, kind := range manifest.ManifestTypes() {
		declared[kind] = true
	}
	for _, item := range items {
		if !declared[item.Type] || item.Version < 1 {
			return fmt.Errorf("plugin %s projected undeclared manifest entry type %q version %d", manifest.ID, item.Type, item.Version)
		}
	}
	return nil
}

// projectOwnState calls a plugin's own Player state projector, inside a
// system invocation for a Plugin Manifest API 3 plugin.
func (s *Service) projectOwnState(ctx context.Context, hosted hostedPlugin, projector plugin.PlayerStateProjector, screenID uuid.UUID) ([]plugin.PlayerState, error) {
	if hosted.manifest.APIVersion >= 3 {
		invocationCtx, done := s.systemInvocation(ctx, hosted.manifest.ID)
		defer done()
		ctx = invocationCtx
	}
	return projector.ProjectPlayerState(ctx, screenID)
}
