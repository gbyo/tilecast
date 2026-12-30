package pipeline

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/extensions/catalog"
)

const pipelineURL = "https://github.com/acme/tilecast-athletics"

func TestVerifyRelease(t *testing.T) {
	f := newPipelineFixture(t)
	ctx := context.Background()
	f.github.releases = []string{"v2.4.1"}
	published, err := f.service.PublishedReleases(ctx, pipelineURL)
	if err != nil || len(published) != 1 || published[0].Tag != "v2.4.1" || published[0].PublishedAt.IsZero() {
		t.Fatalf("published = %+v, %v", published, err)
	}
	listing := f.catalogListing()
	verified, err := f.service.VerifyRelease(ctx, listing, published[0])
	if err != nil {
		t.Fatal(err)
	}
	if verified.Version != "2.4.1" || verified.Digest != f.digest || verified.OCI != f.oci ||
		verified.TilecastRange != pipelineRange || verified.ManifestAPI != 1 {
		t.Fatalf("release = %+v", verified)
	}

	signed := f.github.manifest
	for name, one := range map[string]struct {
		break_ func()
		own    bool
	}{
		"another package": {func() {
			f.github.manifest = strings.ReplaceAll(signed, pipelinePID, "acme.other")
		}, true},
		"no manifest":  {func() { f.github.noManifest = true }, true},
		"unsigned":     {func() { f.github.attestations = 0 }, true},
		"no artifact":  {func() { f.registry.tags = nil }, true},
		"GitHub fails": {func() { f.github.status = http.StatusBadGateway }, false},
	} {
		t.Run(name, func(t *testing.T) {
			f.github.manifest, f.github.noManifest, f.github.attestations, f.github.status = signed, false, 1, 0
			f.registry.tags = map[string]string{"v2.4.1": f.digest}
			one.break_()
			if _, err := f.service.VerifyRelease(ctx, listing, published[0]); err == nil || errors.Is(err, catalog.ErrReleaseUnavailable) != one.own {
				t.Fatalf("err = %v", err)
			}
		})
	}
}

func TestReadReleaseManifestKeepsNewerManifestVersions(t *testing.T) {
	newer := `{"apiVersion":9999,"packageId":"acme.board","packageVersion":"3.0.0","surprise":true,
		"tilecast":{"version":">=2.0.0"},"distribution":{"oci":"ghcr.io/acme/board"}}`
	manifest, err := readReleaseManifest([]byte(newer))
	if err != nil || manifest.PackageVersion != "3.0.0" || manifest.Tilecast.Version != ">=2.0.0" {
		t.Fatalf("manifest = %+v, %v", manifest, err)
	}
	for _, raw := range []string{
		`{`,
		strings.Replace(newer, "9999", "0", 1),
		strings.Replace(newer, "9999", "9999.5", 1),
		strings.Replace(newer, "9999", "1", 1),
		strings.Replace(newer, "3.0.0", "three", 1),
		strings.Replace(newer, ">=2.0.0", "soon", 1),
	} {
		if _, err := readReleaseManifest([]byte(raw)); !errors.Is(err, ErrManifestInvalid) {
			t.Errorf("%s: err = %v", raw, err)
		}
	}
}

func TestResolveCustomOffersAnEarlierReleaseThisServerCanRun(t *testing.T) {
	f := newPipelineFixture(t)
	ctx := context.Background()
	older := f.github.manifest
	olderDigest, olderLayout := f.digest, f.registry.layout
	f.rebuild(t, "3.0.0", "v3.0.0")
	// The registry holds both artifacts.
	blob := filepath.Join("blobs", "sha256", strings.TrimPrefix(olderDigest, "sha256:"))
	raw, err := os.ReadFile(filepath.Join(olderLayout, blob))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.registry.layout, blob), raw, 0o644); err != nil {
		t.Fatal(err)
	}
	f.registry.tags["v2.4.1"] = olderDigest
	f.github.releases = []string{"v3.0.0", "v2.4.1"}
	latest := strings.Replace(f.github.manifest, pipelineRange, ">=9.0.0", 1)
	for name, manifest := range map[string]string{
		"needs a newer Tilecast":  latest,
		"unknown manifest format": strings.Replace(latest, `"apiVersion": 1`, `"apiVersion": 9999`, 1),
	} {
		t.Run(name, func(t *testing.T) {
			f.github.manifests = map[string]string{"v3.0.0": manifest, "v2.4.1": older}
			resolution, err := f.service.ResolveCustom(ctx, pipelineURL)
			if err != nil {
				t.Fatal(err)
			}
			if resolution.ReleaseTag != "v2.4.1" || resolution.Digest != olderDigest || !resolution.Compatible {
				t.Fatalf("resolution = %+v", resolution)
			}
		})
	}
	// With nothing older to offer, the latest release says what it needs.
	f.github.manifests = map[string]string{"v3.0.0": latest}
	f.github.releases = []string{"v3.0.0"}
	resolution, err := f.service.ResolveCustom(ctx, pipelineURL)
	if err != nil || resolution.ReleaseTag != "v3.0.0" || resolution.Compatible {
		t.Fatalf("resolution = %+v, %v", resolution, err)
	}
}
