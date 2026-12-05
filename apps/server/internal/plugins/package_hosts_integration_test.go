package plugins

import (
	"errors"
	"io"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/outbound"
	"github.com/tilecast/tilecast/apps/server/internal/outbound/outboundtest"
	"github.com/tilecast/tilecast/apps/server/internal/pluginsecrets"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugin"
)

// Host-owned settings, secrets, and connections of an installed package
// (manifest version 5): the same records as a Plugin Manifest API 3 plugin,
// with package rules on top.

const (
	statusPackageID = "example.repository-status"
	otherPackageID  = "example.other"
)

var githubAddress = netip.MustParseAddr("93.184.216.50")

type packageHostEnvironment struct {
	installationEnvironment
	service *Service
	mu      *sync.Mutex
	seen    *[]*http.Request
}

func (e packageHostEnvironment) requests() []*http.Request {
	e.mu.Lock()
	defer e.mu.Unlock()
	return append([]*http.Request(nil), (*e.seen)...)
}

func withPackageHost(t *testing.T, run func(packageHostEnvironment)) {
	t.Helper()
	manifest, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "packages", "package-sdk", "testdata", "manifests", "valid", "v5-settings-connections.json"))
	if err != nil {
		t.Fatal(err)
	}
	withInstallationDatabase(t, func(env installationEnvironment) {
		if _, err := env.pool.Exec(env.ctx, `TRUNCATE plugin_secret_deks, installed_packages CASCADE`); err != nil {
			t.Fatal(err)
		}
		ring, _, err := pluginsecrets.LoadOrCreate(filepath.Join(t.TempDir(), "kek.json"))
		if err != nil {
			t.Fatal(err)
		}
		mu, seen := &sync.Mutex{}, &[]*http.Request{}
		network := outboundtest.NewNetwork(t, "api.github.com")
		network.Resolver.Answer("api.github.com", githubAddress)
		network.HTTPS(githubAddress, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			mu.Lock()
			*seen = append(*seen, r.Clone(r.Context()))
			mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"full_name":"example/signs","open_issues_count":3}`)
		}))
		engine := outbound.New(outbound.Options{Resolver: network.Resolver, Dialer: network.Dialer, RootCAs: network.Roots})
		service := NewService(env.pool, nil, WithSecrets(pluginsecrets.NewStore(env.pool, ring, nil)), WithOutbound(engine))
		for _, id := range []string{statusPackageID, otherPackageID} {
			document := strings.Replace(string(manifest), statusPackageID, id, 1)
			if _, err := env.pool.Exec(env.ctx, `INSERT INTO installed_packages(organization_id,package_id,package_version,digest,source_kind,
				source_reference,registry_reference,trust_state,manifest,execution_epoch,storage_epoch)
				VALUES($1,$2,'1.0.0','sha256:`+strings.Repeat("c", 64)+`','custom','https://github.com/example/x','ghcr.io/example/x',
				'unsigned_development',$3,gen_random_uuid(),gen_random_uuid())`, env.orgID, id, document); err != nil {
				t.Fatal(err)
			}
		}
		run(packageHostEnvironment{installationEnvironment: env, service: service, mu: mu, seen: seen})
	})
}

func (e packageHostEnvironment) configure(t *testing.T, packageID string) ConnectionDocument {
	t.Helper()
	connection, err := e.service.CreateConnection(e.ctx, packageID, e.userID, ConnectionWrite{Definition: "github", Name: str("GitHub")})
	if err != nil {
		t.Fatalf("create connection: %v", err)
	}
	if _, err := e.service.UpdatePackageSettings(e.ctx, packageID, e.userID, SettingsWrite{
		Values:           map[string]any{"github": connection.ID.String(), "repositories": []any{"example/signs"}},
		Secrets:          map[string]string{"token": "github_pat_example"},
		ExpectedRevision: revisionOf(0),
	}); err != nil {
		t.Fatalf("write settings: %v", err)
	}
	return connection
}

func bearer() ConnectionHeader {
	return ConnectionHeader{Name: "Authorization", Secret: &SecretHeader{Scope: plugin.ScopeOrganization, Key: "token", Prefix: "Bearer "}}
}

func TestPackageSettingsAndConnections(t *testing.T) {
	withPackageHost(t, func(e packageHostEnvironment) {
		initial, err := e.service.GetPackageSettings(e.ctx, statusPackageID)
		if err != nil || initial.Revision != 0 || initial.Secrets["token"] != pluginsecrets.StateNotSet {
			t.Fatalf("initial = %+v %v", initial, err)
		}
		connection := e.configure(t, statusPackageID)
		if connection.Status != ConnectionReady || strings.Join(connection.Origins, ",") != "https://api.github.com" {
			t.Fatalf("connection = %+v", connection)
		}
		document, err := e.service.GetPackageSettings(e.ctx, statusPackageID)
		if err != nil || document.Revision != 1 || document.Secrets["token"] != pluginsecrets.StateSet {
			t.Fatalf("settings = %+v %v", document, err)
		}
		// The secret value never appears in a settings document.
		if _, present := document.Values["token"]; present {
			t.Fatalf("secret in values: %+v", document.Values)
		}
		// A package has organization settings only, and a bundled plugin ID
		// does not reach the package routes.
		if _, err := e.service.GetSettings(e.ctx, statusPackageID, scopeScreen, e.screenID); err == nil {
			t.Fatal("a package answered screen settings")
		}
		if _, err := e.service.GetPackageSettings(e.ctx, "sample_signs"); !errors.Is(err, ErrPluginNotFound) {
			t.Fatalf("bundled ID: %v", err)
		}
		if _, err := e.service.GetPackageSettings(e.ctx, "example.not-installed"); !errors.Is(err, ErrPluginNotFound) {
			t.Fatalf("not installed: %v", err)
		}
		// A connection field names a connection of the same package only.
		other := e.configure(t, otherPackageID)
		if _, err := e.service.UpdatePackageSettings(e.ctx, statusPackageID, e.userID, SettingsWrite{
			Values:           map[string]any{"github": other.ID.String(), "repositories": []any{"example/signs"}},
			ExpectedRevision: revisionOf(1),
		}); !errors.Is(err, plugin.ErrInvalid) {
			t.Fatalf("another package's connection: %v", err)
		}
		if _, err := e.service.GetConnection(e.ctx, statusPackageID, other.ID); apiCode(err) != "plugin_connection_not_found" {
			t.Fatalf("another package's record: %v", err)
		}
	})
}

// An update can retire a field. Its stored value stays for a rollback, but
// no reader sees it, and a save never carries it forward as live input.
func TestPackageSettingsHideAndRetainRetiredFields(t *testing.T) {
	withPackageHost(t, func(e packageHostEnvironment) {
		e.configure(t, statusPackageID)
		setManifest := func(from, to string) {
			t.Helper()
			if _, err := e.pool.Exec(e.ctx, `UPDATE installed_packages SET manifest=replace(manifest::text,$2,$3)::jsonb WHERE package_id=$1`,
				statusPackageID, from, to); err != nil {
				t.Fatal(err)
			}
		}
		// The next version renames the field.
		setManifest(`"key": "repositories"`, `"key": "targets"`)
		setManifest(`"key":"repositories"`, `"key":"targets"`)
		document, err := e.service.GetPackageSettings(e.ctx, statusPackageID)
		if err != nil {
			t.Fatal(err)
		}
		if _, present := document.Values["repositories"]; present {
			t.Fatalf("a retired field reached the reader: %+v", document.Values)
		}
		if _, err := e.service.UpdatePackageSettings(e.ctx, statusPackageID, e.userID, SettingsWrite{
			Values:           map[string]any{"github": document.Values["github"], "targets": []any{"example/signs"}},
			ExpectedRevision: &document.Revision,
		}); err != nil {
			t.Fatalf("save after the field was renamed: %v", err)
		}
		// A rollback finds the earlier value again.
		setManifest(`"key": "targets"`, `"key": "repositories"`)
		setManifest(`"key":"targets"`, `"key":"repositories"`)
		rolledBack, err := e.service.GetPackageSettings(e.ctx, statusPackageID)
		if err != nil {
			t.Fatal(err)
		}
		if list, _ := rolledBack.Values["repositories"].([]any); len(list) != 1 {
			t.Fatalf("the retired value was not kept: %+v", rolledBack.Values)
		}
	})
}

// A guest that an update retired never prepares a request with the
// declarations of its replacement.
func TestPackageFetchIsBoundToItsActivation(t *testing.T) {
	withPackageHost(t, func(e packageHostEnvironment) {
		connection := e.configure(t, statusPackageID)
		var digest string
		var epoch uuid.UUID
		if err := e.pool.QueryRow(e.ctx, `SELECT digest,execution_epoch FROM installed_packages WHERE package_id=$1`, statusPackageID).Scan(&digest, &epoch); err != nil {
			t.Fatal(err)
		}
		fetch := func(binding *ActivationBinding) error {
			_, err := e.service.FetchThroughConnection(e.ctx, statusPackageID, ConnectionRequest{
				Connection: connection.ID, Method: http.MethodGet, URL: "/repos/example/signs", Headers: []ConnectionHeader{bearer()}, Activation: binding,
			})
			return err
		}
		if err := fetch(&ActivationBinding{Digest: digest, Epoch: epoch}); err != nil {
			t.Fatalf("the current activation: %v", err)
		}
		for name, binding := range map[string]*ActivationBinding{
			"another digest": {Digest: "sha256:" + strings.Repeat("d", 64), Epoch: epoch},
			"another epoch":  {Digest: digest, Epoch: uuid.New()},
		} {
			var failure *FetchFailure
			if err := fetch(binding); !errors.As(err, &failure) || failure.Code != outbound.CodeConnectionUnavailable {
				t.Fatalf("%s: %v", name, err)
			}
		}
	})
}

func TestPackageFetchInjectsTheSecretAndKeepsPackageRules(t *testing.T) {
	withPackageHost(t, func(e packageHostEnvironment) {
		connection := e.configure(t, statusPackageID)
		response, err := e.service.FetchThroughConnection(e.ctx, statusPackageID, ConnectionRequest{
			Connection: connection.ID, Method: http.MethodGet, URL: "/repos/example/signs", Headers: []ConnectionHeader{bearer()},
		})
		if err != nil || response.Status != http.StatusOK || !strings.Contains(string(response.Body), "open_issues_count") {
			t.Fatalf("fetch = %+v %v", response, err)
		}
		seen := e.requests()
		if len(seen) != 1 || seen[0].Header.Get("Authorization") != "Bearer github_pat_example" || seen[0].URL.Path != "/repos/example/signs" {
			t.Fatalf("provider saw %+v", seen)
		}
		refused := func(request ConnectionRequest, code string) {
			t.Helper()
			request.Connection = connection.ID
			_, err := e.service.FetchThroughConnection(e.ctx, statusPackageID, request)
			var failure *FetchFailure
			if !errors.As(err, &failure) || failure.Code != code {
				t.Fatalf("%s %s: %v, want %s", request.Method, request.URL, err, code)
			}
		}
		// A method the connection does not declare, or a body, is refused
		// before the request leaves the Server.
		refused(ConnectionRequest{Method: http.MethodPost, URL: "/repos/example/signs/issues"}, CodeMethodNotDeclared)
		refused(ConnectionRequest{Method: http.MethodGet, URL: "/repos/example/signs", Body: []byte("x")}, CodeMethodNotDeclared)
		// The declared host is the only destination.
		refused(ConnectionRequest{Method: http.MethodGet, URL: "https://evil.example/steal", Headers: []ConnectionHeader{bearer()}}, outbound.CodeOriginNotAllowed)
		if len(e.requests()) != 1 {
			t.Fatalf("a refused request reached the provider: %d", len(e.requests()))
		}
		// Another package cannot send through this connection or read this
		// package's secret into its own.
		if _, err := e.service.FetchThroughConnection(e.ctx, otherPackageID, ConnectionRequest{
			Connection: connection.ID, Method: http.MethodGet, URL: "/repos/example/signs", Headers: []ConnectionHeader{bearer()},
		}); err == nil {
			t.Fatal("another package used the connection")
		}
		if _, err := e.service.ReadPluginSecret(e.ctx, otherPackageID, plugin.ScopeOrganization, uuid.Nil, "token"); err == nil {
			t.Fatal("another package read the secret")
		}
	})
}

func TestPackageRemovalDeletesHostOwnedRecords(t *testing.T) {
	withPackageHost(t, func(e packageHostEnvironment) {
		e.configure(t, statusPackageID)
		e.configure(t, otherPackageID)
		tx, err := e.pool.Begin(e.ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(e.ctx) //nolint:errcheck
		if _, err := tx.Exec(e.ctx, `DELETE FROM installed_packages WHERE package_id=$1`, statusPackageID); err != nil {
			t.Fatal(err)
		}
		if err := DeletePackageDataInTx(e.ctx, tx, statusPackageID); err != nil {
			t.Fatal(err)
		}
		if err := DeletePackageDataInTx(e.ctx, tx, "sample_signs"); err == nil {
			t.Fatal("deleted the records of a bundled plugin ID")
		}
		if err := tx.Commit(e.ctx); err != nil {
			t.Fatal(err)
		}
		count := func(id string) int {
			var total int
			if err := e.pool.QueryRow(e.ctx, `SELECT
				(SELECT count(*) FROM plugin_settings WHERE plugin_id=$1)+
				(SELECT count(*) FROM plugin_secrets WHERE plugin_id=$1)+
				(SELECT count(*) FROM plugin_connections WHERE plugin_id=$1)+
				(SELECT count(*) FROM plugin_connection_references WHERE plugin_id=$1)`, id).Scan(&total); err != nil && !errors.Is(err, pgx.ErrNoRows) {
				t.Fatal(err)
			}
			return total
		}
		if count(statusPackageID) != 0 {
			t.Fatalf("removed package keeps %d rows", count(statusPackageID))
		}
		if count(otherPackageID) == 0 {
			t.Fatal("removal deleted another package's rows")
		}
		if _, err := e.service.GetPackageSettings(e.ctx, statusPackageID); !errors.Is(err, ErrPluginNotFound) {
			t.Fatalf("removed package settings: %v", err)
		}
	})
}
