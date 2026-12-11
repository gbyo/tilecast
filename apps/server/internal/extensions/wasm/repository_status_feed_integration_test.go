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
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/audit"
	"github.com/tilecast/tilecast/apps/server/internal/contentdefs"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/installer"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/packages"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/services"
	"github.com/tilecast/tilecast/apps/server/internal/layouts"
	"github.com/tilecast/tilecast/apps/server/internal/managedpresentations"
	"github.com/tilecast/tilecast/apps/server/internal/media"
	"github.com/tilecast/tilecast/apps/server/internal/outbound"
	"github.com/tilecast/tilecast/apps/server/internal/outbound/outboundtest"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	"github.com/tilecast/tilecast/apps/server/internal/pluginsecrets"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

// legacyStatusRig is Repository Status 1.0.0 installed through the real
// verifier, installer, and host, after its first configured run created its
// managed Data Source, Widget, and Playlist.
type legacyStatusRig struct {
	pool                               *pgxpool.Pool
	owner                              uuid.UUID
	inst                               *installer.Service
	playlists                          *playlists.Service
	installed                          installer.InstalledPackage
	verify                             func(dir string) installer.Activation
	run                                func()
	playlistID, widgetID, dataSourceID uuid.UUID
}

func newLegacyStatusRig(t *testing.T) *legacyStatusRig {
	t.Helper()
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
	return &legacyStatusRig{pool: pool, owner: owner, inst: inst, playlists: playlistService, installed: installed,
		verify: verify, run: run, playlistID: playlistID, widgetID: widgetID, dataSourceID: dataSourceID}
}

// screen adds a screen whose Player reports the native capabilities of this
// Server, with data.expiry@1 when expires is true.
func (r *legacyStatusRig) screen(t *testing.T, name string, expires bool) uuid.UUID {
	t.Helper()
	ctx := context.Background()
	id := uuid.New()
	if _, err := r.pool.Exec(ctx, `INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,
		android_version,player_version,screen_width,screen_height,density,locale,timezone)
		VALUES($1,(SELECT id FROM organization_settings WHERE singleton),$2,$3,'linux','Test','Display','Linux','1',1920,1080,1,'en-US','UTC')`,
		id, uuid.NewString(), name); err != nil {
		t.Fatal(err)
	}
	r.reportExpiry(t, id, expires)
	return id
}

func (r *legacyStatusRig) reportExpiry(t *testing.T, screen uuid.UUID, expires bool) {
	t.Helper()
	capabilities := map[string]int{"environment.time": 1, "layout.playlist_widgets": 1}
	for name, version := range playlists.NativePresentationCapabilities {
		capabilities[name] = version
	}
	if expires {
		capabilities["data.expiry"] = 1
	} else {
		delete(capabilities, "data.expiry")
	}
	encoded, _ := json.Marshal(capabilities)
	if _, err := r.pool.Exec(context.Background(), `INSERT INTO screen_player_status(screen_id,presentation_schema_versions,native_presentation_capabilities,web_runtime_version,player_version_code)
		VALUES($1,'{1,2,3}'::int[],$2,2,40)
		ON CONFLICT(screen_id) DO UPDATE SET native_presentation_capabilities=EXCLUDED.native_presentation_capabilities`, screen, encoded); err != nil {
		t.Fatal(err)
	}
}

