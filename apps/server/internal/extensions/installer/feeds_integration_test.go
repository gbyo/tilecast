package installer

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/services"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

// Feeds of installed packages (docs/packages.md#feeds): the grant, the owner,
// and the activation of a guest decide what it may publish, and the records
// follow the package through an update, a rollback, and a removal.

type feedFixture struct {
	*installerFixture
	dispatcher *services.Dispatcher
}

func newFeedFixture(t *testing.T) *feedFixture {
	t.Helper()
	f := newInstallerFixture(t)
	host := plugins.NewService(f.pool, nil)
	f.service = NewService(f.pool, "1.7.0", WithFeeds(host), WithReserved(func(_, id string) (string, bool) {
		return plugins.BundledFeedOwner(id)
	}))
	for _, table := range []string{"plugin_feed_datasets", "installed_packages", "data_sources"} {
		if _, err := f.pool.Exec(context.Background(), `TRUNCATE `+table+` CASCADE`); err != nil {
			t.Fatal(err)
		}
	}
	return &feedFixture{installerFixture: f, dispatcher: services.NewDispatcher(services.Dependencies{Plugins: host, DB: f.pool})}
}

const statusField = `{"key":"name","label":"Name","control":"text","required":true,"maxLength":40}`

// feedActivation is a package with a status feed of the given fields.
func feedActivation(t *testing.T, packageID, version string, feeds ...string) Activation {
	t.Helper()
	owner, name, _ := strings.Cut(packageID, ".")
	manifest, err := packagemanifest.Parse([]byte(fmt.Sprintf(`{
  "apiVersion": 6, "packageId": %q, "packageVersion": %q, "name": "Fleet view", "description": "Screen status.",
  "publisher": {"id": %q, "name": "Publisher"}, "repository": "https://github.com/acme/%s", "license": "MIT",
  "tilecast": {"version": ">=1.6.0 <2.0.0"}, "distribution": {"oci": "ghcr.io/acme/%s"},
  "contributions": [{"type": "plugin", "path": "./plugin"}], "runtime": {"module": "./runtime/server.wasm"},
  "feeds": [%s],
  "capabilities": {"background": {"jobs": [{"id": "refresh", "intervalMinutes": 5}]}, "services": [{"id": "feeds.publish", "version": 1}]}
}`, packageID, version, owner, name, name, strings.Join(feeds, ","))))
	if err != nil {
		t.Fatal(err)
	}
	digest := "sha256:" + strings.Repeat(strings.ReplaceAll(version, ".", "a"), 64)[:64]
	return Activation{Manifest: manifest, Digest: digest, SourceKind: SourceCustom, SourceReference: "https://github.com/acme/" + name,
		RegistryReference: "ghcr.io/acme/" + name, SignerIdentity: "https://github.com/acme/" + name + "/.github/workflows/release.yml",
		Trust: TrustVerified, Contributions: []Contribution{{Kind: "plugin", ID: packageID, Path: "./plugin"}}}
}

func feed(id string, fields ...string) string {
	return fmt.Sprintf(`{"id":%q,"version":1,"title":"Status","expectedRefreshSeconds":300,"fields":[%s]}`, id, strings.Join(fields, ","))
}

// guest is an invocation of a package activation, as the Wasm host binds it.
type guest struct {
	packageID, digest string
	epoch             uuid.UUID
	grants            []packagemanifest.ServiceGrant
}

func (f *feedFixture) activate(t *testing.T, activation Activation) guest {
	t.Helper()
	if _, err := f.service.Activate(context.Background(), activation); err != nil {
		t.Fatal(err)
	}
	return f.guest(t, activation.Manifest.PackageID)
}

func (f *feedFixture) guest(t *testing.T, packageID string) guest {
	t.Helper()
	g := guest{packageID: packageID, grants: []packagemanifest.ServiceGrant{{ID: "feeds.publish", Version: 1}}}
	if err := f.pool.QueryRow(context.Background(), `SELECT digest,execution_epoch FROM installed_packages WHERE package_id=$1`, packageID).
		Scan(&g.digest, &g.epoch); err != nil {
		t.Fatal(err)
	}
	return g
}

func validFor(d time.Duration) string { return time.Now().Add(d).UTC().Format(time.RFC3339) }

