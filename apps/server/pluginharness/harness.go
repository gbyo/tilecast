// Package pluginharness runs one plugin against a migrated Tilecast database
// and the real plugin host, for that plugin's own integration tests. It is to
// Tilecast what a test harness is to any host application: the one Tilecast
// Server package that plugin tests may import, and only from _test.go files
// (`npm run plugins:check` enforces this). Production plugin code depends on
// the plugin SDK alone.
//
// A harness needs TEST_DATABASE_URL and skips the test without it. It holds
// the same advisory lock as the server's integration tests, so packages
// never truncate each other's fixtures.
package pluginharness

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/audit"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
	"github.com/tilecast/tilecast/apps/server/internal/database"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/services"
	"github.com/tilecast/tilecast/apps/server/internal/managedpresentations"
	"github.com/tilecast/tilecast/apps/server/internal/media"
	"github.com/tilecast/tilecast/apps/server/internal/outbound"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	"github.com/tilecast/tilecast/apps/server/internal/pluginsecrets"
	"github.com/tilecast/tilecast/apps/server/internal/takeovers"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
	"time"
)

// Harness is one plugin hosted on a fresh organization.
type Harness struct {
	Ctx     context.Context
	Pool    *pgxpool.Pool
	Host    plugin.Host
	OrgID   uuid.UUID
	OwnerID uuid.UUID
	// Secrets is the plugin secret store, on a key file in a temporary
	// directory.
	Secrets *pluginsecrets.Store

	// Plugins is the plugin host service: tests drive its timers, image
	// imports, OAuth flow, and feeds directly.
	Plugins *plugins.Service
	// Media is the media service the host stores private plugin assets in.
	Media *media.Service

	t         *testing.T
	id        string
	service   *plugins.Service
	takeovers *takeovers.Service
	playlists *playlists.Service
	clock     plugin.Clock
}

// Option adjusts how a Harness is built.
type Option func(*options)

type options struct {
	outbound       *outbound.Engine
	clock          plugin.Clock
	maxConnections int
	backgroundJobs *bool
	upgradeFrom    int64
	seed           func(context.Context, *pgxpool.Pool) (orgID, ownerID uuid.UUID)
	alongside      []plugin.Plugin
}

// Alongside hosts more plugins beside the plugin under test, for example a
// test subscriber of the plugin's events. They are not installed until the
// test installs them with InstallPlugin.
func Alongside(plugins ...plugin.Plugin) Option {
	return func(o *options) { o.alongside = append(o.alongside, plugins...) }
}

// UpgradeFrom builds the harness on a scratch database stopped at an older
// schema version. seed writes the rows an installation of that version would
// hold, including its organization and an Owner, and returns their IDs; the
// harness then migrates to the current schema and hosts the plugin on that
// data. A plugin uses it to prove its migrations keep existing data working.
func UpgradeFrom(version int64, seed func(ctx context.Context, pool *pgxpool.Pool) (orgID, ownerID uuid.UUID)) Option {
	return func(o *options) { o.upgradeFrom, o.seed = version, seed }
}

// Clock replaces the host clock, for timers and token expiry.
func Clock(clock plugin.Clock) Option {
	return func(o *options) { o.clock = clock }
}

// MaxConnections bounds the plugin's database pool. With 1, a plugin that
// reads through the pool while its own transaction holds the only connection
// blocks, so a test can prove that a write path never does that.
func MaxConnections(n int) Option {
	return func(o *options) { o.maxConnections = n }
}

// BackgroundJobsAllowed controls the host background-job gate the automatic
// worker checks before polling. It defaults to allowed; a test passes false
// to prove the worker makes no upstream request when the host disallows it.
func BackgroundJobsAllowed(allowed bool) Option {
	return func(o *options) { o.backgroundJobs = &allowed }
}

