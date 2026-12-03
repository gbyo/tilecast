package release

import (
	"context"
	"crypto"
	"crypto/ed25519"
	"crypto/mldsa"
	"crypto/rand"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/release/releasetest"
)

const testCommit = "0123456789abcdef0123456789abcdef01234567"

func testInventory(version, channel string) Inventory {
	return Inventory{
		SchemaVersion: 1,
		Version:       version,
		Channel:       channel,
		Commit:        testCommit,
		ServerCommit:  testCommit,
		Server: Image{
			Image:     "ghcr.io/gbyo/tilecast-server@sha256:" + strings.Repeat("a", 64),
			Platforms: []string{"linux/amd64"},
		},
		Services: Services{Postgres: Image{
			Image:     "docker.io/library/postgres@sha256:" + strings.Repeat("b", 64),
			Platforms: []string{"linux/amd64", "linux/arm64"},
		}},
		Supervisor: Supervisor{Packages: []Package{{
			Platform:  "linux/amd64",
			Format:    "deb",
			URL:       "https://github.com/gbyo/tilecast/releases/download/v" + version + "/tilecast-supervisor_" + version + "_amd64.deb",
			SHA256:    strings.Repeat("c", 64),
			SizeBytes: 12 << 20,
		}}},
		Compatibility: Compatibility{DeploymentSchema: 1, SupervisorProtocol: 1},
	}
}

type fixture struct {
	repo   *releasetest.Repository
	server *httptest.Server
	state  string
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	repo, err := releasetest.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, release := range []Inventory{testInventory("0.28.0", "stable"), testInventory("0.29.0-beta.1", "beta")} {
		if err := repo.AddJSONTarget("releases/"+release.Version+".json", release); err != nil {
			t.Fatal(err)
		}
	}
	if err := repo.AddJSONTarget("channels/stable.json", Channel{SchemaVersion: 1, Channel: "stable", Version: "0.28.0"}); err != nil {
		t.Fatal(err)
	}
	if err := repo.AddJSONTarget("channels/beta.json", Channel{SchemaVersion: 1, Channel: "beta", Version: "0.29.0-beta.1"}); err != nil {
		t.Fatal(err)
	}
	if err := repo.Publish(); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.FileServer(http.Dir(repo.Dir)))
	t.Cleanup(server.Close)
	state := filepath.Join(t.TempDir(), "tuf")
	return &fixture{repo: repo, server: server, state: state}
}

func (f *fixture) client(t *testing.T, options ...ClientOption) *Client {
	t.Helper()
	root, err := f.repo.RootJSON()
	if err != nil {
		t.Fatal(err)
	}
	client, err := NewClient(Repository{
		MetadataURL: f.server.URL + "/metadata/",
		TargetsURL:  f.server.URL + "/targets/",
		Root:        root,
	}, f.state, options...)
	if err != nil {
		t.Fatal(err)
	}
	return client
}

func (f *fixture) resolve(t *testing.T, channel, version string, options ...ClientOption) (Inventory, error) {
	t.Helper()
	session, err := f.client(t, options...).Refresh(context.Background())
	if err != nil {
		return Inventory{}, err
	}
	return session.Resolve(channel, version)
}

func TestResolveChannelsAndPins(t *testing.T) {
	f := newFixture(t)
	stable, err := f.resolve(t, "stable", "")
	if err != nil {
		t.Fatal(err)
	}
	if stable.Version != "0.28.0" || stable.Server.Image != testInventory("0.28.0", "stable").Server.Image {
		t.Fatalf("stable = %+v", stable)
	}
	beta, err := f.resolve(t, "beta", "")
	if err != nil || beta.Version != "0.29.0-beta.1" {
		t.Fatalf("beta = %+v, %v", beta, err)
	}
	if pinned, err := f.resolve(t, "beta", "0.28.0"); err != nil || pinned.Version != "0.28.0" {
		t.Fatalf("a beta installation may pin a stable release: %+v, %v", pinned, err)
	}
	if _, err := f.resolve(t, "stable", "0.29.0-beta.1"); !errors.Is(err, ErrUnknownRelease) {
		t.Fatalf("stable pinned to a beta: err = %v", err)
	}
	if _, err := f.resolve(t, "stable", "0.30.0"); !errors.Is(err, ErrUnknownRelease) {
		t.Fatalf("unlisted version: err = %v", err)
	}
	if _, err := f.resolve(t, "nightly", ""); !errors.Is(err, ErrUnknownRelease) {
		t.Fatalf("unknown channel: err = %v", err)
	}
	info, err := os.Stat(f.state)
	if err != nil || info.Mode().Perm() != 0o700 {
		t.Fatalf("state directory mode = %v, %v", info.Mode().Perm(), err)
	}
}

// A frozen mirror keeps serving old metadata. TUF timestamp expiry stops
// it: once the timestamp expires, nothing resolves.
func TestExpiredMetadataIsRefused(t *testing.T) {
	f := newFixture(t)
	later := func() time.Time { return time.Now().Add(48 * time.Hour) }
	if _, err := f.resolve(t, "stable", "", WithClock(later)); !errors.Is(err, ErrMetadataExpired) {
		t.Fatalf("err = %v, want ErrMetadataExpired", err)
	}
}

func TestWrongTargetsKeyIsRefused(t *testing.T) {
	_, classical, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	postQuantum, err := mldsa.GenerateKey(mldsa.MLDSA65())
	if err != nil {
		t.Fatal(err)
	}
	for name, attacker := range map[string]crypto.Signer{"classical": classical, "post-quantum": postQuantum} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t)
			if err := f.repo.AddJSONTarget("channels/stable.json", Channel{SchemaVersion: 1, Channel: "stable", Version: "0.29.0-beta.1"}); err != nil {
				t.Fatal(err)
			}
			if err := f.repo.PublishSignedBy(attacker); err != nil {
				t.Fatal(err)
			}
			if _, err := f.resolve(t, "stable", ""); !errors.Is(err, ErrMetadataInvalid) {
				t.Fatalf("err = %v, want ErrMetadataInvalid", err)
			}
		})
	}
}

