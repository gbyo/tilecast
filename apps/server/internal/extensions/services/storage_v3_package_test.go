package services

import (
	"context"
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/extensions/kvstore"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

// storage.kv@1 for packages: the dispatcher binds the package identity of
// the call to the package store. No input names the namespace.

type recordingPackageKV struct {
	packages []string
	values   map[string][]byte
}

func (r *recordingPackageKV) Get(_ context.Context, packageID, key string) ([]byte, error) {
	r.packages = append(r.packages, packageID)
	value, ok := r.values[packageID+"/"+key]
	if !ok {
		return nil, kvstore.ErrNotFound
	}
	return value, nil
}

func (r *recordingPackageKV) Set(_ context.Context, packageID, key string, value []byte) error {
	r.packages = append(r.packages, packageID)
	r.values[packageID+"/"+key] = value
	return nil
}

func (r *recordingPackageKV) CompareAndSet(ctx context.Context, packageID, key string, expected *[]byte, value []byte) (bool, error) {
	current, err := r.Get(ctx, packageID, key)
	if !kvstore.Matches(err == nil, current, expected) {
		return false, nil
	}
	return true, r.Set(ctx, packageID, key, value)
}

func (r *recordingPackageKV) Delete(_ context.Context, packageID, key string) (bool, error) {
	r.packages = append(r.packages, packageID)
	_, ok := r.values[packageID+"/"+key]
	delete(r.values, packageID+"/"+key)
	return ok, nil
}

func packageKVCall(dispatcher *Dispatcher, grants []packagemanifest.ServiceGrant, operation, input string) (any, *Denial, *CallError) {
	return dispatcher.Call(context.Background(), Call{PackageID: "acme.storage", Context: ContextBackground,
		Grants: grants, Operation: operation, Input: []byte(input)})
}

func TestPackageKVUsesThePackageNamespace(t *testing.T) {
	store := &recordingPackageKV{values: map[string][]byte{}}
	dispatcher := NewDispatcher(Dependencies{PackageKV: store})
	grants := []packagemanifest.ServiceGrant{{ID: "storage.kv", Version: 1}}

	if _, denial, _ := packageKVCall(dispatcher, nil, "storage.kv@1/get", `{"key":"a"}`); denial == nil || denial.Kind != DenialMissingGrant {
		t.Fatalf("ungranted call: %+v", denial)
	}
	if _, _, failure := packageKVCall(dispatcher, grants, "storage.kv@1/set", `{"key":"a","value":"aGk="}`); failure != nil {
		t.Fatal(failure)
	}
	data, _, failure := packageKVCall(dispatcher, grants, "storage.kv@1/get", `{"key":"a"}`)
	if failure != nil || string(data.(map[string][]byte)["value"]) != "hi" {
		t.Fatalf("get = %v %+v", data, failure)
	}
	data, _, _ = packageKVCall(dispatcher, grants, "storage.kv@1/compareAndSet", `{"key":"a","expected":"aGk=","value":"Ynll"}`)
	if data.(map[string]bool)["swapped"] != true {
		t.Fatalf("compareAndSet = %v", data)
	}
	data, _, _ = packageKVCall(dispatcher, grants, "storage.kv@1/delete", `{"key":"a"}`)
	if data.(map[string]bool)["deleted"] != true {
		t.Fatalf("delete = %v", data)
	}
	if _, _, failure := packageKVCall(dispatcher, grants, "storage.kv@1/get", `{"key":"a","package":"acme.other"}`); failure == nil || failure.Code != ErrCodeInvalidInput {
		t.Fatalf("an input that names a namespace = %+v", failure)
	}
	for _, id := range store.packages {
		if id != "acme.storage" {
			t.Fatalf("namespace %q, want the calling package", id)
		}
	}
	if _, _, failure := packageKVCall(NewDispatcher(Dependencies{}), grants, "storage.kv@1/get", `{"key":"a"}`); failure == nil || failure.Code != ErrCodeUnavailable {
		t.Fatalf("no package store = %+v", failure)
	}
}
