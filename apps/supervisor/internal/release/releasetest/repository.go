// Package releasetest builds real, signed TUF repositories for tests and
// for local development installs. It uses the go-tuf metadata API; it
// never stands in for production signing, whose keys stay offline.
package releasetest

import (
	"crypto"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"sync"
	"time"

	"github.com/sigstore/sigstore/pkg/signature"
	"github.com/theupdateframework/go-tuf/v2/metadata"
)

// Roles are the four top-level TUF roles.
var Roles = []string{metadata.ROOT, metadata.TIMESTAMP, metadata.SNAPSHOT, metadata.TARGETS}

// Repository is an in-memory TUF repository with consistent snapshots. It
// writes metadata and targets to a directory that an HTTP file server
// publishes.
type Repository struct {
	mu        sync.Mutex
	Dir       string
	Keys      map[string]ed25519.PrivateKey
	root      *metadata.Metadata[metadata.RootType]
	timestamp *metadata.Metadata[metadata.TimestampType]
	snapshot  *metadata.Metadata[metadata.SnapshotType]
	targets   *metadata.Metadata[metadata.TargetsType]
	files     map[string][]byte
	// Expires is the expiry of newly signed metadata.
	Expires time.Time
}

// New creates a repository in dir with one fresh ed25519 key for each role
// and publishes version 1 of every role.
func New(dir string) (*Repository, error) {
	expires := time.Now().UTC().Add(24 * time.Hour).Truncate(time.Second)
	r := &Repository{
		Dir:       dir,
		Keys:      map[string]ed25519.PrivateKey{},
		root:      metadata.Root(expires.Add(365 * 24 * time.Hour)),
		timestamp: metadata.Timestamp(expires),
		snapshot:  metadata.Snapshot(expires),
		targets:   metadata.Targets(expires),
		files:     map[string][]byte{},
		Expires:   expires,
	}
	r.root.Signed.ConsistentSnapshot = true
	for _, role := range Roles {
		_, private, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			return nil, err
		}
		r.Keys[role] = private
		key, err := metadata.KeyFromPublicKey(private.Public())
		if err != nil {
			return nil, err
		}
		if err := r.root.Signed.AddKey(key, role); err != nil {
			return nil, err
		}
	}
	for _, sub := range []string{"metadata", "targets"} {
		if err := os.MkdirAll(filepath.Join(dir, sub), 0o755); err != nil {
			return nil, err
		}
	}
	if err := r.signRoot(r.Keys[metadata.ROOT]); err != nil {
		return nil, err
	}
	return r, r.Publish()
}

// RootJSON returns the current signed root.json.
func (r *Repository) RootJSON() ([]byte, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.root.ToBytes(false)
}

// AddTarget adds or replaces a target file. Publish makes it visible.
func (r *Repository) AddTarget(name string, data []byte) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	info, err := metadata.TargetFile().FromBytes(name, data, "sha256")
	if err != nil {
		return err
	}
	r.targets.Signed.Targets[name] = info
	r.files[name] = append([]byte(nil), data...)
	return nil
}

// AddJSONTarget marshals value and adds it as a target.
func (r *Repository) AddJSONTarget(name string, value any) error {
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	return r.AddTarget(name, data)
}

// Publish signs new versions of targets, snapshot, and timestamp and writes
// them, with the target files, to the repository directory.
func (r *Repository) Publish() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.publish(r.Keys[metadata.TARGETS], r.Keys[metadata.SNAPSHOT], r.Keys[metadata.TIMESTAMP])
}

// PublishDelegated publishes separate channels and releases delegations, as
// in the production repository layout. Only releases has a custom expiry.
func (r *Repository) PublishDelegated(expires time.Time) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := r.publish(r.Keys[metadata.TARGETS], r.Keys[metadata.SNAPSHOT], r.Keys[metadata.TIMESTAMP]); err != nil {
		return err
	}
	_, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return err
	}
	key, err := metadata.KeyFromPublicKey(private.Public())
	if err != nil {
		return err
	}
	id, err := key.ID()
	if err != nil {
		return err
	}
	top := metadata.Targets(r.Expires)
	top.Signed.Version = r.targets.Signed.Version
	top.Signed.Delegations = &metadata.Delegations{
		Keys: map[string]*metadata.Key{id: key},
	}
	for _, role := range []string{"channels", "releases"} {
		roleExpiry := r.Expires
		if role == "releases" {
			roleExpiry = expires
		}
		delegated := metadata.Targets(roleExpiry)
		for name, target := range r.targets.Signed.Targets {
			matches, err := path.Match(role+"/*", name)
			if err != nil {
				return err
			}
			if matches {
				delegated.Signed.Targets[name] = target
			}
		}
		if err := sign(delegated, private); err != nil {
			return err
		}
		if err := r.writeMetadata("1."+role+".json", delegated); err != nil {
			return err
		}
		top.Signed.Delegations.Roles = append(top.Signed.Delegations.Roles, metadata.DelegatedRole{
			Name: role, KeyIDs: []string{id}, Threshold: 1, Paths: []string{role + "/*"}, Terminating: true,
		})
		r.snapshot.Signed.Meta[role+".json"] = metadata.MetaFile(1)
	}
	if err := sign(top, r.Keys[metadata.TARGETS]); err != nil {
		return err
	}
	if err := r.writeMetadata(fmt.Sprintf("%d.targets.json", top.Signed.Version), top); err != nil {
		return err
	}
	if err := sign(r.snapshot, r.Keys[metadata.SNAPSHOT]); err != nil {
		return err
	}
	return r.writeMetadata(fmt.Sprintf("%d.snapshot.json", r.snapshot.Signed.Version), r.snapshot)
}

