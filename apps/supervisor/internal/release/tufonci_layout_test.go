package release

import (
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path"
	"path/filepath"
	"testing"
	"time"

	"github.com/sigstore/sigstore/pkg/signature"
	"github.com/theupdateframework/go-tuf/v2/metadata"
)

// tufOnCIRepository writes a repository in the layout that tuf-on-ci
// publishes (deploy/managed/tuf/README.md): ECDSA P-256 keys, which
// hardware keys and the cloud KMS provide, the tuf-on-ci custom fields,
// consistent snapshots, versioned metadata, hash-prefixed targets, and the
// release targets in the delegated role "releases". tuf-on-ci signs only
// top-level files in the targets role, so the channel and release paths
// need that delegation.
type tufOnCIRepository struct {
	dir     string
	keys    map[string]*ecdsa.PrivateKey
	expires time.Time
}

func newTufOnCIRepository(t *testing.T, files map[string][]byte) *tufOnCIRepository {
	t.Helper()
	r := &tufOnCIRepository{dir: t.TempDir(), keys: map[string]*ecdsa.PrivateKey{}, expires: time.Now().UTC().Add(48 * time.Hour).Truncate(time.Second)}
	for _, role := range []string{"root-1", "root-2", "root-3", metadata.TARGETS, "releases", "online"} {
		key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		r.keys[role] = key
	}
	for _, sub := range []string{"metadata", "targets"} {
		if err := os.MkdirAll(filepath.Join(r.dir, sub), 0o755); err != nil {
			t.Fatal(err)
		}
	}

	root := metadata.Root(r.expires.Add(365 * 24 * time.Hour))
	root.Signed.ConsistentSnapshot = true
	root.Signed.UnrecognizedFields = map[string]any{"x-tuf-on-ci-expiry-period": 365, "x-tuf-on-ci-signing-period": 60}
	for _, owner := range []string{"root-1", "root-2", "root-3"} {
		r.addKey(t, root, owner, metadata.ROOT, map[string]any{"x-tuf-on-ci-keyowner": "@" + owner})
	}
	r.addKey(t, root, metadata.TARGETS, metadata.TARGETS, map[string]any{"x-tuf-on-ci-keyowner": "@release-maintainer"})
	online := map[string]any{"x-tuf-on-ci-online-uri": "gcpkms:projects/p/locations/global/keyRings/r/cryptoKeys/k/cryptoKeyVersions/1"}
	r.addKey(t, root, "online", metadata.SNAPSHOT, online)
	r.addKey(t, root, "online", metadata.TIMESTAMP, online)
	root.Signed.Roles[metadata.ROOT].Threshold = 2
	root.Signed.Roles[metadata.SNAPSHOT].UnrecognizedFields = map[string]any{"x-tuf-on-ci-expiry-period": 7, "x-tuf-on-ci-signing-period": 4}
	root.Signed.Roles[metadata.TIMESTAMP].UnrecognizedFields = map[string]any{"x-tuf-on-ci-expiry-period": 2, "x-tuf-on-ci-signing-period": 1}
	r.sign(t, root, "root-1", "root-2")
	r.write(t, "1.root.json", root)

	releases := metadata.Targets(r.expires)
	for name, data := range files {
		target, err := metadata.TargetFile().FromBytes(name, data, "sha256")
		if err != nil {
			t.Fatal(err)
		}
		releases.Signed.Targets[name] = target
		dir, base := path.Split(name)
		if err := os.MkdirAll(filepath.Join(r.dir, "targets", dir), 0o755); err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(data)
		if err := os.WriteFile(filepath.Join(r.dir, "targets", dir, hex.EncodeToString(sum[:])+"."+base), data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	r.sign(t, releases, "releases")
	r.write(t, "1.releases.json", releases)

	targets := metadata.Targets(r.expires)
	releasesKey, err := metadata.KeyFromPublicKey(r.keys["releases"].Public())
	if err != nil {
		t.Fatal(err)
	}
	releasesID, err := releasesKey.ID()
	if err != nil {
		t.Fatal(err)
	}
	targets.Signed.Delegations = &metadata.Delegations{
		Keys: map[string]*metadata.Key{releasesID: releasesKey},
		Roles: []metadata.DelegatedRole{{
			Name: "releases", KeyIDs: []string{releasesID}, Threshold: 1,
			Paths: []string{"channels/*", "releases/*"},
		}},
	}
	r.sign(t, targets, metadata.TARGETS)
	r.write(t, "1.targets.json", targets)

	snapshot := metadata.Snapshot(r.expires)
	snapshot.Signed.Meta["targets.json"] = metadata.MetaFile(1)
	snapshot.Signed.Meta["releases.json"] = metadata.MetaFile(1)
	r.sign(t, snapshot, "online")
	r.write(t, "1.snapshot.json", snapshot)

	timestamp := metadata.Timestamp(r.expires)
	timestamp.Signed.Meta["snapshot.json"] = metadata.MetaFile(1)
	r.sign(t, timestamp, "online")
	r.write(t, "timestamp.json", timestamp)
	return r
}

func (r *tufOnCIRepository) addKey(t *testing.T, root *metadata.Metadata[metadata.RootType], owner, role string, fields map[string]any) {
	t.Helper()
	key, err := metadata.KeyFromPublicKey(r.keys[owner].Public())
	if err != nil {
		t.Fatal(err)
	}
	if key.Type != metadata.KeyTypeECDSA_SHA2_P256 || key.Scheme != metadata.KeySchemeECDSA_SHA2_P256 {
		t.Fatalf("key type %s %s", key.Type, key.Scheme)
	}
	if err := root.Signed.AddKey(key, role); err != nil {
		t.Fatal(err)
	}
	// As in securesystemslib, the key ID is the hash of the key without the
	// custom fields that tuf-on-ci adds afterwards.
	id, err := key.ID()
	if err != nil {
		t.Fatal(err)
	}
	root.Signed.Keys[id].UnrecognizedFields = fields
}

type signableMetadata interface {
	Sign(signature.Signer) (*metadata.Signature, error)
}

func (r *tufOnCIRepository) sign(t *testing.T, document signableMetadata, owners ...string) {
	t.Helper()
	for _, owner := range owners {
		signer, err := signature.LoadECDSASignerVerifier(r.keys[owner], crypto.SHA256)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := document.Sign(signer); err != nil {
			t.Fatal(err)
		}
	}
}

func (r *tufOnCIRepository) write(t *testing.T, name string, document any) {
	t.Helper()
	data, err := json.Marshal(document)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(r.dir, "metadata", name), data, 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestTufOnCILayoutResolves(t *testing.T) {
	stable := testInventory("0.28.0", "stable")
	files := map[string][]byte{}
	for name, value := range map[string]any{
		"releases/0.28.0.json": stable,
		"channels/stable.json": Channel{SchemaVersion: 1, Channel: "stable", Version: "0.28.0"},
	} {
		data, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		files[name] = data
	}
	repo := newTufOnCIRepository(t, files)
	server := httptest.NewServer(http.FileServer(http.Dir(repo.dir)))
	t.Cleanup(server.Close)
	root, err := os.ReadFile(filepath.Join(repo.dir, "metadata", "1.root.json"))
	if err != nil {
		t.Fatal(err)
	}
	// The compiled-in anchor is a repository.json with these two keys and
	// the 1.root.json of the ceremony as root.json.
	anchor := fmt.Sprintf(`{"metadataUrl": %q, "targetsUrl": %q}`, server.URL+"/metadata/", server.URL+"/targets/")
	var repository Repository
	if err := json.Unmarshal([]byte(anchor), &repository); err != nil {
		t.Fatal(err)
	}
	repository.Root = root

	client, err := NewClient(repository, filepath.Join(t.TempDir(), "tuf"))
	if err != nil {
		t.Fatal(err)
	}
	session, err := client.Refresh(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	got, err := session.Resolve("stable", "")
	if err != nil {
		t.Fatal(err)
	}
	if got.Version != "0.28.0" || got.Server.Image != stable.Server.Image {
		t.Fatalf("resolved %+v", got)
	}
	expiry := session.Expiry()
	for _, role := range []string{metadata.ROOT, metadata.TIMESTAMP, metadata.SNAPSHOT, metadata.TARGETS, "releases"} {
		if expiry[role].Version != 1 || expiry[role].Expires.IsZero() {
			t.Fatalf("expiry of %s: %+v", role, expiry[role])
		}
	}
	if _, err := session.Resolve("beta", ""); err == nil {
		t.Fatal("a channel that the delegation does not list resolved")
	}
}
