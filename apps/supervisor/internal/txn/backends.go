package txn

import (
	"encoding/json"
	"fmt"
)

// RecordStore is the part of the bbolt state store that keeps named JSON
// records. state.Store implements it. A record there contains no secret.
type RecordStore interface {
	RawRecord(name string) ([]byte, error)
	PutRawRecord(name string, raw []byte, create bool) error
	DeleteRecord(name string) error
	IsNotFound(err error) bool
	IsExist(err error) bool
}

// StateRecord stores a journal in the bbolt state file.
func StateRecord(store RecordStore, name string) Backend {
	return stateBackend{store: store, name: name}
}

type stateBackend struct {
	store RecordStore
	name  string
}

func (b stateBackend) Load() ([]byte, error) {
	raw, err := b.store.RawRecord(b.name)
	if b.store.IsNotFound(err) {
		return nil, ErrNotFound
	}
	return raw, err
}

func (b stateBackend) Store(raw []byte, create bool) error {
	err := b.store.PutRawRecord(b.name, raw, create)
	if create && b.store.IsExist(err) {
		return ErrExists
	}
	return err
}

func (b stateBackend) Remove() error { return b.store.DeleteRecord(b.name) }

// SecretFiles is the part of the protected secret store that a vault and a
// secret journal use. secrets.Store implements it.
type SecretFiles interface {
	Read(name string) ([]byte, error)
	Put(name string, value []byte) error
	Replace(name string, value []byte) error
	Remove(name string) error
	IsNotFound(err error) bool
	IsExist(err error) bool
}

// SecretRecord stores a journal in a root-only file of the secret
// directory. It is for records that must hold a secret, such as a previous
// tunnel token.
func SecretRecord(files SecretFiles, name string) Backend {
	return secretBackend{files: files, name: name}
}

type secretBackend struct {
	files SecretFiles
	name  string
}

func (b secretBackend) Load() ([]byte, error) {
	raw, err := b.files.Read(b.name)
	if b.files.IsNotFound(err) {
		return nil, ErrNotFound
	}
	return raw, err
}

func (b secretBackend) Store(raw []byte, create bool) error {
	if create {
		err := b.files.Put(b.name, raw)
		if b.files.IsExist(err) {
			return ErrExists
		}
		return err
	}
	return b.files.Replace(b.name, raw)
}

func (b secretBackend) Remove() error { return b.files.Remove(b.name) }

// Vault is the immutable payload a rollback needs, such as the original
// credentials and container configuration. It lives in one root-only file
// of the secret directory and is written once, before the first change it
// protects. It is never mounted into a container.
type Vault[P any] struct {
	files SecretFiles
	name  string
}

// NewVault returns the vault named name.
func NewVault[P any](files SecretFiles, name string) *Vault[P] {
	return &Vault[P]{files: files, name: name}
}

// Seal writes the payload. A vault that exists is kept when its content is
// identical, so a resumed transaction can seal again; different content
// fails with ErrExists.
func (v *Vault[P]) Seal(payload P) error {
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	err = v.files.Put(v.name, raw)
	if v.files.IsExist(err) {
		existing, readErr := v.files.Read(v.name)
		if readErr != nil {
			return readErr
		}
		if string(existing) == string(raw) {
			return nil
		}
		return fmt.Errorf("%w: the recovery vault %s holds a different payload", ErrExists, v.name)
	}
	return err
}

// Open reads the payload, or ErrNotFound.
func (v *Vault[P]) Open() (P, error) {
	var payload P
	raw, err := v.files.Read(v.name)
	if v.files.IsNotFound(err) {
		return payload, ErrNotFound
	}
	if err != nil {
		return payload, err
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return payload, fmt.Errorf("%w: vault %s: %v", ErrCorrupt, v.name, err)
	}
	return payload, nil
}

// Discard removes the vault. It is the last step of a finished
// transaction. Removing a missing vault succeeds.
func (v *Vault[P]) Discard() error { return v.files.Remove(v.name) }

// Check reports a pending transaction as an error, or nil.
type Check struct {
	// Name identifies the transaction kind, so an operation can resolve
	// its own transaction while every other kind blocks it.
	Name string
	// Pending returns a non-nil error that explains what must happen
	// first, or nil.
	Pending func() error
}

// Guard refuses new host changes while any registered transaction is not
// resolved.
type Guard []Check

// Require returns the first pending transaction, ignoring the kinds in
// except. An operation that resumes its own transaction names it.
func (g Guard) Require(except ...string) error {
	for _, check := range g {
		skip := false
		for _, name := range except {
			if check.Name == name {
				skip = true
				break
			}
		}
		if skip {
			continue
		}
		if err := check.Pending(); err != nil {
			return err
		}
	}
	return nil
}
