package wasm

import (
	"context"
	"errors"
	"sync"

	"github.com/google/uuid"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/execution"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/kvstore"
)

// KV bounds for plugin-owned storage. They are the shared bounds of every
// plugin key/value store (internal/extensions/kvstore).
const (
	// MaxKVKeyBytes caps one storage key. Keys are UTF-8 text; the host
	// rejects anything longer before touching the store.
	MaxKVKeyBytes = kvstore.MaxKeyBytes
	// MaxKVValueBytes caps one stored value at 64 KiB, matching the
	// database CHECK constraint.
	MaxKVValueBytes = kvstore.MaxValueBytes
	// MaxKVPackageBytes caps one package's total stored values at 1 MiB.
	// Set checks the quota inside its write transaction.
	MaxKVPackageBytes = kvstore.MaxNamespaceBytes
)

// ErrKVNotFound answers a read for a key the package never stored.
var ErrKVNotFound = kvstore.ErrNotFound

// KVStore is plugin-owned key/value storage: one namespace per package,
// bounded keys and values, and a per-package quota.
type KVStore interface {
	Get(ctx context.Context, packageID, key string) ([]byte, error)
	Set(ctx context.Context, packageID, key string, value []byte) error
	// CompareAndSet writes value only when the key holds exactly expected;
	// a nil expected value means the key must not exist. It reports
	// whether it wrote. storage.kv@1 of packages uses it.
	CompareAndSet(ctx context.Context, packageID, key string, expected *[]byte, value []byte) (bool, error)
	// Delete removes one key and reports whether it existed.
	Delete(ctx context.Context, packageID, key string) (bool, error)
	// RemovePackage deletes every key one package stored. Package
	// removal calls it after the activation row is gone.
	RemovePackage(ctx context.Context, packageID string) error
}

// MemoryKV is a KVStore for tests. It enforces the same bounds and
// quota as the Postgres store.
type MemoryKV struct {
	mu     sync.Mutex
	values map[string]map[string][]byte
}

// NewMemoryKV returns an empty test store.
func NewMemoryKV() *MemoryKV {
	return &MemoryKV{values: map[string]map[string][]byte{}}
}

// Get implements KVStore.
func (s *MemoryKV) Get(_ context.Context, packageID, key string) ([]byte, error) {
	if err := kvstore.CheckKey(key); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	values, ok := s.values[packageID]
	if !ok {
		return nil, ErrKVNotFound
	}
	value, ok := values[key]
	if !ok {
		return nil, ErrKVNotFound
	}
	return append([]byte{}, value...), nil
}

// Set implements KVStore.
func (s *MemoryKV) Set(_ context.Context, packageID, key string, value []byte) error {
	if err := kvstore.CheckEntry(key, value); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	values, ok := s.values[packageID]
	if !ok {
		values = map[string][]byte{}
		s.values[packageID] = values
	}
	var others int64
	for existingKey, existing := range values {
		if existingKey != key {
			others += int64(len(existing))
		}
	}
	if err := kvstore.CheckQuota(others, len(value)); err != nil {
		return err
	}
	values[key] = append([]byte{}, value...)
	return nil
}

// CompareAndSet implements KVStore.
func (s *MemoryKV) CompareAndSet(ctx context.Context, packageID, key string, expected *[]byte, value []byte) (bool, error) {
	if err := kvstore.CheckEntry(key, value); err != nil {
		return false, err
	}
	if err := kvstore.CheckExpected(expected); err != nil {
		return false, err
	}
	s.mu.Lock()
	current, exists := s.values[packageID][key]
	s.mu.Unlock()
	if !kvstore.Matches(exists, current, expected) {
		return false, nil
	}
	// The test store has one writer at a time in practice; Set rechecks
	// the quota.
	if err := s.Set(ctx, packageID, key, value); err != nil {
		return false, err
	}
	return true, nil
}

// Delete implements KVStore.
func (s *MemoryKV) Delete(_ context.Context, packageID, key string) (bool, error) {
	if err := kvstore.CheckKey(key); err != nil {
		return false, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, exists := s.values[packageID][key]
	delete(s.values[packageID], key)
	return exists, nil
}

// RemovePackage implements KVStore.
func (s *MemoryKV) RemovePackage(_ context.Context, packageID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.values, packageID)
	return nil
}

// PostgresKV is the production KVStore over external_plugin_kv.
type PostgresKV struct {
	pool *pgxpool.Pool
}

// NewPostgresKV returns a store over the pool.
func NewPostgresKV(pool *pgxpool.Pool) *PostgresKV {
	return &PostgresKV{pool: pool}
}

// Get implements KVStore. One organization per installation, so reads
// filter by package alone, matching the installer.
func (s *PostgresKV) Get(ctx context.Context, packageID, key string) ([]byte, error) {
	if err := kvstore.CheckKey(key); err != nil {
		return nil, err
	}
	var value []byte
	if call := invocationOf(ctx); call != nil && call.executionEpoch != uuid.Nil {
		tx, err := s.pool.Begin(ctx)
		if err != nil {
			return nil, err
		}
		defer tx.Rollback(ctx) //nolint:errcheck
		ctx, err = execution.Lock(ctx, tx, packageID)
		if err != nil {
			return nil, err
		}
		storage, err := execution.Check(ctx, tx, packageID, call.digest, call.executionEpoch)
		if err != nil {
			return nil, err
		}
		err = tx.QueryRow(ctx, `SELECT value FROM external_plugin_kv
			WHERE package_id=$1 AND key=$2 AND storage_epoch=$3`, packageID, key, storage).Scan(&value)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrKVNotFound
		}
		return value, err
	}
	err := s.pool.QueryRow(ctx,
		`SELECT value FROM external_plugin_kv WHERE package_id = $1 AND key = $2`,
		packageID, key).Scan(&value)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrKVNotFound
	}
	if err != nil {
		return nil, err
	}
	return value, nil
}