// PublishSignedBy publishes like Publish, but signs targets with key. It
// simulates a compromised or wrong targets key.
func (r *Repository) PublishSignedBy(targetsKey ed25519.PrivateKey) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.publish(targetsKey, r.Keys[metadata.SNAPSHOT], r.Keys[metadata.TIMESTAMP])
}

func (r *Repository) publish(targetsKey, snapshotKey, timestampKey ed25519.PrivateKey) error {
	r.targets.Signed.Version++
	r.targets.Signed.Expires = r.Expires
	if err := sign(r.targets, targetsKey); err != nil {
		return err
	}
	if err := r.writeMetadata(fmt.Sprintf("%d.targets.json", r.targets.Signed.Version), r.targets); err != nil {
		return err
	}
	for name, data := range r.files {
		info := r.targets.Signed.Targets[name]
		var hash string
		for _, value := range info.Hashes {
			hash = value.String()
		}
		dir, base := path.Split(name)
		target := filepath.Join(r.Dir, "targets", filepath.FromSlash(dir), hash+"."+base)
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(target, data, 0o644); err != nil {
			return err
		}
	}
	r.snapshot.Signed.Version++
	r.snapshot.Signed.Expires = r.Expires
	r.snapshot.Signed.Meta["targets.json"] = metadata.MetaFile(r.targets.Signed.Version)
	if err := sign(r.snapshot, snapshotKey); err != nil {
		return err
	}
	if err := r.writeMetadata(fmt.Sprintf("%d.snapshot.json", r.snapshot.Signed.Version), r.snapshot); err != nil {
		return err
	}
	r.timestamp.Signed.Version++
	r.timestamp.Signed.Expires = r.Expires
	r.timestamp.Signed.Meta["snapshot.json"] = metadata.MetaFile(r.snapshot.Signed.Version)
	if err := sign(r.timestamp, timestampKey); err != nil {
		return err
	}
	return r.writeMetadata("timestamp.json", r.timestamp)
}

// RotateKey replaces the key of role in a new root version. The new root is
// signed by both the old and the new root keys, as the TUF specification
// requires, so clients follow the rotation.
func (r *Repository) RotateKey(role string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	_, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return err
	}
	old := r.Keys[role]
	oldKey, err := metadata.KeyFromPublicKey(old.Public())
	if err != nil {
		return err
	}
	oldID, err := oldKey.ID()
	if err != nil {
		return err
	}
	if err := r.root.Signed.RevokeKey(oldID, role); err != nil {
		return err
	}
	key, err := metadata.KeyFromPublicKey(private.Public())
	if err != nil {
		return err
	}
	if err := r.root.Signed.AddKey(key, role); err != nil {
		return err
	}
	r.Keys[role] = private
	r.root.Signed.Version++
	r.root.Signatures = nil
	if role == metadata.ROOT {
		if err := sign(r.root, old); err != nil {
			return err
		}
	}
	return r.signRoot(r.Keys[metadata.ROOT])
}

func (r *Repository) signRoot(key ed25519.PrivateKey) error {
	if err := sign(r.root, key); err != nil {
		return err
	}
	return r.writeMetadata(fmt.Sprintf("%d.root.json", r.root.Signed.Version), r.root)
}

type signable interface {
	Sign(signature.Signer) (*metadata.Signature, error)
	ToFile(string, bool) error
}

func sign(document signable, key ed25519.PrivateKey) error {
	signer, err := signature.LoadSigner(key, crypto.Hash(0))
	if err != nil {
		return err
	}
	switch typed := document.(type) {
	case *metadata.Metadata[metadata.TargetsType]:
		typed.Signatures = nil
	case *metadata.Metadata[metadata.SnapshotType]:
		typed.Signatures = nil
	case *metadata.Metadata[metadata.TimestampType]:
		typed.Signatures = nil
	}
	_, err = document.Sign(signer)
	return err
}

func (r *Repository) writeMetadata(name string, document signable) error {
	return document.ToFile(filepath.Join(r.Dir, "metadata", name), true)
}

// OverwriteMetadata replaces a published metadata file with data. Tests
// use it to serve stale or tampered metadata.
func (r *Repository) OverwriteMetadata(name string, data []byte) error {
	return os.WriteFile(filepath.Join(r.Dir, "metadata", name), data, 0o644)
}

// ReadMetadata returns a published metadata file.
func (r *Repository) ReadMetadata(name string) ([]byte, error) {
	return os.ReadFile(filepath.Join(r.Dir, "metadata", name))
}

// TamperTarget changes the published bytes of a target without signing.
func (r *Repository) TamperTarget(name string, data []byte) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	info := r.targets.Signed.Targets[name]
	if info == nil {
		return fmt.Errorf("no target %s", name)
	}
	var hash string
	for _, value := range info.Hashes {
		hash = value.String()
	}
	dir, base := path.Split(name)
	return os.WriteFile(filepath.Join(r.Dir, "targets", filepath.FromSlash(dir), hash+"."+base), data, 0o644)
}

// TargetsVersion returns the current targets version.
func (r *Repository) TargetsVersion() int64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.targets.Signed.Version
}