// New migrates the test database, empties it, creates an organization and an
// Owner, and hosts p. The plugin is initialized but not installed.
func New(t *testing.T, p plugin.Plugin, opts ...Option) *Harness {
	t.Helper()
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	var chosen options
	for _, opt := range opts {
		opt(&chosen)
	}
	ctx := audit.WithSurface(context.Background(), audit.SurfaceStudio)
	lockPool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(lockPool.Close)
	lock, err := lockPool.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(lock.Release)
	if _, err = lock.Exec(ctx, `SELECT pg_advisory_lock(7421999)`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _, _ = lock.Exec(ctx, `SELECT pg_advisory_unlock(7421999)`) })
	var seededOrg, seededOwner uuid.UUID
	if chosen.upgradeFrom > 0 {
		databaseURL = scratchDatabase(t, ctx, databaseURL)
		if err = database.MigrateTo(ctx, databaseURL, chosen.upgradeFrom); err != nil {
			t.Fatal(err)
		}
		seedPool, seedErr := pgxpool.New(ctx, databaseURL)
		if seedErr != nil {
			t.Fatal(seedErr)
		}
		seededOrg, seededOwner = chosen.seed(ctx, seedPool)
		seedPool.Close()
	}
	if err = database.Migrate(ctx, databaseURL); err != nil {
		t.Fatal(err)
	}
	poolURL := databaseURL
	if chosen.maxConnections > 0 {
		parsed, parseErr := url.Parse(databaseURL)
		if parseErr != nil {
			t.Fatal(parseErr)
		}
		query := parsed.Query()
		query.Set("pool_max_conns", strconv.Itoa(chosen.maxConnections))
		parsed.RawQuery = query.Encode()
		poolURL = parsed.String()
	}
	pool, err := database.Open(ctx, poolURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	h := &Harness{Ctx: ctx, Pool: pool, OrgID: uuid.New(), OwnerID: uuid.New(), t: t, id: p.Manifest().ID}
	if chosen.upgradeFrom > 0 {
		h.OrgID, h.OwnerID = seededOrg, seededOwner
	} else {
		if _, err = pool.Exec(ctx, `TRUNCATE organization_settings,users,plugin_installations,plugin_secret_deks,plugin_kv,plugin_deliveries,plugin_delivery_status CASCADE`); err != nil {
			t.Fatal(err)
		}
		h.exec(`INSERT INTO organization_settings(singleton,organization_name,id) VALUES(TRUE,'Plugin Harness',$1)`, h.OrgID)
		h.exec(`INSERT INTO users(id,name,username,password_hash,role,active) VALUES($1,'Owner','harness-owner','unused','owner',TRUE)`, h.OwnerID)
		h.exec(`INSERT INTO user_content_access(user_id,library_mode,tag_mode) VALUES($1,'all','all')`, h.OwnerID)
		h.exec(`INSERT INTO user_screen_access(user_id,mode) VALUES($1,'all')`, h.OwnerID)
	}
	ring, _, err := pluginsecrets.LoadOrCreate(filepath.Join(t.TempDir(), "kek.json"))
	if err != nil {
		t.Fatal(err)
	}
	h.Secrets = pluginsecrets.NewStore(pool, ring, nil)
	playlistService := playlists.NewService(pool, nil)
	storage, err := media.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	mediaService := media.NewService(pool, storage, media.Config{})
	h.playlists = playlistService
	h.takeovers = takeovers.NewService(pool, playlistService, nil, 24*time.Hour)
	jobsAllowed := true
	if chosen.backgroundJobs != nil {
		jobsAllowed = *chosen.backgroundJobs
	}
	serviceOptions := []plugins.Option{plugins.WithPlugins(append([]plugin.Plugin{p}, chosen.alongside...)...), plugins.WithSecrets(h.Secrets),
		plugins.WithTakeovers(h.takeovers),
		plugins.WithManagedPresentations(managedpresentations.NewService(pool)),
		plugins.WithBackgroundJobsAllowed(func() bool { return jobsAllowed }),
		plugins.WithDataSourceInvalidator(playlistService),
		plugins.WithAttachments(mediaService),
		plugins.WithPublicURL("https://tilecast.example")}
	if chosen.outbound != nil {
		serviceOptions = append(serviceOptions, plugins.WithOutbound(chosen.outbound))
	}
	if chosen.clock != nil {
		serviceOptions = append(serviceOptions, plugins.WithClock(chosen.clock))
	}
	h.service = plugins.NewService(pool, nil, serviceOptions...)
	h.Plugins, h.Media = h.service, mediaService
	// Core producers emit their events to the plugin host, as main wires
	// them.
	h.clock = chosen.clock
	h.takeovers.SetEvents(h.service)
	if h.clock != nil {
		h.takeovers.SetClock(h.clock.Now)
	}
	providers, err := h.service.DataSourceProviders()
	if err != nil {
		t.Fatal(err)
	}
	if err := mediaService.SetDataSourceProviders(providers...); err != nil {
		t.Fatal(err)
	}
	// The one service registry, as main wires it, so the plugin's typed
	// client reaches the same dispatcher.
	h.service.SetServiceCaller(services.NewDispatcher(services.Dependencies{DB: pool, Playlists: playlistService,
		Media: mediaService, Plugins: h.service}))
	h.Host, _ = h.service.Host(h.id)
	return h
}

