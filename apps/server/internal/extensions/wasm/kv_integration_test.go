package wasm

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/execution"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/kvstore"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/services"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

func kvPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	pool, err := pgxpool.New(context.Background(), databaseURL)
	if err != nil {
		t.Fatalf("connect test database: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func kvSeedOrg(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	if _, err := pool.Exec(context.Background(),
		`INSERT INTO organization_settings(singleton,organization_name,id) VALUES(TRUE,'Wasm KV Test',$1)
		 ON CONFLICT (singleton) DO NOTHING`, uuid.New()); err != nil {
		t.Fatalf("seed organization: %v", err)
	}
}

func TestPostgresKVRoundtrip(t *testing.T) {
	pool := kvPool(t)
	ctx := context.Background()
	kvSeedOrg(t, pool)
	store := NewPostgresKV(pool)
	const packageID = "acme.athletics"
	t.Cleanup(func() { store.RemovePackage(ctx, packageID) }) //nolint:errcheck

	if _, err := store.Get(ctx, packageID, "missing"); !errors.Is(err, ErrKVNotFound) {
		t.Fatalf("Get missing = %v, want ErrKVNotFound", err)
	}
	if err := store.Set(ctx, packageID, "theme", []byte("dark")); err != nil {
		t.Fatalf("Set returned error: %v", err)
	}
	value, err := store.Get(ctx, packageID, "theme")
	if err != nil || string(value) != "dark" {
		t.Fatalf("Get = %q, %v", value, err)
	}
	if err := store.Set(ctx, packageID, "theme", []byte("light")); err != nil {
		t.Fatalf("overwrite returned error: %v", err)
	}
	value, err = store.Get(ctx, packageID, "theme")
	if err != nil || string(value) != "light" {
		t.Fatalf("Get after overwrite = %q, %v", value, err)
	}
	// Namespaces isolate packages.
	if _, err := store.Get(ctx, "acme.other", "theme"); !errors.Is(err, ErrKVNotFound) {
		t.Fatalf("cross-package Get = %v, want ErrKVNotFound", err)
	}
	if err := store.RemovePackage(ctx, packageID); err != nil {
		t.Fatalf("RemovePackage returned error: %v", err)
	}
	if _, err := store.Get(ctx, packageID, "theme"); !errors.Is(err, ErrKVNotFound) {
		t.Fatalf("Get after remove = %v, want ErrKVNotFound", err)
	}
}

func TestPostgresKVBounds(t *testing.T) {
	pool := kvPool(t)
	ctx := context.Background()
	kvSeedOrg(t, pool)
	store := NewPostgresKV(pool)
	const packageID = "acme.quota"
	t.Cleanup(func() { store.RemovePackage(ctx, packageID) }) //nolint:errcheck

	if err := store.Set(ctx, packageID, "", []byte("x")); err == nil {
		t.Fatal("Set accepted an empty key")
	}
	if err := store.Set(ctx, packageID, strings.Repeat("k", MaxKVKeyBytes+1), []byte("x")); err == nil {
		t.Fatal("Set accepted an oversized key")
	}
	if err := store.Set(ctx, packageID, "big", make([]byte, MaxKVValueBytes+1)); err == nil {
		t.Fatal("Set accepted an oversized value")
	}
	// Fill the quota with maximum values, then prove one more byte fails.
	full := make([]byte, MaxKVValueBytes)
	count := MaxKVPackageBytes / MaxKVValueBytes
	for i := 0; i < count; i++ {
		if err := store.Set(ctx, packageID, strings.Repeat("k", 8)+string(rune('a'+i)), full); err != nil {
			t.Fatalf("fill %d returned error: %v", i, err)
		}
	}
	if err := store.Set(ctx, packageID, "overflow", []byte("x")); err == nil {
		t.Fatal("Set exceeded the package quota")
	}
	// Overwriting a key in place does not count twice.
	if err := store.Set(ctx, packageID, strings.Repeat("k", 8)+"a", full); err != nil {
		t.Fatalf("overwrite at quota returned error: %v", err)
	}
}