// The update from the released Repository Status 1.0.0, which writes its
// table through managed-presentations.manage@1, to the current sample, which
// publishes the same rows as a feed. Both modules run through the real
// verifier, installer, and host. The screen that plays the legacy playlist
// keeps playing it, and the rows it shows come from the feed.
func TestRepositoryStatusUpdateAdoptsTheManagedTable(t *testing.T) {
	rig := newLegacyStatusRig(t)
	ctx := context.Background()
	pool, owner, inst, playlistService, run, verify := rig.pool, rig.owner, rig.inst, rig.playlists, rig.run, rig.verify
	installed, playlistID, widgetID, dataSourceID := rig.installed, rig.playlistID, rig.widgetID, rig.dataSourceID
	// A screen plays the legacy playlist. Its Player removes data at its
	// expiry, which a feed needs.
	screenID := rig.screen(t, "Lobby", true)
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

// The adoption leaves every use of the legacy content as it was: a Display
// Group assignment, a schedule, a Quick Present of the Widget, a published
// Layout that nests the Playlist, and a library Playlist that composes the
// Widget and waits for review. A Display Group member whose Player cannot
// expire data holds the update until it can.
func TestRepositoryStatusAdoptionKeepsEveryUseOfTheLegacyContent(t *testing.T) {
	rig := newLegacyStatusRig(t)
	ctx := context.Background()
	pool, owner := rig.pool, rig.owner
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	publish := func(playlist uuid.UUID) {
		t.Helper()
		snapshot, err := rig.playlists.DraftSnapshot(ctx, playlist)
		if err != nil {
			t.Fatal(err)
		}
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(ctx) //nolint:errcheck
		published, err := rig.playlists.PublishSnapshotTx(ctx, tx, playlist, snapshot.Document, snapshot.WorkingRevision, owner)
		if err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		rig.playlists.NotifyPublication(published.Changes)
	}

	// A Display Group with a current Player and an older one.
	hallA, hallB := rig.screen(t, "Hall A", true), rig.screen(t, "Hall B", false)
	group := uuid.New()
	exec(`INSERT INTO screen_groups(id,organization_id,name,created_by) SELECT $1,id,'Halls',$2 FROM organization_settings`, group, owner)
	exec(`INSERT INTO screen_group_memberships(screen_group_id,screen_id,added_by) VALUES($1,$2,$4),($1,$3,$4)`, group, hallA, hallB, owner)
	exec(`INSERT INTO screen_group_playlist_assignments(screen_group_id,playlist_id,assigned_by) VALUES($1,$2,$3)`, group, rig.playlistID, owner)

	// A schedule shows the legacy Playlist on the gym screen.
	gym := rig.screen(t, "Gym", true)
	schedule := uuid.New()
	now := time.Now().UTC()
	exec(`INSERT INTO schedules(id,organization_id,name,playlist_id,type,timezone,priority,enabled,one_time_start,one_time_end,created_by)
		SELECT $1,id,'Open house',$2,'one_time','UTC',1,TRUE,$3,$4,$5 FROM organization_settings`, schedule, rig.playlistID, now.Add(-time.Hour), now.Add(time.Hour), owner)
	exec(`INSERT INTO schedule_targets(schedule_id,target_type,screen_id) VALUES($1,'screen',$2)`, schedule, gym)

	// Quick Present shows the legacy Widget on the office screen.
	office := rig.screen(t, "Office", true)
	exec(`INSERT INTO presentation_overrides(id,organization_id,target_type,target_id,content_type,content_id,duration_seconds,created_by)
		SELECT $1,id,'screen',$2,'asset',$3,0,$4 FROM organization_settings`, uuid.New(), office, rig.widgetID, owner)

	// A published Layout nests the legacy Playlist, and a published library
	// Playlist on the library screen holds the Layout.
	layoutService := layouts.NewService(pool)
	layoutService.SetManifestInvalidator(rig.playlists)
	layout, err := layoutService.Create(ctx, owner, "Status wall", "", "landscape", 1920, 1080)
	if err != nil {
		t.Fatal(err)
	}
	layout, err = layoutService.SaveDraft(ctx, layout.ID, owner, layout.DraftRevision, layouts.Document{
		SchemaVersion: 2,
		Canvas:        layouts.Canvas{Width: 1920, Height: 1080, Orientation: "landscape", BackgroundColor: "#0E141B", SafeAreaPercent: 5},
		Placements: []layouts.Placement{{ID: uuid.New(), Type: "playlistZone", Name: "Status", Width: 1920, Height: 1080, Layer: 1, Opacity: 1,
			Visible: true, PlaylistID: &rig.playlistID}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := layoutService.Publish(ctx, layout.ID, owner, layout.DraftRevision); err != nil {
		t.Fatal(err)
	}
	wall, err := rig.playlists.Create(ctx, owner, "Library wall", "", "static")
	if err != nil {
		t.Fatal(err)
	}
	minute := int64(60_000)
	if _, err := rig.playlists.AddItem(ctx, wall.ID, owner, playlists.ItemInput{LayoutID: &layout.ID, DurationMS: &minute}); err != nil {
		t.Fatal(err)
	}
	publish(wall.ID)
	library := rig.screen(t, "Library", true)
	if _, err := rig.playlists.Assign(ctx, library, wall.ID, owner); err != nil {
		t.Fatal(err)
	}

	// A library Playlist composes the legacy Widget. Its published revision
	// is live, and a later draft waits for review.
	news, err := rig.playlists.Create(ctx, owner, "Morning news", "", "static")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := rig.playlists.AddItem(ctx, news.ID, owner, playlists.ItemInput{AssetID: rig.widgetID, DurationMS: &minute, DeliveryPolicy: "stream"}); err != nil {
		t.Fatal(err)
	}
	publish(news.ID)
	if _, err := rig.playlists.AddItem(ctx, news.ID, owner, playlists.ItemInput{AssetID: rig.widgetID, DurationMS: &minute, DeliveryPolicy: "stream"}); err != nil {
		t.Fatal(err)
	}
	submission := uuid.New()
	exec(`INSERT INTO content_submissions(id,content_type,content_id,working_revision,snapshot,snapshot_sha256,submitted_by,status)
		VALUES($1,'playlist',$2,1,'{}'::jsonb,$3,$4,'in_review')`, submission, news.ID, strings.Repeat("0", 64), owner)

	// uses records every row the adoption must leave alone.
	uses := func() string {
		t.Helper()
		var state string
		if err := pool.QueryRow(ctx, `SELECT concat_ws('|',
			(SELECT string_agg(screen_id::text||'>'||playlist_id::text,',' ORDER BY screen_id) FROM screen_playlist_assignments),
			(SELECT string_agg(screen_group_id::text||'>'||playlist_id::text,',') FROM screen_group_playlist_assignments),
			(SELECT playlist_id::text||enabled::text FROM schedules WHERE id=$1),
			(SELECT string_agg(content_id::text||coalesce(stopped_at::text,'live'),',') FROM presentation_overrides),
			(SELECT published_revision_id::text FROM layouts WHERE id=$2),
			(SELECT string_agg(i.playlist_id::text||'@'||i.asset_id::text,',' ORDER BY i.playlist_id) FROM playlist_items i WHERE i.asset_id=$3),
			(SELECT count(*)::text FROM playlist_draft_items WHERE playlist_id=$4),
			(SELECT status FROM content_submissions WHERE id=$5),
			(SELECT system_managed::text FROM playlists WHERE id=$6),
			(SELECT system_managed::text FROM assets WHERE id=$3),
			(SELECT configuration::text FROM widgets WHERE asset_id=$3))`,
			schedule, layout.ID, rig.widgetID, news.ID, submission, rig.playlistID).Scan(&state); err != nil {
			t.Fatal(err)
		}
		return state
	}
	before := uses()

	next := rig.verify(repositoryStatusFeedDir(t))
	plan, err := rig.inst.PreviewAdoption(ctx, next.Manifest)
	if err != nil || plan == nil {
		t.Fatalf("plan = %+v, %v", plan, err)
	}
	// The group, the schedule, the Layout's draft and published revision,
	// the composing Playlist, and the Quick Present.
	if plan.Uses != 6 || !slices.Equal(plan.Blocked, []string{"Hall B"}) {
		t.Fatalf("plan uses %d, blocked %v", plan.Uses, plan.Blocked)
	}
	next.Replaces = rig.installed.Digest
	next.AdoptLegacy = true
	var refused *installer.AdoptionError
	if _, err := rig.inst.Activate(ctx, next); !errors.As(err, &refused) || !strings.Contains(refused.Reason, "Hall B") {
		t.Fatalf("update with an older Player in the group = %v", err)
	}
	if after := uses(); after != before {
		t.Fatalf("a refused update changed the legacy content:\n%s\n%s", before, after)
	}

	// Once the Player can expire data, the update goes through and leaves
	// every use as it was.
	rig.reportExpiry(t, hallB, true)
	installed, err := rig.inst.Activate(ctx, next)
	if err != nil || installed.Version != "2.0.0" {
		t.Fatalf("update = %+v, %v", installed, err)
	}
	if after := uses(); after != before {
		t.Fatalf("the adoption changed the legacy content:\n%s\n%s", before, after)
	}
	var provider string
	if err := pool.QueryRow(ctx, `SELECT provider FROM data_sources WHERE id=$1`, rig.dataSourceID).Scan(&provider); err != nil || provider != repositoryStatusID+".repositories" {
		t.Fatalf("adopted provider = %s, %v", provider, err)
	}
	// The managed service refuses to edit the adopted Playlist, and the
	// legacy Playlist stays protected from ordinary edits.
	if _, err := rig.playlists.AddItem(ctx, rig.playlistID, owner, playlists.ItemInput{AssetID: rig.widgetID, DurationMS: &minute, DeliveryPolicy: "stream"}); err == nil {
		t.Fatal("an ordinary edit changed the adopted legacy Playlist")
	}
}