func publication(replaces int64, names ...string) map[string]any {
	records := []map[string]any{}
	for index, name := range names {
		records = append(records, map[string]any{"id": fmt.Sprintf("r%d", index), "values": map[string]any{"name": name}})
	}
	return map[string]any{"feed": "status", "replaces": replaces, "records": records, "validUntil": validFor(time.Hour)}
}

func (f *feedFixture) call(g guest, operation string, input any) (map[string]any, string) {
	raw, _ := json.Marshal(input)
	data, denial, failure := f.dispatcher.Call(context.Background(), services.Call{PackageID: g.packageID, PackageDigest: g.digest,
		ExecutionEpoch: g.epoch, Context: services.ContextBackground, Grants: g.grants, Operation: operation, Input: raw})
	switch {
	case denial != nil:
		return nil, "denied:" + string(denial.Kind)
	case failure != nil:
		return nil, failure.Code
	}
	encoded, _ := json.Marshal(data)
	out := map[string]any{}
	_ = json.Unmarshal(encoded, &out)
	return out, ""
}

func (f *feedFixture) publish(g guest, replaces int64, names ...string) string {
	_, code := f.call(g, "feeds.publish@1/publish", publication(replaces, names...))
	return code
}

type dataset struct {
	ID       uuid.UUID
	Provider string
	Revision int64
	Records  int
	Payload  string
	Failure  *string
}

func (f *feedFixture) dataset(t *testing.T, owner, feedID string) (dataset, bool) {
	t.Helper()
	var d dataset
	err := f.pool.QueryRow(context.Background(), `SELECT f.id,d.provider,f.revision,
		(SELECT count(*) FROM plugin_feed_records r WHERE r.dataset_id=f.id),COALESCE(s.cached_payload::text,''),f.failure_code
		FROM plugin_feed_datasets f JOIN data_sources d ON d.id=f.id AND d.deleted_at IS NULL
		JOIN data_source_refresh_states s ON s.data_source_id=f.id WHERE f.plugin_id=$1 AND f.feed_id=$2`, owner, feedID).
		Scan(&d.ID, &d.Provider, &d.Revision, &d.Records, &d.Payload, &d.Failure)
	if errors.Is(err, pgx.ErrNoRows) {
		return d, false
	}
	if err != nil {
		t.Fatal(err)
	}
	return d, true
}