// write runs one change of a package namespace in a transaction. It holds
// the package lifecycle lock, checks a guest invocation's activation, and
// takes the namespace write lock, so concurrent writers cannot together
// pass the quota and a stale guest cannot write. storage is the storage
// lifetime of the invocation, or nil outside one.
func (s *PostgresKV) write(ctx context.Context, packageID string, change func(ctx context.Context, tx pgx.Tx, storage *uuid.UUID) error) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	ctx, err = execution.Lock(ctx, tx, packageID)
	if err != nil {
		return err
	}
	var storage *uuid.UUID
	if call := invocationOf(ctx); call != nil && call.executionEpoch != uuid.Nil {
		epoch, err := execution.Check(ctx, tx, packageID, call.digest, call.executionEpoch)
		if err != nil {
			return err
		}
		storage = &epoch
	}
	if err := kvstore.Lock(ctx, tx, "external_plugin_kv:"+packageID); err != nil {
		return err
	}
	if err := change(ctx, tx, storage); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// put checks the quota and upserts one value inside write.
func put(ctx context.Context, tx pgx.Tx, packageID, key string, value []byte, storage *uuid.UUID) error {
	var total int64
	err := tx.QueryRow(ctx,
		`SELECT COALESCE(SUM(octet_length(value)), 0) FROM external_plugin_kv
		 WHERE package_id = $1 AND key <> $2 AND storage_epoch IS NOT DISTINCT FROM $3`,
		packageID, key, storage).Scan(&total)
	if err != nil {
		return err
	}
	if err := kvstore.CheckQuota(total, len(value)); err != nil {
		return err
	}
	if value == nil {
		value = []byte{}
	}
	tag, err := tx.Exec(ctx,
		`INSERT INTO external_plugin_kv(organization_id, package_id, key, value, updated_at, storage_epoch)
		 SELECT id, $1, $2, $3, now(), $4 FROM organization_settings WHERE singleton
		 ON CONFLICT (organization_id, package_id, key)
		 DO UPDATE SET value = EXCLUDED.value, updated_at = now(), storage_epoch = EXCLUDED.storage_epoch`,
		packageID, key, value, storage)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errors.New("wasm: organization is not initialized")
	}
	return nil
}

// Set implements KVStore.
func (s *PostgresKV) Set(ctx context.Context, packageID, key string, value []byte) error {
	if err := kvstore.CheckEntry(key, value); err != nil {
		return err
	}
	return s.write(ctx, packageID, func(ctx context.Context, tx pgx.Tx, storage *uuid.UUID) error {
		return put(ctx, tx, packageID, key, value, storage)
	})
}

// CompareAndSet implements KVStore. The comparison, the quota, and the
// write are one transaction under the namespace lock.
func (s *PostgresKV) CompareAndSet(ctx context.Context, packageID, key string, expected *[]byte, value []byte) (bool, error) {
	if err := kvstore.CheckEntry(key, value); err != nil {
		return false, err
	}
	if err := kvstore.CheckExpected(expected); err != nil {
		return false, err
	}
	swapped := false
	err := s.write(ctx, packageID, func(ctx context.Context, tx pgx.Tx, storage *uuid.UUID) error {
		var current []byte
		err := tx.QueryRow(ctx, `SELECT value FROM external_plugin_kv
			WHERE package_id=$1 AND key=$2 AND storage_epoch IS NOT DISTINCT FROM $3`, packageID, key, storage).Scan(&current)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if !kvstore.Matches(err == nil, current, expected) {
			return nil
		}
		if err := put(ctx, tx, packageID, key, value, storage); err != nil {
			return err
		}
		swapped = true
		return nil
	})
	return swapped, err
}

// Delete implements KVStore. It takes the namespace lock, so a delete and a
// compare-and-set are always ordered.
func (s *PostgresKV) Delete(ctx context.Context, packageID, key string) (bool, error) {
	if err := kvstore.CheckKey(key); err != nil {
		return false, err
	}
	deleted := false
	err := s.write(ctx, packageID, func(ctx context.Context, tx pgx.Tx, storage *uuid.UUID) error {
		tag, err := tx.Exec(ctx, `DELETE FROM external_plugin_kv
			WHERE package_id=$1 AND key=$2 AND storage_epoch IS NOT DISTINCT FROM $3`, packageID, key, storage)
		deleted = tag.RowsAffected() > 0
		return err
	})
	return deleted, err
}

// RemovePackage implements KVStore.
func (s *PostgresKV) RemovePackage(ctx context.Context, packageID string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	ctx, err = execution.Lock(ctx, tx, packageID)
	if err != nil {
		return err
	}
	// A delayed removal may run after the same package was reinstalled.
	// Delete only rows outside the current storage lifetime in that case.
	_, err = tx.Exec(ctx, `DELETE FROM external_plugin_kv kv WHERE package_id=$1
		AND NOT EXISTS(SELECT 1 FROM installed_packages installed
			WHERE installed.package_id=$1 AND installed.storage_epoch=kv.storage_epoch)`, packageID)
	if err != nil {
		return err
	}
	return tx.Commit(ctx)
}