// kvCompareContract runs the storage.kv@1 compare-and-set and delete rules
// against one store; the memory store and PostgreSQL must agree.
func kvCompareContract(t *testing.T, ctx context.Context, store KVStore, packageID string) {
	t.Helper()
	bytesOf := func(s string) *[]byte { b := []byte(s); return &b }
	swapped, err := store.CompareAndSet(ctx, packageID, "lock", nil, []byte("a"))
	if err != nil || !swapped {
		t.Fatalf("create with nil expected = %v %v", swapped, err)
	}
	if swapped, err = store.CompareAndSet(ctx, packageID, "lock", nil, []byte("b")); err != nil || swapped {
		t.Fatalf("nil expected on an existing key = %v %v", swapped, err)
	}
	if swapped, err = store.CompareAndSet(ctx, packageID, "lock", bytesOf("x"), []byte("b")); err != nil || swapped {
		t.Fatalf("wrong expected = %v %v", swapped, err)
	}
	if swapped, err = store.CompareAndSet(ctx, packageID, "lock", bytesOf("a"), []byte("b")); err != nil || !swapped {
		t.Fatalf("matching expected = %v %v", swapped, err)
	}
	if value, err := store.Get(ctx, packageID, "lock"); err != nil || string(value) != "b" {
		t.Fatalf("after swap = %q %v", value, err)
	}
	// An empty expected value matches an empty stored value, not a missing key.
	if swapped, err = store.CompareAndSet(ctx, packageID, "empty", bytesOf(""), []byte("x")); err != nil || swapped {
		t.Fatalf("empty expected on a missing key = %v %v", swapped, err)
	}
	if err := store.Set(ctx, packageID, "empty", []byte{}); err != nil {
		t.Fatal(err)
	}
	if swapped, err = store.CompareAndSet(ctx, packageID, "empty", bytesOf(""), []byte("x")); err != nil || !swapped {
		t.Fatalf("empty expected on an empty value = %v %v", swapped, err)
	}
	if _, err := store.CompareAndSet(ctx, packageID, "", nil, []byte("x")); !errors.Is(err, kvstore.ErrInvalidKey) {
		t.Fatalf("empty key = %v", err)
	}
	over := make([]byte, MaxKVValueBytes+1)
	if _, err := store.CompareAndSet(ctx, packageID, "lock", &over, []byte("x")); !errors.Is(err, kvstore.ErrValueTooLarge) {
		t.Fatalf("oversized expected = %v", err)
	}
	deleted, err := store.Delete(ctx, packageID, "lock")
	if err != nil || !deleted {
		t.Fatalf("delete = %v %v", deleted, err)
	}
	if deleted, err = store.Delete(ctx, packageID, "lock"); err != nil || deleted {
		t.Fatalf("second delete = %v %v", deleted, err)
	}
	if _, err := store.Get(ctx, packageID, "lock"); !errors.Is(err, ErrKVNotFound) {
		t.Fatalf("deleted key = %v", err)
	}
	if _, err := store.Delete(ctx, packageID, strings.Repeat("k", MaxKVKeyBytes+1)); !errors.Is(err, kvstore.ErrInvalidKey) {
		t.Fatalf("oversized delete key = %v", err)
	}
	// Compare-and-set keeps the quota.
	if _, err := store.Delete(ctx, packageID, "empty"); err != nil {
		t.Fatal(err)
	}
	full := make([]byte, MaxKVValueBytes)
	for i := 0; i < MaxKVPackageBytes/MaxKVValueBytes; i++ {
		if err := store.Set(ctx, packageID, "fill"+string(rune('a'+i)), full); err != nil {
			t.Fatalf("fill %d: %v", i, err)
		}
	}
	if _, err := store.CompareAndSet(ctx, packageID, "overflow", nil, []byte("x")); !errors.Is(err, kvstore.ErrQuotaExceeded) {
		t.Fatalf("compare-and-set past the quota = %v", err)
	}
}

func TestMemoryKVCompareAndDelete(t *testing.T) {
	kvCompareContract(t, context.Background(), NewMemoryKV(), "acme.memory")
}

func TestPostgresKVCompareAndDelete(t *testing.T) {
	pool := kvPool(t)
	ctx := context.Background()
	kvSeedOrg(t, pool)
	store := NewPostgresKV(pool)
	const packageID = "acme.compare"
	t.Cleanup(func() { store.RemovePackage(ctx, packageID) }) //nolint:errcheck
	kvCompareContract(t, ctx, store, packageID)
}

