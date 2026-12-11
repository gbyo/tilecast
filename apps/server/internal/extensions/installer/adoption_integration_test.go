package installer

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/services"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

// Adoption of a legacy managed presentation (docs/packages.md#legacy-managed-presentations):
// a version 6 update hands the data to a feed only with the operator's
// confirmation, keeps the legacy Widget and Playlist as they are, and cannot
// be undone by running the legacy version again.

const legacyPackage = "acme.fleet-monitor"

// blockedScreens is the screen check of an adoption: the names it reports.
type blockedScreens []string

func (b blockedScreens) ScreensWithoutDataExpiryInTx(context.Context, pgx.Tx, uuid.UUID) ([]string, error) {
	return b, nil
}

type adoptionFixture struct {
	*feedFixture
	legacy legacyManaged
}

// newAdoptionFixture installs version 1 of a package that published a table
// of screens through managed-presentations.manage@1, with its Data Source,
// Widget, and Playlist, as its first job leaves them.
func newAdoptionFixture(t *testing.T, blocked blockedScreens, records string) *adoptionFixture {
	t.Helper()
	f := newFeedFixture(t)
	host := plugins.NewService(f.pool, nil)
	f.service = NewService(f.pool, "1.7.0", WithFeeds(host), WithAdoptionTargets(blocked), WithReserved(func(_, id string) (string, bool) {
		return plugins.BundledFeedOwner(id)
	}))
	ctx := context.Background()
	for _, table := range []string{"external_package_managed_presentations", "playlists", "assets"} {
		if _, err := f.pool.Exec(ctx, `TRUNCATE `+table+` CASCADE`); err != nil {
			t.Fatal(err)
		}
	}
	f.activate(t, legacyActivation(t, "1.0.0"))
	a := &adoptionFixture{feedFixture: f}
	a.legacy.dataSource, a.legacy.widget, a.legacy.playlist = uuid.New(), uuid.New(), uuid.New()
	payload := `{"datasets":[{"id":"records","kind":"records","fields":[{"key":"name","label":"Screen","type":"text"},{"key":"plays","label":"Plays","type":"integer"}],"records":[]}]}`
	for _, statement := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO data_sources(id,organization_id,name,description,provider,config_version,configuration,system_managed)
			SELECT $1,id,'Fleet status','',$2,1,$3::jsonb,TRUE FROM organization_settings`,
			[]any{a.legacy.dataSource, legacyPackage + ".fleet", `{"records":` + records + `}`}},
		{`INSERT INTO data_source_refresh_states(data_source_id,next_refresh_at,cached_payload,cache_expires_at)
			VALUES($1,now()+interval '1 day',$2::jsonb,now()+interval '1 day')`, []any{a.legacy.dataSource, payload}},
		{`INSERT INTO assets(id,organization_id,name,type,original_filename,detected_mime_type,sha256,original_size,processing_status,system_managed)
			SELECT $1,id,'Fleet board','widget','widget.json','application/json',$2,10,'ready',TRUE FROM organization_settings`,
			[]any{a.legacy.widget, make([]byte, 32)}},
		{`INSERT INTO widgets(asset_id,provider,configuration,managed_data_source_id) VALUES($1,$2,$3::jsonb,$4)`,
			[]any{a.legacy.widget, legacyPackage + ".board", fmt.Sprintf(`{"dataSourceId":%q}`, a.legacy.dataSource), a.legacy.dataSource}},
		{`INSERT INTO playlists(id,organization_id,name,description,system_managed)
			SELECT $1,id,'Fleet Monitor','',TRUE FROM organization_settings`, []any{a.legacy.playlist}},
		{`INSERT INTO playlist_items(id,playlist_id,asset_id,position,duration_ms) VALUES($3,$1,$2,0,30000)`, []any{a.legacy.playlist, a.legacy.widget, uuid.New()}},
		{`INSERT INTO external_package_managed_presentations(organization_id,package_id,data_source_id,widget_id,playlist_id)
			SELECT id,$1,$2,$3,$4 FROM organization_settings`, []any{legacyPackage, a.legacy.dataSource, a.legacy.widget, a.legacy.playlist}},
	} {
		if _, err := f.pool.Exec(ctx, statement.sql, statement.args...); err != nil {
			t.Fatal(err)
		}
	}
	return a
}

const legacyContributions = `[{"type":"widget","path":"./widgets/board"},{"type":"dataSource","path":"./data-sources/fleet"}]`

// legacyActivation is a version 5 package that uses
// managed-presentations.manage@1.
func legacyActivation(t *testing.T, version string) Activation {
	t.Helper()
	return packageActivation(t, version, 5, `"services": [{"id": "managed-presentations.manage", "version": 1}]`, "", "",
		Contribution{Kind: "dataSource", ID: legacyPackage + ".fleet", Path: "./data-sources/fleet"})
}

// feedVersion is a version 6 package whose feed "screens" takes over the
// legacy Data Source, when migrations is set.
func feedVersion(t *testing.T, version, fields, migrations string) Activation {
	t.Helper()
	return packageActivation(t, version, 6, `"services": [{"id": "feeds.publish", "version": 1}]`,
		fmt.Sprintf(`"feeds": [{"id":"screens","version":1,"title":"Screen status","expectedRefreshSeconds":300,"fields":[%s]}],`, fields), migrations)
}

func packageActivation(t *testing.T, version string, api int, services, feeds, migrations string, extra ...Contribution) Activation {
	t.Helper()
	contributions := `[{"type":"widget","path":"./widgets/board"}]`
	if len(extra) > 0 {
		contributions = legacyContributions
	}
	if migrations != "" {
		migrations = `"migrations": ` + migrations + `,`
	}
	manifest, err := packagemanifest.Parse([]byte(fmt.Sprintf(`{
  "apiVersion": %d, "packageId": %q, "packageVersion": %q, "name": "Fleet Monitor", "description": "Screen status.",
  "publisher": {"id": "acme", "name": "Acme"}, "repository": "https://github.com/acme/fleet-monitor", "license": "MIT",
  "tilecast": {"version": ">=1.6.0 <2.0.0"}, "distribution": {"oci": "ghcr.io/acme/fleet-monitor"},
  "contributions": %s, "runtime": {"module": "./runtime/server.wasm"}, %s %s
  "capabilities": {"background": {"jobs": [{"id": "refresh", "intervalMinutes": 5}]}, %s}
}`, api, legacyPackage, version, contributions, feeds, migrations, services)))
	if err != nil {
		t.Fatal(err)
	}
	digest := "sha256:" + strings.Repeat(strings.ReplaceAll(version, ".", "b"), 64)[:64]
	return Activation{Manifest: manifest, Digest: digest, SourceKind: SourceCustom, SourceReference: "https://github.com/acme/fleet-monitor",
		RegistryReference: "ghcr.io/acme/fleet-monitor", SignerIdentity: "https://github.com/acme/fleet-monitor/.github/workflows/release.yml",
		Trust: TrustVerified, InstalledBy: uuid.Nil,
		Contributions: append([]Contribution{{Kind: "widget", ID: legacyPackage + ".board", Path: "./widgets/board"}}, extra...)}
}

const (
	screenName   = `{"key":"name","label":"Screen","control":"text","required":true,"maxLength":40}`
	screenPlays  = `{"key":"plays","label":"Plays","control":"integer","minimum":0}`
	adoptScreens = `{"managedPresentation":{"dataSource":"acme.fleet-monitor.fleet","feed":"screens","fromVersions":"<2.0.0"}}`
)

func (a *adoptionFixture) update(t *testing.T, activation Activation, confirmed bool) error {
	t.Helper()
	activation.AdoptLegacy = confirmed
	activation.InstalledBy = a.userID
	var current string
	if err := a.pool.QueryRow(context.Background(), `SELECT digest FROM installed_packages WHERE package_id=$1`, legacyPackage).Scan(&current); err != nil {
		t.Fatal(err)
	}
	activation.Replaces = current
	_, err := a.service.Activate(context.Background(), activation)
	return err
}

// state reads the legacy rows as the adoption leaves them.
func (a *adoptionFixture) state(t *testing.T) (provider string, systemManaged, adopted bool, version, widgetConfiguration string) {
	t.Helper()
	if err := a.pool.QueryRow(context.Background(), `SELECT d.provider,d.system_managed,
		(SELECT adopted_at IS NOT NULL FROM external_package_managed_presentations WHERE package_id=$2),
		(SELECT package_version FROM installed_packages WHERE package_id=$2),
		(SELECT configuration::text FROM widgets WHERE asset_id=$3)
		FROM data_sources d WHERE d.id=$1`, a.legacy.dataSource, legacyPackage, a.legacy.widget).
		Scan(&provider, &systemManaged, &adopted, &version, &widgetConfiguration); err != nil {
		t.Fatal(err)
	}
	return
}

func TestAnUpdateAdoptsTheLegacyDataOnlyWhenConfirmed(t *testing.T) {
	a := newAdoptionFixture(t, nil, `[{"name":"Lobby","plays":12},{"name":"Gym","plays":0}]`)
	next := feedVersion(t, "2.0.0", screenName+","+screenPlays, adoptScreens)

	// The review describes the move before anything changes.
	plan, err := a.service.PreviewAdoption(context.Background(), next.Manifest)
	if err != nil || plan == nil {
		t.Fatalf("preview = %+v, %v", plan, err)
	}
	if plan.Feed != "screens" || plan.DataSource.ID != a.legacy.dataSource || plan.Playlist.Name != "Fleet Monitor" || plan.Widget.Name != "Fleet board" || len(plan.Blocked) != 0 {
		t.Fatalf("plan = %+v", plan)
	}

	var required *AdoptionRequiredError
	if err := a.update(t, next, false); !errors.As(err, &required) || required.Plan.Feed != "screens" {
		t.Fatalf("unconfirmed update = %v", err)
	}
	if provider, managed, adopted, version, _ := a.state(t); provider != legacyPackage+".fleet" || !managed || adopted || version != "1.0.0" {
		t.Fatalf("an unconfirmed update changed %s %v %v %s", provider, managed, adopted, version)
	}

	if err := a.update(t, next, true); err != nil {
		t.Fatal(err)
	}
	provider, managed, adopted, version, widget := a.state(t)
	if provider != legacyPackage+".screens" || managed || !adopted || version != "2.0.0" {
		t.Fatalf("after adoption: %s managed=%v adopted=%v %s", provider, managed, adopted, version)
	}
	// The legacy Widget binds the same Data Source, now the feed's dataset.
	if !strings.Contains(widget, a.legacy.dataSource.String()) {
		t.Fatalf("legacy Widget configuration = %s", widget)
	}
	d, ok := a.dataset(t, legacyPackage, "screens")
	if !ok || d.ID != a.legacy.dataSource || d.Revision != 1 || d.Records != 2 || !strings.Contains(d.Payload, "Lobby") || !strings.Contains(d.Payload, `"expiresAt"`) {
		t.Fatalf("adopted dataset = %+v, %v", d, ok)
	}
	// The legacy Widget and Playlist stay protected.
	var widgetManaged, playlistManaged bool
	if err := a.pool.QueryRow(context.Background(), `SELECT (SELECT system_managed FROM assets WHERE id=$1),(SELECT system_managed FROM playlists WHERE id=$2)`,
		a.legacy.widget, a.legacy.playlist).Scan(&widgetManaged, &playlistManaged); err != nil || !widgetManaged || !playlistManaged {
		t.Fatalf("legacy protection = %v %v, %v", widgetManaged, playlistManaged, err)
	}

	// The new version publishes on top of the adopted revision.
	g := a.guest(t, legacyPackage)
	_, code := a.call(g, "feeds.publish@1/publish", map[string]any{"feed": "screens", "replaces": 1, "validUntil": validFor(3600e9),
		"records": []map[string]any{{"id": "lobby", "values": map[string]any{"name": "Lobby", "plays": 13}}}})
	if code != "" {
		t.Fatalf("publication after adoption = %s", code)
	}
	if plan, err := a.service.PreviewAdoption(context.Background(), next.Manifest); err != nil || plan != nil {
		t.Fatalf("a second review describes %+v, %v", plan, err)
	}
}

func TestAnAdoptedPresentationCannotGoBackToTheLegacyService(t *testing.T) {
	a := newAdoptionFixture(t, nil, `[{"name":"Lobby","plays":1}]`)
	if err := a.update(t, feedVersion(t, "2.0.0", screenName+","+screenPlays, adoptScreens), true); err != nil {
		t.Fatal(err)
	}
	if _, err := a.service.Rollback(context.Background(), legacyPackage, a.userID); !errors.Is(err, ErrLegacyAfterAdoption) {
		t.Fatalf("rollback = %v", err)
	}
	if err := a.update(t, legacyActivation(t, "2.1.0"), false); !errors.Is(err, ErrLegacyAfterAdoption) {
		t.Fatalf("update to a legacy artifact = %v", err)
	}
	if _, _, adopted, version, _ := a.state(t); !adopted || version != "2.0.0" {
		t.Fatalf("after refusals: adopted=%v version=%s", adopted, version)
	}

	// A guest that still runs the legacy service, as a stale activation
	// would, writes nothing.
	legacyGuest := a.guest(t, legacyPackage)
	legacyGuest.grants = []packagemanifest.ServiceGrant{{ID: "managed-presentations.manage", Version: 1}}
	_, code := a.call(legacyGuest, "managed-presentations.manage@1/update-data", map[string]any{"configuration": `{"records":[]}`, "cachedPayload": `{}`})
	if code != services.ErrCodeConflict {
		t.Fatalf("legacy write after adoption = %q", code)
	}
}

func TestAdoptionRefusalsKeepTheLegacyVersion(t *testing.T) {
	for _, tc := range []struct {
		name, records, fields, migrations string
		blocked                           blockedScreens
		reason                            string
	}{
		{"a record that does not normalize", `[{"name":"` + strings.Repeat("x", 41) + `","plays":1}]`, screenName + "," + screenPlays, adoptScreens, nil, "does not fit"},
		{"a field of another type", `[{"name":"Lobby","plays":1}]`, screenName + `,{"key":"plays","label":"Plays","control":"text","maxLength":10}`, adoptScreens, nil, "is integer in the legacy data"},
		{"a field the feed lacks", `[{"name":"Lobby","plays":1}]`, screenName, adoptScreens, nil, `no field "plays"`},
		{"a Player that cannot expire data", `[{"name":"Lobby","plays":1}]`, screenName + "," + screenPlays, adoptScreens, blockedScreens{"Lobby TV"}, "“Lobby TV” cannot remove"},
		{"an installed version outside the range", `[{"name":"Lobby","plays":1}]`, screenName + "," + screenPlays,
			`{"managedPresentation":{"dataSource":"acme.fleet-monitor.fleet","feed":"screens","fromVersions":">=1.5.0"}}`, nil, "cannot take over"},
		{"another legacy provider", `[{"name":"Lobby","plays":1}]`, screenName + "," + screenPlays,
			`{"managedPresentation":{"dataSource":"acme.fleet-monitor.table","feed":"screens"}}`, nil, "not the declared"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := newAdoptionFixture(t, tc.blocked, tc.records)
			err := a.update(t, feedVersion(t, "2.0.0", tc.fields, tc.migrations), true)
			var refused *AdoptionError
			if !errors.As(err, &refused) || !strings.Contains(refused.Reason, tc.reason) {
				t.Fatalf("update = %v, want a refusal containing %q", err, tc.reason)
			}
			if provider, managed, adopted, version, _ := a.state(t); provider != legacyPackage+".fleet" || !managed || adopted || version != "1.0.0" {
				t.Fatalf("a refused adoption changed %s %v %v %s", provider, managed, adopted, version)
			}
			if _, ok := a.dataset(t, legacyPackage, "screens"); ok {
				t.Fatal("a refused adoption left a feed dataset")
			}
		})
	}
}

func TestRemovalAfterAdoptionFollowsTheLegacyRules(t *testing.T) {
	a := newAdoptionFixture(t, nil, `[{"name":"Lobby","plays":1}]`)
	if err := a.update(t, feedVersion(t, "2.0.0", screenName+","+screenPlays, adoptScreens), true); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	screen := uuid.New()
	if _, err := a.pool.Exec(ctx, `INSERT INTO screens(id,organization_id,player_installation_id,name,platform,device_manufacturer,device_model,android_version,player_version,screen_width,screen_height,density,locale,timezone)
		SELECT $1,id,$2,'Lobby TV','linux','Test','TV','none','1.0',1920,1080,1,'en-US','UTC' FROM organization_settings`, screen, uuid.NewString()); err != nil {
		t.Fatal(err)
	}
	if _, err := a.pool.Exec(ctx, `INSERT INTO screen_playlist_assignments(id,screen_id,playlist_id) VALUES($3,$1,$2)`, screen, a.legacy.playlist, uuid.New()); err != nil {
		t.Fatal(err)
	}
	var inUse *InUseError
	if err := a.service.Remove(ctx, legacyPackage, a.userID); !errors.As(err, &inUse) {
		t.Fatalf("removal while the legacy Playlist is assigned = %v", err)
	}
	if _, err := a.pool.Exec(ctx, `DELETE FROM screen_playlist_assignments WHERE screen_id=$1`, screen); err != nil {
		t.Fatal(err)
	}
	// A Quick Present of the legacy Widget is a use too.
	override := uuid.New()
	if _, err := a.pool.Exec(ctx, `INSERT INTO presentation_overrides(id,organization_id,target_type,target_id,content_type,content_id,duration_seconds)
		SELECT $1,id,'screen',$2,'asset',$3,0 FROM organization_settings`, override, screen, a.legacy.widget); err != nil {
		t.Fatal(err)
	}
	if err := a.service.Remove(ctx, legacyPackage, a.userID); !errors.As(err, &inUse) {
		t.Fatalf("removal while the legacy Widget is presented = %v", err)
	}
	if _, err := a.pool.Exec(ctx, `UPDATE presentation_overrides SET stopped_at=now() WHERE id=$1`, override); err != nil {
		t.Fatal(err)
	}
	// A session left open on a screen archived before archiving stopped
	// sessions plays nowhere and cannot be stopped, so it is not a use.
	stranded := uuid.New()
	if _, err := a.pool.Exec(ctx, `INSERT INTO presentation_overrides(id,organization_id,target_type,target_id,content_type,content_id,duration_seconds)
		SELECT $1,id,'screen',$2,'asset',$3,0 FROM organization_settings`, stranded, screen, a.legacy.widget); err != nil {
		t.Fatal(err)
	}
	if err := a.service.Remove(ctx, legacyPackage, a.userID); !errors.As(err, &inUse) {
		t.Fatalf("removal while the legacy Widget is presented on a live screen = %v", err)
	}
	if _, err := a.pool.Exec(ctx, `UPDATE screens SET archived_at=now() WHERE id=$1`, screen); err != nil {
		t.Fatal(err)
	}
	if err := a.service.Remove(ctx, legacyPackage, a.userID); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := a.pool.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM data_sources WHERE id=$1 AND deleted_at IS NULL)+
		(SELECT count(*) FROM assets WHERE id=$2 AND deleted_at IS NULL)+
		(SELECT count(*) FROM playlists WHERE id=$3 AND deleted_at IS NULL)+
		(SELECT count(*) FROM external_package_managed_presentations WHERE package_id=$4)`,
		a.legacy.dataSource, a.legacy.widget, a.legacy.playlist, legacyPackage).Scan(&left); err != nil || left != 0 {
		t.Fatalf("after removal %d legacy rows remain, %v", left, err)
	}
}

