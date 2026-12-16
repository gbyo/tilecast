package layout

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The Hello Services sample has a runtime and a contribution directory.
const sample = "../../../package-samples/hello-services"

func TestPackIsReproducible(t *testing.T) {
	first, second := t.TempDir(), t.TempDir()
	digest, manifest, err := Pack(sample, first)
	if err != nil {
		t.Fatal(err)
	}
	again, _, err := Pack(sample, second)
	if err != nil {
		t.Fatal(err)
	}
	if digest != again || !strings.HasPrefix(digest, "sha256:") {
		t.Fatalf("digests %s and %s", digest, again)
	}
	if manifest.PackageID != "example.hello-services" {
		t.Fatalf("manifest %+v", manifest)
	}
	index, err := os.ReadFile(filepath.Join(first, "index.json"))
	if err != nil || !bytes.Contains(index, []byte(`"org.opencontainers.image.ref.name":"package"`)) {
		t.Fatalf("index %s %v", index, err)
	}
}

func TestFilesNamesTheRuntimeAndContributionFiles(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join(sample, ManifestFile))
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, ManifestFile), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, _, err := Pack(dir, t.TempDir()); err == nil {
		t.Fatal("packed a package whose files are missing")
	}
	for _, name := range []string{"runtime/hello_services.wasm", "data-sources/census/tilecast.datasource.json"} {
		data, err := os.ReadFile(filepath.Join(sample, name))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Join(dir, filepath.Dir(name)), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, name), data, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	// Files outside the manifest's paths stay out of the archive, and file
	// modes do not change the digest.
	if err := os.WriteFile(filepath.Join(dir, "notes.txt"), []byte("draft"), 0o644); err != nil {
		t.Fatal(err)
	}
	digest, _, err := Pack(dir, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	want, _, err := Pack(sample, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if digest != want {
		t.Fatalf("digest %s, want %s", digest, want)
	}
	if err := os.Symlink("../outside", filepath.Join(dir, "data-sources", "census", "link")); err != nil {
		t.Fatal(err)
	}
	if _, _, err := Pack(dir, t.TempDir()); err == nil || !strings.Contains(err.Error(), "not a regular file") {
		t.Fatalf("packed a link: %v", err)
	}
}

func TestInsideRefusesPathsThatLeaveThePackage(t *testing.T) {
	for _, name := range []string{"", "..", "../x", "/abs", "a/../../x", `a\b`, "."} {
		if _, err := inside(name); err == nil {
			t.Errorf("%q accepted", name)
		}
	}
	if clean, err := inside("./runtime/x.wasm"); err != nil || clean != "runtime/x.wasm" {
		t.Fatalf("%q %v", clean, err)
	}
}

func TestCleanKeepsUnrelatedFiles(t *testing.T) {
	out := t.TempDir()
	if err := os.WriteFile(filepath.Join(out, "keep.txt"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := Clean(out); err == nil {
		t.Fatal("cleaned a directory with other files")
	}
	fresh := filepath.Join(t.TempDir(), "oci")
	if _, _, err := Pack(sample, fresh); err != nil {
		t.Fatal(err)
	}
	if err := Clean(fresh); err != nil {
		t.Fatal(err)
	}
	if entries, _ := os.ReadDir(fresh); len(entries) != 0 {
		t.Fatalf("left %v", entries)
	}
}

func TestPackRefusesALinkedParentDirectory(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join(sample, ManifestFile))
	if err != nil {
		t.Fatal(err)
	}
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "secret.txt"), []byte("not part of the package"), 0o644); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, ManifestFile), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(sample, "runtime/hello_services.wasm"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "runtime"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "runtime/hello_services.wasm"), data, 0o644); err != nil {
		t.Fatal(err)
	}
	// The contribution directory is a real path whose parent is a link to a
	// directory outside the package.
	if err := os.Symlink(outside, filepath.Join(dir, "data-sources")); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(outside, "census"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(outside, "census", "tilecast.datasource.json"), []byte("{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, _, err := Pack(dir, t.TempDir()); err == nil || !strings.Contains(err.Error(), "link") {
		t.Fatalf("packed files through a linked parent: %v", err)
	}
	if _, err := Content(dir, []string{"data-sources/census/tilecast.datasource.json"}); err == nil {
		t.Fatal("Content read a file through a linked parent")
	}
}

func TestEntryPathBoundsMatchExtraction(t *testing.T) {
	for _, name := range []string{
		strings.Repeat("a/", MaxEntryPathDepth-1) + "b",
		strings.Repeat("a", MaxEntryPathBytes),
	} {
		if err := ValidateEntryPathBounds(name); err != nil {
			t.Fatalf("boundary rejected: %v", err)
		}
	}
	for _, name := range []string{
		strings.Repeat("a/", MaxEntryPathDepth) + "b",
		strings.Repeat("a", MaxEntryPathBytes+1),
	} {
		if err := ValidateEntryPathBounds(name); err == nil {
			t.Fatal("over-limit path accepted")
		}
		if _, err := Content(t.TempDir(), []string{name}); err == nil || !strings.Contains(err.Error(), "package content:") {
			t.Fatalf("Content did not reject path bounds: %v", err)
		}
	}
}