// OperatorTakeover starts a Takeover the way an operator does in Studio, on
// the core service with the given class, for one hour. A plugin test uses it
// to prove how the plugin's own Takeovers rank against an operator's.
func (h *Harness) OperatorTakeover(class plugin.TakeoverClass, playlistID uuid.UUID, screens ...uuid.UUID) uuid.UUID {
	h.t.Helper()
	tx, err := h.Pool.Begin(h.Ctx)
	if err != nil {
		h.t.Fatal(err)
	}
	defer tx.Rollback(h.Ctx) //nolint:errcheck
	now := h.now()
	result, _, err := h.takeovers.ActivateInTx(h.Ctx, tx, plugin.TakeoverRequest{
		Class: class, Name: "Operator takeover", PlaylistID: playlistID,
		Targets:     plugin.ScreenTargets{ScreenIDs: screens},
		ActivatedBy: h.OwnerID, ActivatedAt: now, ExpiresAt: now.Add(time.Hour),
	})
	if err != nil {
		h.t.Fatal(err)
	}
	if err = tx.Commit(h.Ctx); err != nil {
		h.t.Fatal(err)
	}
	return result.ID
}

// ShownTakeover is the Takeover the screen's manifest carries now, or
// uuid.Nil.
func (h *Harness) ShownTakeover(screenID uuid.UUID) uuid.UUID {
	h.t.Helper()
	takeover, err := h.playlists.ActiveTakeoverAt(h.Ctx, screenID, h.now())
	if err != nil {
		h.t.Fatal(err)
	}
	if takeover == nil {
		return uuid.Nil
	}
	return takeover.ID
}

// now is the harness clock, the wall clock without the Clock option.
func (h *Harness) now() time.Time {
	if h.clock != nil {
		return h.clock.Now().UTC()
	}
	return time.Now().UTC()
}

func (h *Harness) exec(query string, args ...any) {
	h.t.Helper()
	if _, err := h.Pool.Exec(h.Ctx, query, args...); err != nil {
		h.t.Fatalf("%s: %v", query, err)
	}
}

// Install installs the plugin through the core lifecycle.
func (h *Harness) Install() {
	h.t.Helper()
	if _, _, err := h.service.Install(h.Ctx, h.id, h.OwnerID); err != nil {
		h.t.Fatal(err)
	}
}

// Remove removes the plugin's installation through the core lifecycle. A
// plugin that still owns resources answers with a *plugins.InUseError.
func (h *Harness) Remove() error {
	return h.service.Remove(h.Ctx, h.id, h.OwnerID)
}

// Status is the plugin's catalog entry as the API reports it.
type Status struct {
	Installed     bool
	Configured    bool
	Active        bool
	InstanceCount int
	Attention     []string
}

// Status reads the plugin's catalog entry.
func (h *Harness) Status() Status {
	h.t.Helper()
	item, err := h.service.CatalogItem(h.Ctx, h.id)
	if err != nil {
		h.t.Fatal(err)
	}
	status := Status{Installed: item.Installed, Configured: item.Configured, Active: item.Active, InstanceCount: item.InstanceCount}
	for _, note := range item.Attention {
		status.Attention = append(status.Attention, note.Code)
	}
	return status
}

// Manifest projects the plugin for one screen through the host, including
// the installation gate and the declared-type check.
func (h *Harness) Manifest(screenID uuid.UUID) []plugin.ManifestEntry {
	h.t.Helper()
	entries, err := h.service.ManifestForScreen(h.Ctx, screenID)
	if err != nil {
		h.t.Fatal(err)
	}
	return entries
}

// PlayerState projects the plugin's Plugin API v2 Player state for one
// screen through the host, as a Player that hosts Plugin API v2 and every
// Shared Runtime service receives it.
func (h *Harness) PlayerState(screenID uuid.UUID) []plugin.PlayerStateEntry {
	h.t.Helper()
	reported := map[string]int{plugin.PlayerPluginHostCapability: plugin.PlayerPluginHostVersion}
	for _, service := range plugin.PlayerServices {
		if service.Execution == plugin.ServiceRuntime {
			reported[service.Name] = service.Version
		}
	}
	entries, err := h.service.PlayerStateForScreen(h.Ctx, screenID, reported)
	if err != nil {
		h.t.Fatal(err)
	}
	return entries
}

