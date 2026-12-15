package wasm

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/approvals"
	"github.com/tilecast/tilecast/apps/server/internal/audit"
	"github.com/tilecast/tilecast/apps/server/internal/contentdefs"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/installer"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/packages"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/services"
	"github.com/tilecast/tilecast/apps/server/internal/managedpresentations"
	"github.com/tilecast/tilecast/apps/server/internal/media"
	"github.com/tilecast/tilecast/apps/server/internal/outbound"
	"github.com/tilecast/tilecast/apps/server/internal/outbound/outboundtest"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	"github.com/tilecast/tilecast/apps/server/internal/pluginsecrets"
	"github.com/tilecast/tilecast/apps/server/internal/settings"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

// The released Repository Status 1.0.0 end to end through the real host: install,
// operator configuration with a write-only token, a background job that
// reads settings and calls GitHub through the host-owned connection,
// conditional requests from package storage, a managed presentation that
// every Player renders, then update, rollback, and removal.

const (
	repositoryStatusID = "example.repository-status"
	githubToken        = "github_pat_repository_status_test"
)

var fakeGitHubAddress = netip.MustParseAddr("93.184.216.60")

type fakeGitHub struct {
	mu       sync.Mutex
	requests []*http.Request
}

func (g *fakeGitHub) seen() []*http.Request {
	g.mu.Lock()
	defer g.mu.Unlock()
	return append([]*http.Request(nil), g.requests...)
}

func (g *fakeGitHub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	g.mu.Lock()
	g.requests = append(g.requests, r.Clone(context.Background()))
	g.mu.Unlock()
	if r.Header.Get("Authorization") != "Bearer "+githubToken {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	answer := func(etag, body string) {
		if r.Header.Get("If-None-Match") == etag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("ETag", etag)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, body)
	}
	switch r.URL.Path {
	case "/repos/example/signs":
		answer(`"repo-1"`, `{"full_name":"example/signs","default_branch":"main","open_issues_count":3,"archived":false}`)
	case "/repos/example/signs/actions/runs":
		if r.URL.Query().Get("branch") != "main" || r.URL.Query().Get("per_page") != "1" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		answer(`"runs-1"`, `{"total_count":1,"workflow_runs":[{"status":"completed","conclusion":"success"}]}`)
	case "/repos/example/signs/releases/latest":
		answer(`"release-1"`, `{"tag_name":"v2.4.0"}`)
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

func repositoryStatusDir(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot locate the test file")
	}
	return filepath.Join(filepath.Dir(file), "testdata", "repository-status-1.0.0")
}

// repositoryStatusFeedDir is the current sample, version 2.0.0, which
// publishes the table as a feed.
func repositoryStatusFeedDir(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot locate the test file")
	}
	return filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "..", "packages", "package-samples", "repository-status")
}

// packageCatalogs adds one installed package's Data Source to the release
// catalog, as the Server's catalog provider does for an installed package.
type packageCatalogs struct {
	*contentdefs.Provider
	source contentdefs.DataSourceDefinition
}

func (c packageCatalogs) DataSource(id string) (contentdefs.DataSourceDefinition, bool) {
	if id == c.source.ID {
		return c.source, true
	}
	return c.Provider.DataSource(id)
}

type statusRow struct {
	Repository string `json:"repository"`
	Build      string `json:"build"`
	Release    string `json:"release"`
	Issues     int    `json:"issues"`
}