// A feed with the ID of the legacy Data Source contribution has the same
// provider name. The adopted Data Source is the feed's dataset then, not
// content of the dropped contribution, and removal still deletes it.
func TestAFeedNamedLikeTheLegacyDataSourceAdoptsIt(t *testing.T) {
	a := newAdoptionFixture(t, nil, `[{"name":"Lobby","plays":12}]`)
	next := packageActivation(t, "2.0.0", 6, `"services": [{"id": "feeds.publish", "version": 1}]`,
		fmt.Sprintf(`"feeds": [{"id":"fleet","version":1,"title":"Fleet status","expectedRefreshSeconds":300,"fields":[%s]}],`, screenName+","+screenPlays),
		`{"managedPresentation":{"dataSource":"acme.fleet-monitor.fleet","feed":"fleet"}}`)
	if err := a.update(t, next, true); err != nil {
		t.Fatal(err)
	}
	provider, managed, adopted, version, _ := a.state(t)
	if provider != legacyPackage+".fleet" || managed || !adopted || version != "2.0.0" {
		t.Fatalf("after adoption: %s managed=%v adopted=%v %s", provider, managed, adopted, version)
	}
	if d, ok := a.dataset(t, legacyPackage, "fleet"); !ok || d.ID != a.legacy.dataSource || d.Records != 1 {
		t.Fatalf("adopted dataset = %+v, %v", d, ok)
	}
	ctx := context.Background()
	if err := a.service.Remove(ctx, legacyPackage, a.userID); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := a.pool.QueryRow(ctx, `SELECT count(*) FROM data_sources WHERE id=$1 AND deleted_at IS NULL`, a.legacy.dataSource).Scan(&left); err != nil || left != 0 {
		t.Fatalf("after removal the adopted Data Source remains: %d, %v", left, err)
	}
}

