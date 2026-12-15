package wasm

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/installer"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/packages"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/services"
	"github.com/tilecast/tilecast/apps/server/internal/plugins"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
	"github.com/tilecast/tilecast/packages/plugin-sdk/go/plugintest/samplestate"
)

// Installed parity for storage.kv@1. The Shared Storage package carries
// one sequence. Its shared steps run here for a bundled plugin and inside
// the installed guest for a package; both must give the expected answer
// byte for byte. The package steps prove that storage.kv@1 and the legacy
// kv_get and kv_set imports share one namespace.

type storageStep struct {
	Name      string          `json:"name"`
	Operation string          `json:"operation"`
	Input     json.RawMessage `json:"input"`
	Expect    json.RawMessage `json:"expect"`
	Import    string          `json:"import"`
	Client    string          `json:"client"`
	Key       string          `json:"key"`
	Text      *string         `json:"text"`
	Bytes     int             `json:"bytes"`
}

type storageSequence struct {
	Shared  []storageStep `json:"shared"`
	Package []storageStep `json:"package"`
}

func sharedStorageDir(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot locate the test file")
	}
	return filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "..", "packages", "package-samples", "shared-storage")
}

// layoutOf packs the package directory as an OCI layout: the manifest as
// the config, and the runtime module and the contribution directories as
// the content layer.
func layoutOf(t *testing.T, dir string, manifest packagemanifest.Manifest) string {
	t.Helper()
	files := []string{filepath.Clean(manifest.Runtime.Module)}
	for _, contribution := range manifest.Contributions {
		err := filepath.WalkDir(filepath.Join(dir, filepath.FromSlash(contribution.Path)), func(path string, entry os.DirEntry, err error) error {
			if err != nil || entry.IsDir() {
				return err
			}
			relative, err := filepath.Rel(dir, path)
			files = append(files, relative)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	var content bytes.Buffer
	zipped := gzip.NewWriter(&content)
	archive := tar.NewWriter(zipped)
	for _, name := range files {
		data, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		if err := archive.WriteHeader(&tar.Header{Name: filepath.ToSlash(name), Mode: 0o644, Size: int64(len(data)), Typeflag: tar.TypeReg}); err != nil {
			t.Fatal(err)
		}
		if _, err := archive.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	if err := zipped.Close(); err != nil {
		t.Fatal(err)
	}
	config, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	layout := t.TempDir()
	if _, err := packages.WriteLayout(layout, config, content.Bytes()); err != nil {
		t.Fatal(err)
	}
	return layout
}

func TestSharedStoragePackageMatchesBundledPlugins(t *testing.T) {
	pool := kvPool(t)
	ctx := context.Background()
	dir := sharedStorageDir(t)
	rawManifest, err := os.ReadFile(filepath.Join(dir, "tilecast.package.json"))
	if err != nil {
		t.Fatal(err)
	}
	manifest, err := packagemanifest.Parse(rawManifest)
	if err != nil {
		t.Fatal(err)
	}
	rawSequence, err := os.ReadFile(filepath.Join(dir, "sequence.json"))
	if err != nil {
		t.Fatal(err)
	}
	var sequence storageSequence
	decoder := json.NewDecoder(bytes.NewReader(rawSequence))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&sequence); err != nil {
		t.Fatal(err)
	}
	if len(sequence.Shared) == 0 || len(sequence.Package) == 0 {
		t.Fatal("the sequence needs shared and package steps")
	}

	if _, err := pool.Exec(ctx, `TRUNCATE organization_settings,users,plugin_kv,external_plugin_kv CASCADE`); err != nil {
		t.Fatal(err)
	}
	owner := uuid.New()
	if _, err := pool.Exec(ctx, `INSERT INTO organization_settings(singleton,organization_name,id) VALUES(TRUE,'Shared storage',$1)`, uuid.New()); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO users(id,name,username,password_hash,role) VALUES($1,'Owner','storage-owner','unused','owner')`, owner); err != nil {
		t.Fatal(err)
	}

	// The real install path: layout, verification, extraction, runtime
	// validation, and activation with the reviewed grants.
	layout := layoutOf(t, dir, manifest)
	verified, err := packages.VerifyLayout(layout)
	if err != nil {
		t.Fatal(err)
	}
	contentDir := filepath.Join(t.TempDir(), "content")
	if err := packages.ExtractContent(layout, verified, contentDir); err != nil {
		t.Fatal(err)
	}
	if err := ValidatePackageRuntime(contentDir, verified.Manifest); err != nil {
		t.Fatal(err)
	}
	nested, err := packages.ReadVerifiedContributions(ctx, layout, contentDir, verified)
	if err != nil {
		t.Fatal(err)
	}
	claims := make([]installer.Contribution, 0, len(nested))
	for _, item := range nested {
		claims = append(claims, installer.Contribution{Kind: item.Kind, ID: item.ID, Path: item.Path, Digest: item.Digest})
	}
	inst := installer.NewService(pool, "1.0.0", installer.WithUnsignedDevelopmentAllowed())
	installed, err := inst.Activate(ctx, installer.Activation{Manifest: verified.Manifest, Digest: verified.Digest, SourceKind: installer.SourceCustom,
		SourceReference: manifest.Repository, RegistryReference: manifest.Distribution.OCI, Trust: installer.TrustUnsignedDevelopment, InstalledBy: owner, Contributions: claims})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = inst.Remove(context.Background(), installed.PackageID, owner) })

	bundled := plugins.NewService(pool, nil, plugins.WithPlugins(samplestate.New()))
	store := NewPostgresKV(pool)
	dispatcher := services.NewDispatcher(services.Dependencies{DB: pool, Plugins: bundled, PackageKV: store})
	bundled.SetServiceCaller(dispatcher)
	if _, _, err := bundled.Install(ctx, samplestate.ID, owner); err != nil {
		t.Fatal(err)
	}

	for _, step := range sequence.Shared {
		data, denial, failure := dispatcher.Call(ctx, services.Call{PluginID: samplestate.ID, Context: services.ContextBackground,
			Grants: []packagemanifest.ServiceGrant{{ID: "storage.kv", Version: 1}}, Operation: step.Operation, Input: step.Input})
		if denial != nil {
			t.Fatalf("bundled %q denied: %+v", step.Name, denial)
		}
		var envelope []byte
		if failure != nil {
			envelope, err = services.MarshalFailure(failure)
		} else {
			envelope, err = services.MarshalSuccess(data)
		}
		if err != nil {
			t.Fatal(err)
		}
		if !sameJSON(t, envelope, step.Expect) {
			t.Fatalf("bundled %q answered %s, want %s", step.Name, envelope, step.Expect)
		}
	}

	service, err := NewService(ctx, inst, func(context.Context, string, string) (string, error) { return contentDir, nil }, store, nil,
		WithServiceCaller(dispatcher), WithVerifiedModuleReader(func(ctx context.Context, _, _, module string) ([]byte, error) {
			return packages.ReadVerifiedContentFile(ctx, layout, verified, module, 16<<20)
		}))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = service.Close(context.Background()) })
	status, err := service.InvokeJob(ctx, installed.PackageID, "conformance")
	if err != nil {
		t.Fatal(err)
	}
	if status != 0 {
		steps := append(append([]storageStep{}, sequence.Shared...), sequence.Package...)
		if index := int(status) - 100; index >= 0 && index < len(steps) {
			t.Fatalf("package step %q did not match", steps[index].Name)
		}
		t.Fatalf("conformance job answered %d", status)
	}

	// The two namespaces stay apart: the bundled plugin never sees the
	// package's keys, and the package's keys are its own rows.
	if _, err := bundled.KVGet(ctx, samplestate.ID, "cursor"); !errors.Is(err, ErrKVNotFound) {
		t.Fatalf("bundled namespace holds the package key: %v", err)
	}
	if value, err := store.Get(ctx, installed.PackageID, "cursor"); err != nil || string(value) != "42" {
		t.Fatalf("package namespace = %q %v", value, err)
	}
}

func sameJSON(t *testing.T, left, right []byte) bool {
	t.Helper()
	var a, b any
	if err := json.Unmarshal(left, &a); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(right, &b); err != nil {
		t.Fatal(err)
	}
	encodedA, _ := json.Marshal(a)
	encodedB, _ := json.Marshal(b)
	return bytes.Equal(encodedA, encodedB)
}