// widgetOn is an operator's Widget that shows the dataset.
func (f *feedFixture) widgetOn(t *testing.T, source uuid.UUID, configuration string) uuid.UUID {
	t.Helper()
	ctx := context.Background()
	id := uuid.New()
	if _, err := f.pool.Exec(ctx, `INSERT INTO assets(id,organization_id,name,type,original_filename,detected_mime_type,sha256,original_size,processing_status,created_by)
		SELECT $1,id,'Board','widget','widget.json','application/json',$2,10,'ready',$3 FROM organization_settings`, id, make([]byte, 32), f.userID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.pool.Exec(ctx, `INSERT INTO widgets(asset_id,provider,configuration) VALUES($1,'table',$2::jsonb)`, id,
		strings.ReplaceAll(configuration, "SOURCE", source.String())); err != nil {
		t.Fatal(err)
	}
	return id
}

func (f *feedFixture) deleteWidget(t *testing.T, id uuid.UUID) {
	t.Helper()
	if _, err := f.pool.Exec(context.Background(), `UPDATE assets SET deleted_at=now() WHERE id=$1`, id); err != nil {
		t.Fatal(err)
	}
}

const fleet = "acme.fleet-monitor"

func TestActivationCreatesAPendingDataSourceAndNoContent(t *testing.T) {
	f := newFeedFixture(t)
	f.activate(t, feedActivation(t, fleet, "1.0.0", feed("status", statusField)))
	d, ok := f.dataset(t, fleet, "status")
	if !ok || d.Revision != 0 || d.Records != 0 {
		t.Fatalf("dataset = %+v, %v", d, ok)
	}
	var payload struct {
		Datasets []struct {
			Fields  []struct{ Key string }
			Records []json.RawMessage
		}
	}
	if err := json.Unmarshal([]byte(d.Payload), &payload); err != nil || len(payload.Datasets) != 1 ||
		len(payload.Datasets[0].Fields) != 1 || payload.Datasets[0].Fields[0].Key != "name" || len(payload.Datasets[0].Records) != 0 {
		t.Fatalf("payload = %s (%v)", d.Payload, err)
	}
	var content int
	if err := f.pool.QueryRow(context.Background(), `SELECT (SELECT count(*) FROM widgets)+(SELECT count(*) FROM playlists)`).Scan(&content); err != nil || content != 0 {
		t.Fatalf("activation created %d Widgets and Playlists (%v)", content, err)
	}
}

func TestPublicationNeedsTheGrantAndAnExpiry(t *testing.T) {
	f := newFeedFixture(t)
	g := f.activate(t, feedActivation(t, fleet, "1.0.0", feed("status", statusField)))

	bare := g
	bare.grants = []packagemanifest.ServiceGrant{{ID: "screens.read", Version: 1}}
	if code := f.publish(bare, 0, "Lobby"); !strings.HasPrefix(code, "denied:") {
		t.Fatalf("no grant = %q", code)
	}
	for name, change := range map[string]func(map[string]any){
		"no expiry":         func(p map[string]any) { delete(p, "validUntil") },
		"an expired expiry": func(p map[string]any) { p["validUntil"] = validFor(-time.Minute) },
		"73 hours":          func(p map[string]any) { p["validUntil"] = validFor(73 * time.Hour) },
		"an unknown field": func(p map[string]any) {
			p["records"] = []any{map[string]any{"id": "a", "values": map[string]any{"name": "x", "secret": "y"}}}
		},
		"a missing field": func(p map[string]any) { p["records"] = []any{map[string]any{"id": "a", "values": map[string]any{}}} },
		"an object": func(p map[string]any) {
			p["records"] = []any{map[string]any{"id": "a", "values": map[string]any{"name": map[string]any{}}}}
		},
		"a long value": func(p map[string]any) {
			p["records"] = []any{map[string]any{"id": "a", "values": map[string]any{"name": strings.Repeat("x", 41)}}}
		},
		"duplicate IDs": func(p map[string]any) {
			p["records"] = []any{map[string]any{"id": "a", "values": map[string]any{"name": "x"}}, map[string]any{"id": "a", "values": map[string]any{"name": "y"}}}
		},
		"an instance":      func(p map[string]any) { p["instance"] = uuid.NewString() },
		"a connection":     func(p map[string]any) { p["connections"] = map[string]any{"images": uuid.NewString()} },
		"another owner":    func(p map[string]any) { p["packageId"] = "acme.other" },
		"an owner epoch":   func(p map[string]any) { p["epoch"] = uuid.NewString() },
		"a dataset ID":     func(p map[string]any) { p["dataset"] = uuid.NewString() },
		"an unknown feed":  func(p map[string]any) { p["feed"] = "other" },
		"no record set":    func(p map[string]any) { delete(p, "records") },
		"a negative base":  func(p map[string]any) { p["replaces"] = -1 },
		"a wrong revision": func(p map[string]any) { p["replaces"] = 7 },
	} {
		input := publication(0, "Lobby")
		change(input)
		if _, code := f.call(g, "feeds.publish@1/publish", input); code == "" {
			t.Errorf("a publication with %s was accepted", name)
		}
	}
	d, _ := f.dataset(t, fleet, "status")
	if d.Revision != 0 || d.Records != 0 {
		t.Fatalf("a refused publication changed the dataset: %+v", d)
	}
	if d.Failure == nil {
		t.Error("a refused publication is not recorded as a failure")
	}
	if code := f.publish(g, 0, "Lobby"); code != "" {
		t.Fatalf("publish = %q", code)
	}
	if d, _ := f.dataset(t, fleet, "status"); d.Revision != 1 || d.Records != 1 || d.Failure != nil || !strings.Contains(d.Payload, `"expiresAt"`) {
		t.Fatalf("published dataset = %+v", d)
	}
	// An empty publication is a valid state of its own.
	if code := f.publish(g, 1); code != "" {
		t.Fatalf("empty publish = %q", code)
	}
}

func TestPackagesCannotReachEachOthersFeeds(t *testing.T) {
	f := newFeedFixture(t)
	first := f.activate(t, feedActivation(t, fleet, "1.0.0", feed("status", statusField)))
	// A package ID that is a prefix of another provider ID, with a hyphen.
	second := f.activate(t, feedActivation(t, "acme.fleet", "1.0.0", feed("status", statusField)))
	if code := f.publish(first, 0, "First"); code != "" {
		t.Fatal(code)
	}
	if code := f.publish(second, 0, "Second"); code != "" {
		t.Fatal(code)
	}
	a, _ := f.dataset(t, fleet, "status")
	b, _ := f.dataset(t, "acme.fleet", "status")
	if a.ID == b.ID || a.Provider == b.Provider || !strings.Contains(a.Payload, "First") || strings.Contains(a.Payload, "Second") {
		t.Fatalf("datasets are shared: %+v %+v", a, b)
	}
	// A guest cannot run under another package's activation.
	forged := first
	forged.packageID = "acme.fleet"
	if code := f.publish(forged, 1, "Forged"); code == "" {
		t.Fatal("a forged owner published")
	}
	if b, _ := f.dataset(t, "acme.fleet", "status"); b.Revision != 1 {
		t.Fatalf("the forged publication changed the dataset: %+v", b)
	}
}

func TestFeedProviderCollisionsAreRefused(t *testing.T) {
	f := newFeedFixture(t)
	f.service.reserved = func(_, id string) (string, bool) {
		if id == "acme.fleet-monitor.status" {
			return "release feed", true
		}
		return "", false
	}
	_, err := f.service.Activate(context.Background(), feedActivation(t, fleet, "1.0.0", feed("status", statusField)))
	var collision *CollisionError
	if !errors.As(err, &collision) {
		t.Fatalf("a reserved provider = %v", err)
	}
	if _, ok := f.dataset(t, fleet, "status"); ok {
		t.Fatal("a refused activation left a dataset")
	}
	// Two packages cannot claim one provider.
	f.service.reserved = nil
	f.activate(t, feedActivation(t, fleet, "1.0.0", feed("status", statusField)))
	other := feedActivation(t, "acme.other", "1.0.0", feed("status", statusField))
	if _, err := f.pool.Exec(context.Background(), `UPDATE installed_package_contributions SET contribution_id='acme.other.status' WHERE contribution_id='acme.fleet-monitor.status'`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.Activate(context.Background(), other); !errors.As(err, &collision) {
		t.Fatalf("a provider of another package = %v", err)
	}
}

func TestAStaleGuestPublishesNothing(t *testing.T) {
	f := newFeedFixture(t)
	ctx := context.Background()
	first := f.activate(t, feedActivation(t, fleet, "1.0.0", feed("status", statusField)))
	if code := f.publish(first, 0, "v1"); code != "" {
		t.Fatal(code)
	}
	original, _ := f.dataset(t, fleet, "status")

	second := f.activate(t, feedActivation(t, fleet, "1.1.0", feed("status", statusField)))
	if code := f.publish(first, 1, "stale after update"); code == "" {
		t.Fatal("a replaced guest published after the update")
	}
	if code := f.publish(second, 1, "v2"); code != "" {
		t.Fatalf("the new guest = %q", code)
	}

	if _, err := f.service.Rollback(ctx, fleet, f.userID); err != nil {
		t.Fatal(err)
	}
	if code := f.publish(second, 2, "stale after rollback"); code == "" {
		t.Fatal("a replaced guest published after the rollback")
	}
	// The rollback has the digest of the first activation and a new epoch.
	if code := f.publish(first, 2, "old epoch"); code == "" {
		t.Fatal("a guest of an earlier activation of the same digest published")
	}
	restored := f.guest(t, fleet)
	if code := f.publish(restored, 2, "v1 again"); code != "" {
		t.Fatalf("the restored guest = %q", code)
	}
	if d, _ := f.dataset(t, fleet, "status"); d.ID != original.ID || d.Revision != 3 {
		t.Fatalf("dataset = %+v, want ID %s at revision 3", d, original.ID)
	}

	if err := f.service.Remove(ctx, fleet, f.userID); err != nil {
		t.Fatal(err)
	}
	if code := f.publish(restored, 3, "removed"); code == "" {
		t.Fatal("a guest of a removed package published")
	}
	reinstalled := f.activate(t, feedActivation(t, fleet, "1.0.0", feed("status", statusField)))
	if code := f.publish(restored, 0, "before reinstall"); code == "" {
		t.Fatal("a guest from before the reinstall published")
	}
	if d, _ := f.dataset(t, fleet, "status"); d.ID == original.ID || d.Records != 0 {
		t.Fatalf("a reinstall resumed the removed dataset: %+v", d)
	}
	if code := f.publish(reinstalled, 0, "fresh"); code != "" {
		t.Fatalf("the reinstalled guest = %q", code)
	}
}

func TestConcurrentPublicationsKeepOneWinner(t *testing.T) {
	f := newFeedFixture(t)
	g := f.activate(t, feedActivation(t, fleet, "1.0.0", feed("status", statusField)))
	codes := make([]string, 8)
	var wait sync.WaitGroup
	for index := range codes {
		wait.Add(1)
		go func() {
			defer wait.Done()
			codes[index] = f.publish(g, 0, fmt.Sprintf("writer %d", index))
		}()
	}
	wait.Wait()
	won := 0
	for _, code := range codes {
		switch code {
		case "":
			won++
		case services.ErrCodeFeedConflict:
		default:
			t.Errorf("a losing publication answered %q", code)
		}
	}
	if d, _ := f.dataset(t, fleet, "status"); won != 1 || d.Revision != 1 {
		t.Fatalf("%d publications won, revision %d", won, d.Revision)
	}
}

// Publications race an update. Whatever commits, the dataset ends with the
// records of one activation and no publication of the old one lands after
// the update.
func TestPublicationsRaceAnUpdate(t *testing.T) {
	f := newFeedFixture(t)
	old := f.activate(t, feedActivation(t, fleet, "1.0.0", feed("status", statusField)))
	updated := make(chan struct{})
	var wait sync.WaitGroup
	late := make([]bool, 4)
	for index := range late {
		wait.Add(1)
		go func() {
			defer wait.Done()
			for revision := int64(0); ; {
				var after bool
				select {
				case <-updated:
					after = true
				default:
				}
				out, code := f.call(old, "feeds.publish@1/publish", publication(revision, "old"))
				if after {
					late[index] = code == ""
					return
				}
				if code == "" {
					revision = int64(out["revision"].(float64))
				} else if current, _ := f.call(old, "feeds.publish@1/revision", map[string]any{"feed": "status"}); current != nil {
					revision = int64(current["revision"].(float64))
				}
			}
		}()
	}
	time.Sleep(50 * time.Millisecond)
	f.activate(t, feedActivation(t, fleet, "1.1.0", feed("status", statusField)))
	close(updated)
	wait.Wait()
	for _, landed := range late {
		if landed {
			t.Fatal("a publication of the old activation landed after the update")
		}
	}
}

func TestFeedChangesFollowTheContentThatUsesThem(t *testing.T) {
	second := `{"key":"state","label":"State","control":"text","maxLength":40}`
	number := `{"key":"state","label":"State","control":"number"}`
	ctx := context.Background()

	t.Run("a new field keeps the records", func(t *testing.T) {
		f := newFeedFixture(t)
		g := f.activate(t, feedActivation(t, fleet, "1.0.0", feed("status", statusField)))
		if code := f.publish(g, 0, "Lobby"); code != "" {
			t.Fatal(code)
		}
		before, _ := f.dataset(t, fleet, "status")
		f.widgetOn(t, before.ID, `{"dataSourceId":"SOURCE","fields":["name"]}`)
		f.activate(t, feedActivation(t, fleet, "1.1.0", feed("status", statusField, second)))
		after, _ := f.dataset(t, fleet, "status")
		if after.ID != before.ID || after.Records != 1 || !strings.Contains(after.Payload, `"state"`) {
			t.Fatalf("after = %+v", after)
		}
	})

	t.Run("a retyped field in use refuses the update and the rollback", func(t *testing.T) {
		f := newFeedFixture(t)
		f.activate(t, feedActivation(t, fleet, "1.0.0", feed("status", statusField, second)))
		d, _ := f.dataset(t, fleet, "status")
		widget := f.widgetOn(t, d.ID, `{"dataSourceId":"SOURCE","fields":["state"]}`)
		_, err := f.service.Activate(ctx, feedActivation(t, fleet, "1.1.0", feed("status", statusField, number)))
		var inUse *InUseError
		if !errors.As(err, &inUse) || inUse.Reason == "" || len(inUse.Resources) != 1 || inUse.Resources[0].Kind != "feed_widget" {
			t.Fatalf("update = %v", err)
		}
		if installed, _ := f.service.Get(ctx, fleet); installed.Version != "1.0.0" {
			t.Fatalf("version = %s after a refused update", installed.Version)
		}
		// Without the Widget the update applies and the dataset starts over.
		f.deleteWidget(t, widget)
		g := f.guest(t, fleet)
		if code := f.publish(g, 0, "Lobby"); code != "" {
			t.Fatal(code)
		}
		f.activate(t, feedActivation(t, fleet, "1.1.0", feed("status", statusField, number)))
		if after, _ := f.dataset(t, fleet, "status"); after.ID != d.ID || after.Records != 0 || after.Revision != 2 {
			t.Fatalf("reset dataset = %+v", after)
		}
		f.widgetOn(t, d.ID, `{"dataSourceId":"SOURCE","fields":["state"]}`)
		if _, err := f.service.Rollback(ctx, fleet, f.userID); !errors.As(err, &inUse) || inUse.Action != "rolled back" {
			t.Fatalf("rollback = %v", err)
		}
		if installed, _ := f.service.Get(ctx, fleet); installed.Version != "1.1.0" {
			t.Fatalf("version = %s after a refused rollback", installed.Version)
		}
	})

	t.Run("a removed field matters to content that names it", func(t *testing.T) {
		f := newFeedFixture(t)
		f.activate(t, feedActivation(t, fleet, "1.0.0", feed("status", statusField, second)))
		d, _ := f.dataset(t, fleet, "status")
		widget := f.widgetOn(t, d.ID, `{"binding":{"source":"SOURCE","columns":[{"field":"state"}]}}`)
		next := feedActivation(t, fleet, "1.1.0", feed("status", statusField))
		var inUse *InUseError
		if _, err := f.service.Activate(ctx, next); !errors.As(err, &inUse) {
			t.Fatalf("update = %v", err)
		}
		f.deleteWidget(t, widget)
		f.widgetOn(t, d.ID, `{"dataSourceId":"SOURCE","fields":["name"]}`)
		f.activate(t, next)
	})

	t.Run("a dropped feed goes only when nothing shows it", func(t *testing.T) {
		f := newFeedFixture(t)
		f.activate(t, feedActivation(t, fleet, "1.0.0", feed("status", statusField), feed("extra", statusField)))
		d, _ := f.dataset(t, fleet, "extra")
		widget := f.widgetOn(t, d.ID, `{"dataSourceId":"SOURCE"}`)
		next := feedActivation(t, fleet, "1.1.0", feed("status", statusField))
		var inUse *InUseError
		if _, err := f.service.Activate(ctx, next); !errors.As(err, &inUse) {
			t.Fatalf("update = %v", err)
		}
		f.deleteWidget(t, widget)
		f.activate(t, next)
		if _, ok := f.dataset(t, fleet, "extra"); ok {
			t.Fatal("the dropped feed is still there")
		}
	})
}

func TestRemovalKeepsOperatorContent(t *testing.T) {
	f := newFeedFixture(t)
	ctx := context.Background()
	f.activate(t, feedActivation(t, fleet, "1.0.0", feed("status", statusField)))
	d, _ := f.dataset(t, fleet, "status")
	widget := f.widgetOn(t, d.ID, `{"dataSourceId":"SOURCE"}`)
	var inUse *InUseError
	if err := f.service.Remove(ctx, fleet, f.userID); !errors.As(err, &inUse) || inUse.Resources[0].Kind != "feed_widget" || inUse.Resources[0].Count != 1 {
		t.Fatalf("remove = %v", err)
	}
	if _, ok := f.dataset(t, fleet, "status"); !ok {
		t.Fatal("a refused removal deleted the dataset")
	}
	var deleted *time.Time
	if err := f.pool.QueryRow(ctx, `SELECT deleted_at FROM assets WHERE id=$1`, widget).Scan(&deleted); err != nil || deleted != nil {
		t.Fatalf("the operator's Widget: %v %v", deleted, err)
	}
	f.deleteWidget(t, widget)
	if err := f.service.Remove(ctx, fleet, f.userID); err != nil {
		t.Fatal(err)
	}
	if _, ok := f.dataset(t, fleet, "status"); ok {
		t.Fatal("the dataset survived the removal")
	}
}

// A package without a feed host keeps working, and one with feeds is refused.
func TestFeedsNeedAHost(t *testing.T) {
	f := newFeedFixture(t)
	f.service.feeds = nil
	if _, err := f.service.Activate(context.Background(), feedActivation(t, fleet, "1.0.0", feed("status", statusField))); !errors.Is(err, errNoFeedHost) {
		t.Fatalf("activate = %v", err)
	}
}