// A legacy Data Source that holds one object, not records, is refused: a feed
// would replace its values with an empty dataset.
func TestAdoptionRefusesLegacyObjectData(t *testing.T) {
	a := newAdoptionFixture(t, nil, `[]`)
	ctx := context.Background()
	object := `{"datasets":[{"id":"object","kind":"object","fields":[{"key":"name","label":"Screen","type":"text"}],"values":{"name":"Office closed"}}]}`
	if _, err := a.pool.Exec(ctx, `UPDATE data_sources SET configuration='{"name":"Office closed"}'::jsonb WHERE id=$1`, a.legacy.dataSource); err != nil {
		t.Fatal(err)
	}
	if _, err := a.pool.Exec(ctx, `UPDATE data_source_refresh_states SET cached_payload=$2::jsonb WHERE data_source_id=$1`, a.legacy.dataSource, object); err != nil {
		t.Fatal(err)
	}
	err := a.update(t, feedVersion(t, "2.0.0", screenName+","+screenPlays, adoptScreens), true)
	var refused *AdoptionError
	if !errors.As(err, &refused) || !strings.Contains(refused.Reason, "records only") {
		t.Fatalf("update = %v, want a refusal of object data", err)
	}
	if provider, managed, adopted, version, _ := a.state(t); provider != legacyPackage+".fleet" || !managed || adopted || version != "1.0.0" {
		t.Fatalf("a refused adoption changed %s %v %v %s", provider, managed, adopted, version)
	}
	var configuration, payload string
	if err := a.pool.QueryRow(ctx, `SELECT d.configuration::text,r.cached_payload::text FROM data_sources d
		JOIN data_source_refresh_states r ON r.data_source_id=d.id WHERE d.id=$1`, a.legacy.dataSource).Scan(&configuration, &payload); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(configuration, "Office closed") || !strings.Contains(payload, "Office closed") {
		t.Fatalf("the legacy object changed: %s %s", configuration, payload)
	}
}