// Font adds an organization font library family and returns its ID. The
// family has no faces: it is enough for a plugin to record its use.
func (h *Harness) Font(name string) uuid.UUID {
	h.t.Helper()
	id := uuid.New()
	h.exec(`INSERT INTO font_families(id,organization_id,family,source,created_by) VALUES($1,$2,$3,'upload',$4)`, id, h.OrgID, name, h.OwnerID)
	return id
}

// FontUsers lists the labels of the plugin instances that use a family, as
// the font library shows them when a person tries to remove it.
func (h *Harness) FontUsers(fontID uuid.UUID) []string {
	h.t.Helper()
	rows, err := h.Pool.Query(h.Ctx, `SELECT label FROM font_references WHERE plugin_id=$1 AND font_id=$2 ORDER BY label`, h.id, fontID)
	if err != nil {
		h.t.Fatal(err)
	}
	labels, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		h.t.Fatal(err)
	}
	return labels
}

// ScreenOption adjusts a screen before it is created.
type ScreenOption func(*screen)

type screen struct {
	platform string
	location *uuid.UUID
}

// Platform sets the screen's Player platform (the default is linux).
func Platform(name string) ScreenOption { return func(s *screen) { s.platform = name } }

// AtLocation places the screen at a location.
func AtLocation(id uuid.UUID) ScreenOption { return func(s *screen) { s.location = &id } }

// Screen creates a paired screen with a manifest state row.
func (h *Harness) Screen(name string, options ...ScreenOption) uuid.UUID {
	h.t.Helper()
	config := screen{platform: "linux"}
	for _, option := range options {
		option(&config)
	}
	id := uuid.New()
	h.exec(`INSERT INTO screens(id,organization_id,player_installation_id,name,location_id,platform,
		device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone)
		VALUES($1,$2,$3,$4,$5,$6,'Test','Display','Test','1',1920,1080,1,'en-US','UTC')`,
		id, h.OrgID, uuid.NewString(), name, config.location, config.platform)
	h.exec(`INSERT INTO screen_manifest_state(screen_id) VALUES($1)`, id)
	return id
}

// Location creates a location.
func (h *Harness) Location(name string) uuid.UUID {
	h.t.Helper()
	id := uuid.New()
	h.exec(`INSERT INTO locations(id,organization_id,name) VALUES($1,$2,$3)`, id, h.OrgID, name)
	return id
}

// SyncGroup creates a Display Group containing the screens.
func (h *Harness) SyncGroup(name string, screens ...uuid.UUID) uuid.UUID {
	h.t.Helper()
	id := uuid.New()
	h.exec(`INSERT INTO screen_groups(id,organization_id,name,created_by) VALUES($1,$2,$3,$4)`, id, h.OrgID, name, h.OwnerID)
	for _, screenID := range screens {
		h.exec(`INSERT INTO screen_group_memberships(screen_group_id,screen_id,added_by) VALUES($1,$2,$3)`, id, screenID, h.OwnerID)
	}
	return id
}

// ManifestVersion is the screen's current manifest revision.
func (h *Harness) ManifestVersion(screenID uuid.UUID) int64 {
	h.t.Helper()
	var version int64
	if err := h.Pool.QueryRow(h.Ctx, `SELECT manifest_version FROM screen_manifest_state WHERE screen_id=$1`, screenID).Scan(&version); err != nil {
		h.t.Fatal(err)
	}
	return version
}

// AuditCount counts audit events with an action for a resource.
func (h *Harness) AuditCount(action, resourceID string) int {
	h.t.Helper()
	var count int
	if err := h.Pool.QueryRow(h.Ctx, `SELECT count(*) FROM audit_logs WHERE action=$1 AND resource_id=$2`, action, resourceID).Scan(&count); err != nil {
		h.t.Fatal(err)
	}
	return count
}

// Response is a decoded JSON answer from a plugin route.
type Response struct {
	Status int
	Body   map[string]any
}

// Data is the success envelope's data object.
func (r Response) Data() map[string]any {
	data, _ := r.Body["data"].(map[string]any)
	return data
}

// ErrorCode is the error envelope's code.
func (r Response) ErrorCode() string {
	envelope, _ := r.Body["error"].(map[string]any)
	code, _ := envelope["code"].(string)
	return code
}

// Serve calls one of the plugin's routes as the harness owner with the given
// role. The path is below /api/v1. Role checks follow the route's access
// level; the session and CSRF checks are the router's and are covered by the
// server's own tests.
func (h *Harness) Serve(role, method, path, body string) Response {
	h.t.Helper()
	return h.ServeAs(h.OwnerID, role, method, path, body)
}