func TestRepositoryStatusPackageEndToEnd(t *testing.T) {
	pool := kvPool(t)
	ctx := context.Background()
	dir := repositoryStatusDir(t)
	rawManifest, err := os.ReadFile(filepath.Join(dir, "tilecast.package.json"))
	if err != nil {
		t.Fatal(err)
	}
	manifest, err := packagemanifest.Parse(rawManifest)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `TRUNCATE organization_settings,users,plugin_kv,external_plugin_kv,plugin_secret_deks,installed_packages CASCADE`); err != nil {
		t.Fatal(err)
	}
	owner := uuid.New()
	if _, err := pool.Exec(ctx, `INSERT INTO organization_settings(singleton,organization_name,id) VALUES(TRUE,'Repository status',$1)`, uuid.New()); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO users(id,name,username,password_hash,role) VALUES($1,'Owner','status-owner','unused','owner')`, owner); err != nil {
		t.Fatal(err)
	}

	// Install through the real path: layout, verification, extraction,
	// runtime validation, and activation with the reviewed grants.
	inst := installer.NewService(pool, "1.0.0", installer.WithUnsignedDevelopmentAllowed())
	contentDir := filepath.Join(t.TempDir(), "content")
	var layout string
	var verified packages.VerifiedPackage
	activate := func(manifest packagemanifest.Manifest) installer.InstalledPackage {
		t.Helper()
		layout = layoutOf(t, dir, manifest)
		if verified, err = packages.VerifyLayout(layout); err != nil {
			t.Fatal(err)
		}
		if err := os.RemoveAll(contentDir); err != nil {
			t.Fatal(err)
		}
		if err := packages.ExtractContent(layout, verified, contentDir); err != nil {
			t.Fatal(err)
		}
		if err := ValidatePackageRuntime(contentDir, verified.Manifest); err != nil {
			t.Fatal(err)
		}
		nested, err := packages.ReadVerifiedContributions(ctx, layout, contentDir, verified)
		if err != nil {
			t.Fatal(err)
		}
		claims := make([]installer.Contribution, 0, len(nested))
		for _, item := range nested {
			claims = append(claims, installer.Contribution{Kind: item.Kind, ID: item.ID, Path: item.Path, Digest: item.Digest})
		}
		installed, err := inst.Activate(ctx, installer.Activation{Manifest: verified.Manifest, Digest: verified.Digest, SourceKind: installer.SourceCustom,
			SourceReference: manifest.Repository, RegistryReference: manifest.Distribution.OCI, Trust: installer.TrustUnsignedDevelopment,
			InstalledBy: owner, Contributions: claims})
		if err != nil {
			t.Fatal(err)
		}
		return installed
	}
	installed := activate(manifest)

	github := &fakeGitHub{}
	network := outboundtest.NewNetwork(t, "api.github.com")
	network.Resolver.Answer("api.github.com", fakeGitHubAddress)
	network.HTTPS(fakeGitHubAddress, github)
	ring, _, err := pluginsecrets.LoadOrCreate(filepath.Join(t.TempDir(), "kek.json"))
	if err != nil {
		t.Fatal(err)
	}
	managed := managedpresentations.NewService(pool)
	host := plugins.NewService(pool, nil,
		plugins.WithSecrets(pluginsecrets.NewStore(pool, ring, nil)),
		plugins.WithOutbound(outbound.New(outbound.Options{Resolver: network.Resolver, Dialer: network.Dialer, RootCAs: network.Roots})),
		plugins.WithManagedPresentations(managed))
	store := NewPostgresKV(pool)
	playlistService := playlists.NewService(pool, nil)
	// The Server's catalog holds the package's Data Source definition while
	// the package is installed; this harness supplies the same definition.
	rawSource, err := os.ReadFile(filepath.Join(dir, "data-sources", "repositories", "tilecast.datasource.json"))
	if err != nil {
		t.Fatal(err)
	}
	source, err := contentdefs.DecodePackageDataSource(repositoryStatusID, rawSource, contentdefs.PackageSource(repositoryStatusID, manifest.PackageVersion, installed.Digest))
	if err != nil {
		t.Fatal(err)
	}
	mediaService := media.NewService(pool, nil, media.Config{})
	mediaService.SetContentDefinitions(packageCatalogs{Provider: contentdefs.NewProvider(contentdefs.MustLoad()), source: source})
	dispatcher := services.NewDispatcher(services.Dependencies{DB: pool, Plugins: host, PackageKV: store, Managed: managed, Shared: host.Shared(),
		Media: mediaService, Playlists: playlistService})
	service, err := NewService(ctx, inst, func(context.Context, string, string) (string, error) { return contentDir, nil }, store, nil,
		WithServiceCaller(dispatcher), WithVerifiedModuleReader(func(ctx context.Context, _, _, module string) ([]byte, error) {
			return packages.ReadVerifiedContentFile(ctx, layout, verified, module, 16<<20)
		}))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = service.Close(context.Background()) })

	run := func() {
		t.Helper()
		status, err := service.InvokeJob(ctx, installed.PackageID, "refresh")
		if err != nil || status != 0 {
			t.Fatalf("refresh = %d %v", status, err)
		}
	}
	rows := func() []statusRow {
		t.Helper()
		var raw []byte
		if err := pool.QueryRow(ctx, `SELECT configuration FROM data_sources WHERE provider=$1 AND system_managed AND deleted_at IS NULL`,
			repositoryStatusID+".repositories").Scan(&raw); err != nil {
			t.Fatalf("managed data source: %v", err)
		}
		var document struct {
			Records []statusRow `json:"records"`
		}
		if err := json.Unmarshal(raw, &document); err != nil {
			t.Fatal(err)
		}
		return document.Records
	}

	// Before an operator configures it, the job does nothing and succeeds.
	run()
	if len(github.seen()) != 0 {
		t.Fatalf("an unconfigured package sent %d requests", len(github.seen()))
	}

	// The operator chooses the connection, the token, and the repositories.
	// Studio names the dashboard surface; this harness calls the host
	// directly.
	operator := audit.WithSurface(ctx, audit.SurfaceSystem)
	name := "GitHub"
	connection, err := host.CreateConnection(operator, repositoryStatusID, owner, plugins.ConnectionWrite{Definition: "github", Name: &name})
	if err != nil {
		t.Fatal(err)
	}
	revision := int64(0)
	if _, err := host.UpdatePackageSettings(operator, repositoryStatusID, owner, plugins.SettingsWrite{
		Values:           map[string]any{"github": connection.ID.String(), "repositories": []any{"example/signs", "example/missing"}},
		Secrets:          map[string]string{"token": githubToken},
		ExpectedRevision: &revision,
	}); err != nil {
		t.Fatal(err)
	}

	run()
	want := []statusRow{
		{Repository: "example/signs", Build: "passing", Release: "v2.4.0", Issues: 3},
		{Repository: "example/missing", Build: "not found"},
	}
	if got := rows(); !equalRows(got, want) {
		t.Fatalf("rows = %+v, want %+v", got, want)
	}
	first := github.seen()
	if len(first) != 4 {
		t.Fatalf("first refresh sent %d requests, want 4", len(first))
	}
	for _, request := range first {
		if request.Header.Get("Authorization") != "Bearer "+githubToken || request.Header.Get("X-Github-Api-Version") == "" ||
			request.Method != http.MethodGet || request.Header.Get("If-None-Match") != "" {
			t.Fatalf("request %s %s headers %v", request.Method, request.URL, request.Header)
		}
	}

	// The second refresh revalidates every cached answer.
	run()
	second := github.seen()[len(first):]
	conditional := 0
	for _, request := range second {
		if request.Header.Get("If-None-Match") != "" {
			conditional++
		}
	}
	if conditional != 3 || !equalRows(rows(), want) {
		t.Fatalf("second refresh: %d conditional requests, rows %+v", conditional, rows())
	}

	// The Player reads typed datasets, not the configuration the package
	// wrote: the Server projects the rows.
	playerRecords := func() int {
		t.Helper()
		var count int
		if err := pool.QueryRow(ctx, `SELECT COALESCE(jsonb_array_length(cached_payload->'datasets'->0->'records'),0) FROM data_source_refresh_states
			WHERE data_source_id=(SELECT data_source_id FROM external_package_managed_presentations WHERE package_id=$1)`, repositoryStatusID).Scan(&count); err != nil {
			t.Fatal(err)
		}
		return count
	}
	if got := playerRecords(); got != 2 {
		t.Fatalf("the Player payload holds %d records, want 2", got)
	}

	// A refresh that changes rows reaches screens that play the playlist.
	var playlistID, dataSourceID uuid.UUID
	if err := pool.QueryRow(ctx, `SELECT playlist_id,data_source_id FROM external_package_managed_presentations WHERE package_id=$1`,
		repositoryStatusID).Scan(&playlistID, &dataSourceID); err != nil {
		t.Fatal(err)
	}
	screenID := uuid.New()
	if _, err := pool.Exec(ctx, `INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,
		android_version,player_version,screen_width,screen_height,density,locale,timezone)
		VALUES($1,(SELECT id FROM organization_settings WHERE singleton),$2,'Lobby','linux','Test','Display','Linux','1',1920,1080,1,'en-US','UTC')`,
		screenID, uuid.NewString()); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO screen_playlist_assignments(id,screen_id,playlist_id) VALUES($1,$2,$3)`, uuid.New(), screenID, playlistID); err != nil {
		t.Fatal(err)
	}
	manifestVersion := func() int64 {
		t.Helper()
		var version int64
		if err := pool.QueryRow(ctx, `SELECT COALESCE((SELECT manifest_version FROM screen_manifest_state WHERE screen_id=$1),0)`, screenID).Scan(&version); err != nil {
			t.Fatal(err)
		}
		return version
	}
	before := manifestVersion()
	revision = 1
	if _, err := host.UpdatePackageSettings(operator, repositoryStatusID, owner, plugins.SettingsWrite{
		Values:           map[string]any{"github": connection.ID.String(), "repositories": []any{"example/signs"}},
		ExpectedRevision: &revision,
	}); err != nil {
		t.Fatal(err)
	}
	run()
	if got := playerRecords(); got != 1 || manifestVersion() <= before {
		t.Fatalf("after a changed refresh: %d Player records, manifest %d -> %d", got, before, manifestVersion())
	}
	want = want[:1]
	if got := rows(); !equalRows(got, want) {
		t.Fatalf("rows = %+v, want %+v", got, want)
	}
	if _, err := pool.Exec(ctx, `DELETE FROM screen_playlist_assignments WHERE screen_id=$1`, screenID); err != nil {
		t.Fatal(err)
	}

	// An operator who clears the selection empties the table.
	revision = 2
	if _, err := host.UpdatePackageSettings(operator, repositoryStatusID, owner, plugins.SettingsWrite{
		Values:           map[string]any{"github": connection.ID.String(), "repositories": []any{}},
		ExpectedRevision: &revision,
	}); err != nil {
		t.Fatal(err)
	}
	run()
	if got := rows(); len(got) != 0 || playerRecords() != 0 {
		t.Fatalf("a cleared selection left %d rows and %d Player records", len(got), playerRecords())
	}
	revision = 3
	if _, err := host.UpdatePackageSettings(operator, repositoryStatusID, owner, plugins.SettingsWrite{
		Values:           map[string]any{"github": connection.ID.String(), "repositories": []any{"example/signs", "example/missing"}},
		ExpectedRevision: &revision,
	}); err != nil {
		t.Fatal(err)
	}
	run()
	want = []statusRow{
		{Repository: "example/signs", Build: "passing", Release: "v2.4.0", Issues: 3},
		{Repository: "example/missing", Build: "not found"},
	}

	// The token is never in package storage.
	var leaked int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM external_plugin_kv WHERE package_id=$1 AND position($2::bytea in value) > 0`,
		repositoryStatusID, []byte(githubToken)).Scan(&leaked); err != nil || leaked != 0 {
		t.Fatalf("token in package storage: %d %v", leaked, err)
	}

	// An update keeps the operator's settings, token, and connection.
	next := manifest
	next.PackageVersion = "1.0.1"
	installed = activate(next)
	if installed.Version != "1.0.1" {
		t.Fatalf("update = %+v", installed)
	}
	settings, err := host.GetPackageSettings(ctx, repositoryStatusID)
	if err != nil || settings.Revision != 4 || settings.Secrets["token"] != pluginsecrets.StateSet {
		t.Fatalf("settings after update = %+v %v", settings, err)
	}
	run()

	// A rollback keeps them too.
	if installed, err = inst.Rollback(ctx, repositoryStatusID, owner); err != nil || installed.Version != "1.0.0" {
		t.Fatalf("rollback = %+v %v", installed, err)
	}
	if settings, err = host.GetPackageSettings(ctx, repositoryStatusID); err != nil || settings.Secrets["token"] != pluginsecrets.StateSet {
		t.Fatalf("settings after rollback = %+v %v", settings, err)
	}

	// An operator assigns the managed playlist the way Studio does: the
	// assignment picker lists it, and the ordinary assignment path writes
	// it. While a screen plays it, removal is blocked: deleting the
	// playlist would leave the screen without a manifest.
	assignable, err := inst.ManagedPlaylists(ctx)
	if err != nil || len(assignable) != 1 || assignable[0].PlaylistID != playlistID || assignable[0].PackageID != repositoryStatusID {
		t.Fatalf("assignable managed playlists = %+v %v", assignable, err)
	}
	// The Table Widget needs manifest v12, which a current Player reports.
	if _, err := pool.Exec(ctx, `INSERT INTO screen_player_status(screen_id,player_version_code) VALUES($1,22)`, screenID); err != nil {
		t.Fatal(err)
	}
	// Content Review applies to the managed playlist like any other: no
	// package exemption. Off, both screen and Display Group assignment
	// work. On, both are refused until a reviewer approves the current
	// revision in the review queue, and the package's data refreshes do not
	// change that revision, so the approval holds across them.
	policy := &reviewPolicySettings{policy: "off"}
	review := approvals.NewService(pool, policy)
	playlistService.SetApprovalGate(review)
	// The Display Group has its own member: a grouped screen plays its
	// group's assignment, not one of its own.
	groupID, memberID := uuid.New(), uuid.New()
	for _, statement := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,
			android_version,player_version,screen_width,screen_height,density,locale,timezone)
			VALUES($1,(SELECT id FROM organization_settings WHERE singleton),$2,'Lobby wall 1','linux','Test','Display','Linux','1',1920,1080,1,'en-US','UTC')`, []any{memberID, uuid.NewString()}},
		{`INSERT INTO screen_player_status(screen_id,player_version_code) VALUES($1,22)`, []any{memberID}},
		{`INSERT INTO screen_groups(id,organization_id,name,created_by) VALUES($1,(SELECT id FROM organization_settings WHERE singleton),'Lobby wall',$2)`, []any{groupID, owner}},
		{`INSERT INTO screen_group_memberships(screen_group_id,screen_id,added_by) VALUES($1,$2,$3)`, []any{groupID, memberID, owner}},
	} {
		if _, err := pool.Exec(ctx, statement.sql, statement.args...); err != nil {
			t.Fatal(err)
		}
	}
	assignBoth := func() (screenErr, groupErr error) {
		t.Helper()
		_, screenErr = playlistService.Assign(ctx, screenID, playlistID, owner)
		groupErr = playlistService.AssignGroupPresentation(ctx, groupID, &playlistID, nil, owner)
		return screenErr, groupErr
	}
	unassignBoth := func() {
		t.Helper()
		if _, err := playlistService.Unassign(ctx, screenID, owner); err != nil {
			t.Fatal(err)
		}
		if err := playlistService.UnassignGroup(ctx, groupID, owner); err != nil {
			t.Fatal(err)
		}
	}
	if screenErr, groupErr := assignBoth(); screenErr != nil || groupErr != nil {
		t.Fatalf("assign with review off: screen %v, group %v", screenErr, groupErr)
	}
	unassignBoth()

	policy.policy = "everyone"
	if screenErr, groupErr := assignBoth(); !errors.Is(screenErr, approvals.ErrNotApproved) || !errors.Is(groupErr, approvals.ErrNotApproved) {
		t.Fatalf("assign before approval: screen %v, group %v, want ErrNotApproved", screenErr, groupErr)
	}
	queued := func() approvals.QueueItem {
		t.Helper()
		items, err := review.Queue(ctx, "")
		if err != nil {
			t.Fatal(err)
		}
		for _, item := range items {
			if item.ContentID == playlistID {
				return item
			}
		}
		t.Fatalf("the review queue does not list the managed playlist: %+v", items)
		return approvals.QueueItem{}
	}
	pending := queued()
	if pending.State != "pending" || pending.PackageID != repositoryStatusID || pending.PackageName != manifest.Name {
		t.Fatalf("queued managed playlist = %+v", pending)
	}
	if _, err := review.Decide(ctx, owner, approvals.TypePlaylist, playlistID, true, "", pending.Revision); err != nil {
		t.Fatal(err)
	}
	if screenErr, groupErr := assignBoth(); screenErr != nil || groupErr != nil {
		t.Fatalf("assign after approval: screen %v, group %v", screenErr, groupErr)
	}

	// A refresh that changes the rows keeps the approved revision.
	revision = 4
	if _, err := host.UpdatePackageSettings(operator, repositoryStatusID, owner, plugins.SettingsWrite{
		Values:           map[string]any{"github": connection.ID.String(), "repositories": []any{"example/signs"}},
		ExpectedRevision: &revision,
	}); err != nil {
		t.Fatal(err)
	}
	before = manifestVersion()
	run()
	if got := playerRecords(); got != 1 || manifestVersion() <= before {
		t.Fatalf("refresh under review: %d Player records, manifest %d -> %d", got, before, manifestVersion())
	}
	if after := queued(); after.State != "approved" || after.Revision != pending.Revision {
		t.Fatalf("after a data refresh the review is %+v, want approved at revision %d", after, pending.Revision)
	}
	unassignBoth()
	if screenErr, groupErr := assignBoth(); screenErr != nil || groupErr != nil {
		t.Fatalf("assign after a data refresh: screen %v, group %v", screenErr, groupErr)
	}

	// A new revision is a different presentation and needs its own
	// approval, as for library content.
	unassignBoth()
	if _, err := pool.Exec(ctx, `UPDATE playlists SET revision=revision+1 WHERE id=$1`, playlistID); err != nil {
		t.Fatal(err)
	}
	if screenErr, groupErr := assignBoth(); !errors.Is(screenErr, approvals.ErrNotApproved) || !errors.Is(groupErr, approvals.ErrNotApproved) {
		t.Fatalf("assign a new revision: screen %v, group %v, want ErrNotApproved", screenErr, groupErr)
	}
	policy.policy = "off"
	if err := playlistService.AssignGroupPresentation(ctx, groupID, &playlistID, nil, owner); err != nil {
		t.Fatal(err)
	}
	var groupInUse *installer.InUseError
	if err := inst.Remove(ctx, repositoryStatusID, owner); !errors.As(err, &groupInUse) || groupInUse.Resources[0].Kind != "managed_playlist" {
		t.Fatalf("removal with a group assignment = %v", err)
	}
	if err := playlistService.UnassignGroup(ctx, groupID, owner); err != nil {
		t.Fatal(err)
	}

	if _, err := playlistService.Assign(ctx, screenID, playlistID, owner); err != nil {
		t.Fatalf("assign the managed playlist: %v", err)
	}
	var inUse *installer.InUseError
	if err := inst.Remove(ctx, repositoryStatusID, owner); !errors.As(err, &inUse) || inUse.Resources[0].Kind != "managed_playlist" {
		t.Fatalf("removal with an assigned playlist = %v", err)
	}
	if _, err := playlistService.Unassign(ctx, screenID, owner); err != nil {
		t.Fatalf("unassign the managed playlist: %v", err)
	}

	// Removal deletes the managed presentation, the settings, the token,
	// and the connection record.
	if err := inst.Remove(ctx, repositoryStatusID, owner); err != nil {
		t.Fatal(err)
	}
	var live int
	if err := pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM playlists WHERE id=$1 AND deleted_at IS NULL)+
		(SELECT count(*) FROM data_sources WHERE id=$2 AND deleted_at IS NULL)+
		(SELECT count(*) FROM external_package_managed_presentations WHERE package_id=$3)`, playlistID, dataSourceID, repositoryStatusID).Scan(&live); err != nil || live != 0 {
		t.Fatalf("managed presentation after removal: %d %v", live, err)
	}
	// A removed package has nothing left to assign.
	if assignable, err := inst.ManagedPlaylists(ctx); err != nil || len(assignable) != 0 {
		t.Fatalf("assignable managed playlists after removal = %+v %v", assignable, err)
	}
	if _, err := playlistService.Assign(ctx, screenID, playlistID, owner); !errors.Is(err, playlists.ErrNotFound) {
		t.Fatalf("assign after removal = %v, want playlists.ErrNotFound", err)
	}
	if _, err := host.GetPackageSettings(ctx, repositoryStatusID); !errors.Is(err, plugins.ErrPluginNotFound) {
		t.Fatalf("settings after removal: %v", err)
	}
	var remaining int
	if err := pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM plugin_settings WHERE plugin_id=$1)+(SELECT count(*) FROM plugin_secrets WHERE plugin_id=$1)+
		(SELECT count(*) FROM plugin_connections WHERE plugin_id=$1)`, repositoryStatusID).Scan(&remaining); err != nil || remaining != 0 {
		t.Fatalf("records after removal: %d %v", remaining, err)
	}
	if status, err := service.InvokeJob(ctx, repositoryStatusID, "refresh"); err == nil && status == 0 {
		t.Fatal("a removed package ran its job")
	}
	if strings.Contains(strings.Join(installedIDs(t, inst), ","), repositoryStatusID) {
		t.Fatal("the package is still installed")
	}
}

// reviewPolicySettings is the organization setting the review gate reads,
// changed by the test between assignments.
type reviewPolicySettings struct{ policy string }

func (s *reviewPolicySettings) Organization(context.Context) (settings.Document, error) {
	return settings.Document{Values: map[string]any{"content.review_policy": s.policy}}, nil
}

func equalRows(left, right []statusRow) bool {
	if len(left) != len(right) {
		return false
	}
	for index := range left {
		if left[index] != right[index] {
			return false
		}
	}
	return true
}

func installedIDs(t *testing.T, inst *installer.Service) []string {
	t.Helper()
	items, err := inst.List(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	ids := make([]string, 0, len(items))
	for _, item := range items {
		ids = append(ids, item.PackageID)
	}
	return ids
}

func (s *reviewPolicySettings) OrganizationInTx(ctx context.Context, _ pgx.Tx) (settings.Document, error) {
	return s.Organization(ctx)
}
