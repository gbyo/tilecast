package wasm

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/google/uuid"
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
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

// The update from the released Repository Status 1.0.0, which writes its
// table through managed-presentations.manage@1, to the current sample, which
// publishes the same rows as a feed. Both modules run through the real
// verifier, installer, and host. The screen that plays the legacy playlist
// keeps playing it, and the rows it shows come from the feed.
func TestRepositoryStatusUpdateAdoptsTheManagedTable(t *testing.T) {
	pool := kvPool(t)
	ctx := context.Background()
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
	playlistService := playlists.NewService(pool, nil)
	inst := installer.NewService(pool, "1.0.0", installer.WithUnsignedDevelopmentAllowed(),
		installer.WithFeeds(host), installer.WithAdoptionTargets(playlistService))

	contentDir := filepath.Join(t.TempDir(), "content")
	var layout string
	var verified packages.VerifiedPackage
	// verify packs one package directory and checks it the way an install
	// does. It answers the activation to confirm.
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
	legacy := verify(repositoryStatusDir(t))
	installed, err := inst.Activate(ctx, legacy)
	if err != nil {
		t.Fatal(err)
	}

	rawSource, err := os.ReadFile(filepath.Join(repositoryStatusDir(t), "data-sources", "repositories", "tilecast.datasource.json"))
	if err != nil {
		t.Fatal(err)
	}
	source, err := contentdefs.DecodePackageDataSource(repositoryStatusID, rawSource, contentdefs.PackageSource(repositoryStatusID, "1.0.0", installed.Digest))
	if err != nil {
		t.Fatal(err)
	}
	mediaService := media.NewService(pool, nil, media.Config{})
	mediaService.SetContentDefinitions(packageCatalogs{Provider: contentdefs.NewProvider(contentdefs.MustLoad()), source: source})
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
	run := func() {
		t.Helper()
		status, err := service.InvokeJob(ctx, repositoryStatusID, "refresh")
		if err != nil || status != 0 {
			t.Fatalf("refresh = %d %v", status, err)
		}
	}

	// Version 1.0.0 creates its managed table on its first configured run.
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
	var playlistID, widgetID, dataSourceID uuid.UUID
	if err := pool.QueryRow(ctx, `SELECT playlist_id,widget_id,data_source_id FROM external_package_managed_presentations WHERE package_id=$1`,
		repositoryStatusID).Scan(&playlistID, &widgetID, &dataSourceID); err != nil {
		t.Fatalf("managed presentation: %v", err)
	}
	// A screen plays the legacy playlist.
	screenID := uuid.New()
	if _, err := pool.Exec(ctx, `INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,
		android_version,player_version,screen_width,screen_height,density,locale,timezone)
		VALUES($1,(SELECT id FROM organization_settings WHERE singleton),$2,'Lobby','linux','Test','Display','Linux','1',1920,1080,1,'en-US','UTC')`,
		screenID, uuid.NewString()); err != nil {
		t.Fatal(err)
	}
	// Its Player removes data at its expiry, which a feed needs.
	capabilities := map[string]int{"environment.time": 1, "data.expiry": 1}
	for name, version := range playlists.NativePresentationCapabilities {
		capabilities[name] = version
	}
	encoded, _ := json.Marshal(capabilities)
	if _, err := pool.Exec(ctx, `INSERT INTO screen_player_status(screen_id,presentation_schema_versions,native_presentation_capabilities,web_runtime_version,player_version_code)
		VALUES($1,'{1,2,3}'::int[],$2,2,40)`, screenID, encoded); err != nil {
		t.Fatal(err)
	}
	if _, err := playlistService.Assign(ctx, screenID, playlistID, owner); err != nil {
		t.Fatal(err)
	}

	// The update review describes the move, and the update waits for the
	// operator's confirmation.
	next := verify(repositoryStatusFeedDir(t))
	plan, err := inst.PreviewAdoption(ctx, next.Manifest)
	if err != nil || plan == nil || plan.Feed != "repositories" || plan.DataSource.ID != dataSourceID || plan.Playlist.ID != playlistID || plan.Uses != 1 || len(plan.Blocked) != 0 {
		t.Fatalf("plan = %+v, %v", plan, err)
	}
	next.Replaces = installed.Digest
	var required *installer.AdoptionRequiredError
	if _, err := inst.Activate(ctx, next); !errors.As(err, &required) {
		t.Fatalf("unconfirmed update = %v", err)
	}
	next.AdoptLegacy = true
	if installed, err = inst.Activate(ctx, next); err != nil || installed.Version != "2.0.0" {
		t.Fatalf("update = %+v, %v", installed, err)
	}

	// The legacy Data Source is the feed's dataset now, with the rows of the
	// last legacy run as its first revision.
	feedState := func() (provider string, systemManaged bool, revision int64, ids []string) {
		t.Helper()
		var raw []string
		if err := pool.QueryRow(ctx, `SELECT d.provider,d.system_managed,f.revision,
			COALESCE((SELECT array_agg(record->>'id' ORDER BY ordinal) FROM data_source_refresh_states s,
				jsonb_array_elements(s.cached_payload->'datasets'->0->'records') WITH ORDINALITY AS r(record,ordinal) WHERE s.data_source_id=d.id),'{}')
			FROM data_sources d JOIN plugin_feed_datasets f ON f.id=d.id WHERE d.id=$1 AND d.deleted_at IS NULL`, dataSourceID).
			Scan(&provider, &systemManaged, &revision, &raw); err != nil {
			t.Fatalf("feed dataset: %v", err)
		}
		return provider, systemManaged, revision, raw
	}
	provider, systemManaged, revision, ids := feedState()
	if provider != repositoryStatusID+".repositories" || systemManaged || revision != 1 || len(ids) != 2 {
		t.Fatalf("after the update: %s managed=%v revision %d records %v", provider, systemManaged, revision, ids)
	}

	// The feed job publishes over the adopted rows with stable record IDs.
	run()
	if provider, _, revision, ids = feedState(); revision != 2 || !slices.Equal(ids, []string{"example/signs", "example/missing"}) {
		t.Fatalf("after the feed job: %s revision %d records %v", provider, revision, ids)
	}
	// The screen still plays the legacy playlist, whose Widget still reads
	// the same Data Source.
	var assigned uuid.UUID
	var bound bool
	if err := pool.QueryRow(ctx, `SELECT (SELECT playlist_id FROM screen_playlist_assignments WHERE screen_id=$1),
		(SELECT configuration->>'dataSourceId'=$3::text FROM widgets WHERE asset_id=$2)`, screenID, widgetID, dataSourceID).
		Scan(&assigned, &bound); err != nil || assigned != playlistID || !bound {
		t.Fatalf("assignment %s, Widget bound %v, %v", assigned, bound, err)
	}
	// Version 1.0.0 cannot write the adopted table, so a rollback to it is
	// refused.
	if _, err := inst.Rollback(ctx, repositoryStatusID, owner); !errors.Is(err, installer.ErrLegacyAfterAdoption) {
		t.Fatalf("rollback = %v", err)
	}
}
