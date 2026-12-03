package httpapi

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestStorageMeasurementDoesNotCacheCanceledScan(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "file"), []byte("test"), 0o600); err != nil {
		t.Fatal(err)
	}
	var cache storageCache
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	cache.measure(ctx, StorageRoots{Media: root})
	if !cache.measuredAt.IsZero() {
		t.Fatal("canceled measurement populated cache")
	}
	categories, _ := cache.measure(context.Background(), StorageRoots{Media: root})
	if len(categories) != 1 || categories[0].Status != "measured" || categories[0].Bytes != 4 {
		t.Fatalf("measurement: %+v", categories)
	}
}
