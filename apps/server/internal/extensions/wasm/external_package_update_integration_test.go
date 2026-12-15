package wasm

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/contentdefs"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/installer"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/packages"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/services"
	"github.com/tilecast/tilecast/apps/server/internal/managedpresentations"
	"github.com/tilecast/tilecast/apps/server/internal/media"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	"github.com/tilecast/tilecast/apps/server/internal/version"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

// TestExternalPackageUpdateAdoptsLegacyFixture updates a built external
// package from a version that writes its content through
// managed-presentations.manage@1 to a version whose feed takes over that
// content, through the real verifier, installer, and host. A package
// repository runs it against its own releases:
//
//	TILECAST_LEGACY_PACKAGE_FIXTURE=<built package directory of the old version>
//	TILECAST_FEED_PACKAGE_FIXTURE=<built package directory of the new version>
//
// The old version's jobs run once to create the managed content, which a
// screen then plays. The update must take over the data, keep the legacy
// Widget and its renderer, publish from the new version, and refuse a
// rollback.
func TestExternalPackageUpdateAdoptsLegacyFixture(t *testing.T) {
	legacyDir, feedDir := os.Getenv("TILECAST_LEGACY_PACKAGE_FIXTURE"), os.Getenv("TILECAST_FEED_PACKAGE_FIXTURE")
	if legacyDir == "" || feedDir == "" {
		t.Skip("TILECAST_LEGACY_PACKAGE_FIXTURE and TILECAST_FEED_PACKAGE_FIXTURE are not set")
	}
	pool := kvPool(t)
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `TRUNCATE organization_settings,users,plugin_kv,external_plugin_kv,plugin_secret_deks,installed_packages,screens CASCADE`); err != nil {
		t.Fatal(err)
	}
	owner := uuid.New()
	if _, err := pool.Exec(ctx, `INSERT INTO organization_settings(singleton,organization_name,id) VALUES(TRUE,'Package update',$1)`, uuid.New()); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO users(id,name,username,password_hash,role) VALUES($1,'Owner','update-owner','unused','owner')`, owner); err != nil {
		t.Fatal(err)
	}

	managed := managedpresentations.NewService(pool)
	host := plugins.NewService(pool, nil, plugins.WithManagedPresentations(managed))
	playlistService := playlists.NewService(pool, nil)
	// A Development build accepts the range of any published package.
	inst := installer.NewService(pool, version.DevelopmentVersion, installer.WithUnsignedDevelopmentAllowed(),
		installer.WithFeeds(host), installer.WithAdoptionTargets(playlistService))
	contentDir := filepath.Join(t.TempDir(), "content")
	var layout string
	var verified packages.VerifiedPackage
	verify := func(dir string) installer.Activation {
		t.Helper()
		raw, err := os.ReadFile(filepath.Join(dir, "tilecast.package.json"))
		if err != nil {
			t.Fatal(err)
		}
		manifest, err := packagemanifest.Parse(raw)
		if err != nil {
			t.Fatal(err)
		}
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
		return installer.Activation{Manifest: verified.Manifest, Digest: verified.Digest, SourceKind: installer.SourceCustom,
			SourceReference: manifest.Repository, RegistryReference: manifest.Distribution.OCI, Trust: installer.TrustUnsignedDevelopment,
			InstalledBy: owner, Contributions: claims}
	}

	legacy := verify(legacyDir)
	packageID := legacy.Manifest.PackageID
	installed, err := inst.Activate(ctx, legacy)
	if err != nil {
		t.Fatal(err)
	}
	// The catalog knows the old version's contributions, as the Server's
	// catalog provider does for an installed package.
	var widgets []contentdefs.WidgetDefinition
	var sources []contentdefs.DataSourceDefinition
	origin := contentdefs.PackageSource(packageID, legacy.Manifest.PackageVersion, installed.Digest)
	for _, claim := range legacy.Contributions {
		switch claim.Kind {
		case "widget":
			raw, err := os.ReadFile(filepath.Join(contentDir, filepath.FromSlash(claim.Path), "tilecast.widget.json"))
			if err != nil {
				t.Fatal(err)
			}
			definition, err := contentdefs.DecodePackageWidget(packageID, raw, origin)
			if err != nil {
				t.Fatal(err)
			}
			widgets = append(widgets, definition)
		case "dataSource":
			raw, err := os.ReadFile(filepath.Join(contentDir, filepath.FromSlash(claim.Path), "tilecast.datasource.json"))
			if err != nil {
				t.Fatal(err)
			}
			definition, err := contentdefs.DecodePackageDataSource(packageID, raw, origin)
			if err != nil {
				t.Fatal(err)
			}
			sources = append(sources, definition)
		}
	}
	catalog, err := contentdefs.MustLoad().WithExternal(widgets, sources)
	if err != nil {
		t.Fatal(err)
	}
	mediaService := media.NewService(pool, nil, media.Config{})
	mediaService.SetContentDefinitions(contentdefs.NewProvider(catalog))
	playlistService.SetContentDefinitions(contentdefs.NewProvider(catalog))
	store := NewPostgresKV(pool)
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
	runJobs := func(manifest packagemanifest.Manifest) {
		t.Helper()
		for _, job := range manifest.Capabilities.Background.Jobs {
			if status, err := service.InvokeJob(ctx, packageID, job.ID); err != nil || status != 0 {
				t.Fatalf("job %s of %s = %d %v", job.ID, manifest.PackageVersion, status, err)
			}
		}
	}

	// One screen with a current Player, so the package has a fleet to read.
	screen := uuid.New()
	if _, err := pool.Exec(ctx, `INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,
		android_version,player_version,screen_width,screen_height,density,locale,timezone)
		VALUES($1,(SELECT id FROM organization_settings WHERE singleton),$2,'Lobby','linux','Test','Display','Linux','1',1920,1080,1,'en-US','UTC')`,
		screen, uuid.NewString()); err != nil {
		t.Fatal(err)
	}
	capabilities := map[string]int{"environment.time": 1, "data.expiry": 1, "layout.playlist_widgets": 1}
	for name, version := range playlists.NativePresentationCapabilities {
		capabilities[name] = version
	}
	encoded, _ := json.Marshal(capabilities)
	if _, err := pool.Exec(ctx, `INSERT INTO screen_player_status(screen_id,presentation_schema_versions,native_presentation_capabilities,web_runtime_version,player_version_code)
		VALUES($1,'{1,2,3}'::int[],$2,2,40)`, screen, encoded); err != nil {
		t.Fatal(err)
	}

	runJobs(legacy.Manifest)
	var playlistID, widgetID, dataSourceID uuid.UUID
	var widgetProvider, legacyConfiguration string
	if err := pool.QueryRow(ctx, `SELECT m.playlist_id,m.widget_id,m.data_source_id,w.provider,d.configuration::text
		FROM external_package_managed_presentations m JOIN widgets w ON w.asset_id=m.widget_id JOIN data_sources d ON d.id=m.data_source_id
		WHERE m.package_id=$1`, packageID).Scan(&playlistID, &widgetID, &dataSourceID, &widgetProvider, &legacyConfiguration); err != nil {
		t.Fatalf("the old version created no managed presentation: %v", err)
	}
	var legacyRecords struct {
		Records []json.RawMessage `json:"records"`
	}
	if err := json.Unmarshal([]byte(legacyConfiguration), &legacyRecords); err != nil || len(legacyRecords.Records) == 0 {
		t.Fatalf("the old version wrote no records: %s", legacyConfiguration)
	}
	if _, err := playlistService.Assign(ctx, screen, playlistID, owner); err != nil {
		t.Fatal(err)
	}

	next := verify(feedDir)
	migration := next.Manifest.Migrations
	if migration == nil || migration.ManagedPresentation == nil {
		t.Fatal("the new version declares no managed presentation migration")
	}
	feed, ok := next.Manifest.FeedByID(migration.ManagedPresentation.Feed)
	if !ok {
		t.Fatalf("the new version declares no feed %q", migration.ManagedPresentation.Feed)
	}
	plan, err := inst.PreviewAdoption(ctx, next.Manifest)
	if err != nil || plan == nil || plan.DataSource.ID != dataSourceID || plan.Widget.ID != widgetID || plan.Playlist.ID != playlistID || plan.Uses != 1 || len(plan.Blocked) != 0 {
		t.Fatalf("plan = %+v, %v", plan, err)
	}
	next.Replaces = installed.Digest
	var required *installer.AdoptionRequiredError
	if _, err := inst.Activate(ctx, next); !errors.As(err, &required) {
		t.Fatalf("unconfirmed update = %v", err)
	}
	next.AdoptLegacy = true
	if installed, err = inst.Activate(ctx, next); err != nil {
		t.Fatalf("update: %v", err)
	}

	// The Data Source is the feed's dataset with the old version's records.
	adopted := func() (provider string, revision, records int64) {
		t.Helper()
		if err := pool.QueryRow(ctx, `SELECT d.provider,f.revision,
			COALESCE((SELECT jsonb_array_length(s.cached_payload->'datasets'->0->'records') FROM data_source_refresh_states s WHERE s.data_source_id=d.id),0)
			FROM data_sources d JOIN plugin_feed_datasets f ON f.id=d.id WHERE d.id=$1 AND d.deleted_at IS NULL`, dataSourceID).
			Scan(&provider, &revision, &records); err != nil {
			t.Fatalf("feed dataset: %v", err)
		}
		return
	}
	provider, revision, records := adopted()
	if provider != feed.ProviderID(packageID) || revision != 1 || records != int64(len(legacyRecords.Records)) {
		t.Fatalf("after the update: %s revision %d with %d of %d records", provider, revision, records, len(legacyRecords.Records))
	}
	// The legacy Widget keeps its renderer: a core Widget, or one the new
	// version still contributes.
	var provided string
	var stillManaged bool
	if err := pool.QueryRow(ctx, `SELECT w.provider,a.system_managed FROM widgets w JOIN assets a ON a.id=w.asset_id WHERE w.asset_id=$1`, widgetID).
		Scan(&provided, &stillManaged); err != nil || provided != widgetProvider || !stillManaged {
		t.Fatalf("legacy Widget %s managed=%v, %v", provided, stillManaged, err)
	}
	if strings.HasPrefix(widgetProvider, packageID+".") && !slices.ContainsFunc(next.Contributions, func(claim installer.Contribution) bool {
		return claim.Kind == "widget" && claim.ID == widgetProvider
	}) {
		t.Fatalf("the new version drops %s, the renderer of the legacy Widget", widgetProvider)
	}

	// The new version publishes over the adopted revision.
	runJobs(next.Manifest)
	if _, revision, _ = adopted(); revision != 2 {
		t.Fatalf("after the new version's jobs the revision is %d", revision)
	}
	var assigned uuid.UUID
	if err := pool.QueryRow(ctx, `SELECT playlist_id FROM screen_playlist_assignments WHERE screen_id=$1`, screen).Scan(&assigned); err != nil || assigned != playlistID {
		t.Fatalf("assignment %s, %v", assigned, err)
	}
	if _, err := inst.Rollback(ctx, packageID, owner); !errors.Is(err, installer.ErrLegacyAfterAdoption) {
		t.Fatalf("rollback = %v", err)
	}
}