// ServeAs calls one of the plugin's routes as an arbitrary user, for
// per-user authorization cases (a grantee without the manage capability)
// that the owner principal cannot represent.
func (h *Harness) ServeAs(userID uuid.UUID, role, method, path, body string) Response {
	h.t.Helper()
	capabilities, _ := auth.BuiltinCapabilities(role)
	held := capabilities.Strings()
	// Owner and Administrator hold every plugin capability, as they do on
	// a Server where the plugin is installed.
	if role == auth.RoleOwner || role == auth.RoleAdministrator {
		held = append(held, h.pluginCapabilityKeys()...)
	}
	return h.serve(userID, role, held, method, path, body)
}

// ServeWithCapabilities calls a route as a custom role that holds exactly the
// given capabilities: core keys and plugin capability keys
// (plugin.<id>.<name>).
func (h *Harness) ServeWithCapabilities(userID uuid.UUID, capabilities []string, method, path, body string) Response {
	h.t.Helper()
	return h.serve(userID, auth.CustomRolePrefix+"harness", capabilities, method, path, body)
}

func (h *Harness) pluginCapabilityKeys() []string {
	return h.service.DeclaredCapabilityKeys()
}

func (h *Harness) serve(userID uuid.UUID, role string, held []string, method, path, body string) Response {
	h.t.Helper()
	routes, err := h.service.Routes()
	if err != nil {
		h.t.Fatal(err)
	}
	mux := http.NewServeMux()
	for _, route := range routes {
		mux.HandleFunc(route.Method+" "+route.Pattern, func(w http.ResponseWriter, r *http.Request) {
			// The harness resolves a built-in role the way the host does, so a
			// plugin test sees the same capabilities a real request carries.
			principal := plugin.Principal{UserID: userID, Role: role, Capabilities: held}
			if route.Access.IsCapability() && !principal.Can(string(route.Capability)) {
				plugins.WriteError(w, r, &plugin.APIError{Status: http.StatusForbidden, Code: "insufficient_role",
					Message: "Your role does not allow this action."}, nil)
				return
			}
			if route.Access == plugin.AccessManager && !principal.Can(string(auth.CapPluginsManage)) {
				plugins.WriteError(w, r, &plugin.APIError{Status: http.StatusForbidden, Code: "insufficient_role",
					Message: "Your role does not allow this action."}, nil)
				return
			}
			if route.Access != plugin.AccessManager && !principal.Can(string(auth.CapPluginsUse)) {
				plugins.WriteError(w, r, &plugin.APIError{Status: http.StatusForbidden, Code: "insufficient_role",
					Message: "Your role does not allow this action."}, nil)
				return
			}
			if err := route.Handler(w, r.WithContext(plugin.WithPrincipal(r.Context(), principal))); err != nil {
				plugins.WriteError(w, r, err, nil)
			}
		})
	}
	request := httptest.NewRequest(method, path, strings.NewReader(body))
	request = request.WithContext(audit.WithSurface(request.Context(), audit.SurfaceStudio))
	recorder := httptest.NewRecorder()
	mux.ServeHTTP(recorder, request)
	raw, _ := io.ReadAll(recorder.Result().Body)
	decoded := map[string]any{}
	_ = json.Unmarshal(raw, &decoded)
	return Response{Status: recorder.Code, Body: decoded}
}

// scratchDatabase creates an empty database beside the test database and
// drops it when the test ends.
func scratchDatabase(t *testing.T, ctx context.Context, baseURL string) string {
	t.Helper()
	admin, err := pgx.Connect(ctx, baseURL)
	if err != nil {
		t.Fatal(err)
	}
	name := "tilecast_upgrade_" + strings.ReplaceAll(uuid.NewString(), "-", "")[:16]
	if _, err = admin.Exec(ctx, `CREATE DATABASE `+name); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = admin.Exec(context.Background(), `DROP DATABASE IF EXISTS `+name+` WITH (FORCE)`)
		_ = admin.Close(context.Background())
	})
	parsed, err := url.Parse(baseURL)
	if err != nil {
		t.Fatal(err)
	}
	parsed.Path = "/" + name
	return parsed.String()
}

// SeedDemo builds the plugin's Demo Mode data through the host, as the demo
// scenario builder does: it installs the plugin and creates its demo
// instances with every check a Studio write gets.
func (h *Harness) SeedDemo(demo plugin.Demo) error {
	return h.service.SeedDemo(h.Ctx, demo)
}