// After a host accepts a timestamp, an older one is a rollback attack,
// even though its signature is valid.
func TestRollbackIsRefused(t *testing.T) {
	f := newFixture(t)
	old, err := f.repo.ReadMetadata("timestamp.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := f.repo.AddJSONTarget("channels/stable.json", Channel{SchemaVersion: 1, Channel: "stable", Version: "0.28.0"}); err != nil {
		t.Fatal(err)
	}
	if err := f.repo.Publish(); err != nil {
		t.Fatal(err)
	}
	if _, err := f.resolve(t, "stable", ""); err != nil {
		t.Fatal(err)
	}
	if err := f.repo.OverwriteMetadata("timestamp.json", old); err != nil {
		t.Fatal(err)
	}
	if _, err := f.resolve(t, "stable", ""); !errors.Is(err, ErrMetadataInvalid) {
		t.Fatalf("err = %v, want ErrMetadataInvalid", err)
	}
}

func TestTamperedTargetIsRefused(t *testing.T) {
	f := newFixture(t)
	if err := f.repo.TamperTarget("releases/0.28.0.json", []byte(`{"schemaVersion":1}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := f.resolve(t, "stable", ""); !errors.Is(err, ErrMetadataInvalid) {
		t.Fatalf("err = %v, want ErrMetadataInvalid", err)
	}
}

// Key rotation: the client starts from root version 1, follows the
// signed chain to the new root, and then trusts only the new keys.
func TestKeyRotationIsFollowed(t *testing.T) {
	f := newFixture(t)
	client := f.client(t)
	if _, err := client.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	oldTargets := f.repo.Keys["targets"]
	for _, role := range []string{"root", "targets"} {
		if err := f.repo.RotateKey(role); err != nil {
			t.Fatal(err)
		}
	}
	if err := f.repo.Publish(); err != nil {
		t.Fatal(err)
	}
	session, err := client.Refresh(context.Background())
	if err != nil {
		t.Fatalf("rotation: %v", err)
	}
	if _, err := session.Resolve("stable", ""); err != nil {
		t.Fatal(err)
	}
	// A fresh host that only knows root version 1 follows the chain too.
	fresh := newClientFrom(t, f, filepath.Join(t.TempDir(), "fresh"))
	if session, err := fresh.Refresh(context.Background()); err != nil {
		t.Fatalf("fresh client: %v", err)
	} else if _, err := session.Resolve("stable", ""); err != nil {
		t.Fatal(err)
	}
	// The retired targets key no longer signs anything this host trusts.
	if err := f.repo.PublishSignedBy(oldTargets); err != nil {
		t.Fatal(err)
	}
	if _, err := client.Refresh(context.Background()); !errors.Is(err, ErrMetadataInvalid) {
		t.Fatalf("retired key: err = %v, want ErrMetadataInvalid", err)
	}
}

func newClientFrom(t *testing.T, f *fixture, state string) *Client {
	t.Helper()
	root, err := os.ReadFile(filepath.Join(f.repo.Dir, "metadata", "1.root.json"))
	if err != nil {
		t.Fatal(err)
	}
	client, err := NewClient(Repository{MetadataURL: f.server.URL + "/metadata/", TargetsURL: f.server.URL + "/targets/", Root: root}, state)
	if err != nil {
		t.Fatal(err)
	}
	return client
}

func TestUnreachableRepository(t *testing.T) {
	f := newFixture(t)
	client := f.client(t)
	f.server.Close()
	if _, err := client.Refresh(context.Background()); !errors.Is(err, ErrUnreachable) {
		t.Fatalf("err = %v, want ErrUnreachable", err)
	}
}

func TestRepositoryConfiguration(t *testing.T) {
	repository, err := EmbeddedRepository()
	if strings.TrimSpace(string(embeddedRoot)) == "" {
		if !errors.Is(err, ErrNotConfigured) {
			t.Fatalf("empty trust anchor: err = %v, want ErrNotConfigured", err)
		}
	} else if err != nil || len(repository.Root) == 0 {
		t.Fatalf("configured trust anchor is invalid: %v", err)
	}
	root := []byte(`{}`)
	for name, repository := range map[string]Repository{
		"no root":           {MetadataURL: "https://example.org/m/", TargetsURL: "https://example.org/t/"},
		"cleartext":         {MetadataURL: "http://example.org/m/", TargetsURL: "https://example.org/t/", Root: root},
		"credentials":       {MetadataURL: "https://user:pw@example.org/m/", TargetsURL: "https://example.org/t/", Root: root},
		"no targets":        {MetadataURL: "https://example.org/m/", Root: root},
		"query in metadata": {MetadataURL: "https://example.org/m/?x=1", TargetsURL: "https://example.org/t/", Root: root},
	} {
		if _, err := NewClient(repository, t.TempDir()); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, err := NewClient(Repository{MetadataURL: "http://127.0.0.1:9/m/", TargetsURL: "http://127.0.0.1:9/t/", Root: root}, t.TempDir()); err != nil {
		t.Errorf("loopback http for development: %v", err)
	}
}

func TestStateDirectoryMustBePrivate(t *testing.T) {
	f := newFixture(t)
	if err := os.MkdirAll(f.state, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(f.state, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := f.client(t).Refresh(context.Background()); err == nil || !strings.Contains(err.Error(), "other accounts") {
		t.Fatalf("err = %v", err)
	}
}