func TestPostgresKVCompareAndDeleteKeepTheActivationFence(t *testing.T) {
	pool := kvPool(t)
	ctx := context.Background()
	const id = "acme.kv-compare-epochs"
	epoch, storage, digest := seedRealtimePackage(t, pool, id)
	store := NewPostgresKV(pool)
	guest := func(epoch, storage uuid.UUID) context.Context {
		return context.WithValue(ctx, invocationKey{}, &invocation{packageID: id, executionEpoch: epoch, storageEpoch: storage, digest: digest})
	}
	old := guest(epoch, storage)
	if swapped, err := store.CompareAndSet(old, id, "cursor", nil, []byte("one")); err != nil || !swapped {
		t.Fatalf("create = %v %v", swapped, err)
	}
	// The legacy kv_get import reads what compare-and-set wrote.
	if value, err := store.Get(old, id, "cursor"); err != nil || string(value) != "one" {
		t.Fatalf("legacy read = %q %v", value, err)
	}
	updated := uuid.New()
	if _, err := pool.Exec(ctx, `UPDATE installed_packages SET execution_epoch=$2 WHERE package_id=$1`, id, updated); err != nil {
		t.Fatal(err)
	}
	expected := []byte("one")
	if _, err := store.CompareAndSet(old, id, "cursor", &expected, []byte("stale")); !errors.Is(err, execution.ErrChanged) {
		t.Fatalf("stale compare-and-set = %v", err)
	}
	if _, err := store.Delete(old, id, "cursor"); !errors.Is(err, execution.ErrChanged) {
		t.Fatalf("stale delete = %v", err)
	}
	// A reinstall starts a new storage lifetime: the old value is not visible.
	newEpoch, newStorage := uuid.New(), uuid.New()
	if _, err := pool.Exec(ctx, `UPDATE installed_packages SET execution_epoch=$2,storage_epoch=$3 WHERE package_id=$1`, id, newEpoch, newStorage); err != nil {
		t.Fatal(err)
	}
	reinstalled := guest(newEpoch, newStorage)
	if swapped, err := store.CompareAndSet(reinstalled, id, "cursor", &expected, []byte("x")); err != nil || swapped {
		t.Fatalf("reinstall saw old value: %v %v", swapped, err)
	}
	if deleted, err := store.Delete(reinstalled, id, "cursor"); err != nil || deleted {
		t.Fatalf("reinstall deleted old value: %v %v", deleted, err)
	}
	t.Cleanup(func() { store.RemovePackage(ctx, id) }) //nolint:errcheck
}

// storage.kv@1 of a package runs within one pool connection. PostgresKV
// takes the lifecycle fence in its own transaction, so the dispatcher
// must not hold another connection for the same fence.
func TestPackageStorageServiceNeedsOneConnection(t *testing.T) {
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL is not set")
	}
	seedPool := kvPool(t)
	const id = "acme.kv-one-connection"
	epoch, storage, digest := seedRealtimePackage(t, seedPool, id)
	config, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	config.MaxConns = 1
	pool, err := pgxpool.NewWithConfig(context.Background(), config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	store := NewPostgresKV(pool)
	t.Cleanup(func() { store.RemovePackage(context.Background(), id) }) //nolint:errcheck
	dispatcher := services.NewDispatcher(services.Dependencies{DB: pool, PackageKV: store})
	call := func(epoch uuid.UUID, operation, input string) (any, *services.Denial, *services.CallError) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		ctx = context.WithValue(ctx, invocationKey{}, &invocation{packageID: id, executionEpoch: epoch, storageEpoch: storage, digest: digest})
		return dispatcher.Call(ctx, services.Call{PackageID: id, PackageDigest: digest, ExecutionEpoch: epoch, Context: services.ContextBackground,
			Grants: []packagemanifest.ServiceGrant{{ID: "storage.kv", Version: 1}}, Operation: operation, Input: json.RawMessage(input)})
	}
	if _, denial, failure := call(epoch, "storage.kv@1/set", `{"key":"cursor","value":"MQ=="}`); denial != nil || failure != nil {
		t.Fatalf("set = %+v %+v", denial, failure)
	}
	if _, denial, failure := call(epoch, "storage.kv@1/compareAndSet", `{"key":"cursor","expected":"MQ==","value":"Mg=="}`); denial != nil || failure != nil {
		t.Fatalf("compareAndSet = %+v %+v", denial, failure)
	}
	data, denial, failure := call(epoch, "storage.kv@1/get", `{"key":"cursor"}`)
	if denial != nil || failure != nil {
		t.Fatalf("get = %+v %+v", denial, failure)
	}
	if got := data.(map[string][]byte)["value"]; string(got) != "2" {
		t.Fatalf("get = %q", got)
	}
	// The fence still applies: a call from a replaced activation is denied.
	if _, denial, _ := call(uuid.New(), "storage.kv@1/set", `{"key":"cursor","value":"Mw=="}`); denial == nil {
		t.Fatal("a stale activation wrote")
	}
}
