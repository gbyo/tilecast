package packages

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/tilecast/tilecast/packages/package-sdk/go/layout"
)

// The package SDK's packing tool is what publishers run. Every sample and
// the starter template it packs must pass the Server's verifier,
// extraction, and contribution reader unchanged.
func TestSDKPackedPackagesVerify(t *testing.T) {
	root := filepath.Join("..", "..", "..", "..", "..", "packages")
	dirs := []string{filepath.Join(root, "package-template")}
	samples, err := os.ReadDir(filepath.Join(root, "package-samples"))
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range samples {
		if entry.IsDir() {
			dirs = append(dirs, filepath.Join(root, "package-samples", entry.Name()))
		}
	}
	for _, dir := range dirs {
		t.Run(filepath.Base(dir), func(t *testing.T) {
			out := t.TempDir()
			digest, manifest, err := layout.Pack(dir, out)
			if err != nil {
				t.Fatal(err)
			}
			verified, err := VerifyLayout(out)
			if err != nil {
				t.Fatal(err)
			}
			if verified.Digest != digest || verified.Manifest.PackageID != manifest.PackageID {
				t.Fatalf("verified %s %s, packed %s %s", verified.Digest, verified.Manifest.PackageID, digest, manifest.PackageID)
			}
			content := filepath.Join(t.TempDir(), "content")
			if err := ExtractContent(out, verified, content); err != nil {
				t.Fatal(err)
			}
			nested, err := ReadVerifiedContributions(context.Background(), out, content, verified)
			if err != nil {
				t.Fatal(err)
			}
			if len(nested) != len(manifest.Contributions) {
				t.Fatalf("%d nested contributions, manifest lists %d", len(nested), len(manifest.Contributions))
			}
		})
	}
}
