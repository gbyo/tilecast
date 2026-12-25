package pipeline

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"

	"github.com/tilecast/tilecast/apps/server/internal/extensions/catalog"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/github"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

var _ catalog.ReleaseSource = (*Service)(nil)

// PublishedReleases lists the published releases of a listed repository.
func (s *Service) PublishedReleases(ctx context.Context, repository string) ([]catalog.PublishedRelease, error) {
	repo, err := github.ParseRepositoryURL(repository)
	if err != nil {
		return nil, ErrNotGitHub
	}
	releases, err := s.github.Releases(ctx, repo)
	if err != nil {
		return nil, mapGitHubError(err)
	}
	out := make([]catalog.PublishedRelease, 0, len(releases))
	for _, release := range releases {
		out = append(out, catalog.PublishedRelease{Tag: release.Tag, PublishedAt: release.PublishedAt})
	}
	return out, nil
}

// VerifyRelease verifies the package of one release for the Marketplace: its
// manifest names the listed package, its artifact is published, and its
// provenance names the listed repository. It installs and pulls nothing.
func (s *Service) VerifyRelease(ctx context.Context, listing catalog.Listing, release catalog.PublishedRelease) (catalog.Release, error) {
	verified, err := s.verifyRelease(ctx, listing, release)
	for _, own := range []error{ErrNoManifest, ErrManifestInvalid, ErrTagUnusable, ErrNoPublishedPackage, ErrPackageUnsigned} {
		if errors.Is(err, own) {
			return catalog.Release{}, fmt.Errorf("%w: %w", catalog.ErrReleaseUnavailable, err)
		}
	}
	return verified, err
}

func (s *Service) verifyRelease(ctx context.Context, listing catalog.Listing, release catalog.PublishedRelease) (catalog.Release, error) {
	repo, err := github.ParseRepositoryURL(listing.Repository)
	if err != nil {
		return catalog.Release{}, ErrNotGitHub
	}
	raw, err := s.github.Manifest(ctx, repo, release.Tag)
	if err != nil {
		return catalog.Release{}, mapGitHubError(err)
	}
	manifest, err := readReleaseManifest(raw)
	if err != nil {
		return catalog.Release{}, err
	}
	if manifest.PackageID != listing.PackageID {
		return catalog.Release{}, fmt.Errorf("%w: it names %q", ErrManifestInvalid, manifest.PackageID)
	}
	digest, err := s.registry.Resolve(ctx, manifest.Distribution.OCI, release.Tag)
	if err != nil {
		return catalog.Release{}, mapRegistryError(manifest.Distribution.OCI, release.Tag, err)
	}
	if _, _, err := s.provenance(ctx, repo, digest); err != nil {
		return catalog.Release{}, err
	}
	return catalog.Release{
		Version: manifest.PackageVersion, Tag: release.Tag, ManifestAPI: int(manifest.APIVersion),
		TilecastRange: manifest.Tilecast.Version, OCI: manifest.Distribution.OCI,
		Digest: digest, PublishedAt: release.PublishedAt,
	}, nil
}

// releaseManifest is the part of a package manifest every version has.
type releaseManifest struct {
	APIVersion     float64                        `json:"apiVersion"`
	PackageID      string                         `json:"packageId"`
	PackageVersion string                         `json:"packageVersion"`
	Tilecast       packagemanifest.TilecastCompat `json:"tilecast"`
	Distribution   packagemanifest.Distribution   `json:"distribution"`
}

// readReleaseManifest reads what the history needs. A manifest version this
// server does not know still belongs in the history, as a release that needs a
// newer Tilecast, so only its shared fields are checked.
func readReleaseManifest(raw json.RawMessage) (releaseManifest, error) {
	var manifest releaseManifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return releaseManifest{}, fmt.Errorf("%w: %v", ErrManifestInvalid, err)
	}
	if slices.Contains(packagemanifest.SupportedAPIVersions, int(manifest.APIVersion)) {
		if _, err := packagemanifest.Parse(raw); err != nil {
			return releaseManifest{}, fmt.Errorf("%w: %v", ErrManifestInvalid, err)
		}
		return manifest, nil
	}
	// JSON has no integer type, so 7 and 7.0 are the same version.
	if manifest.APIVersion <= packagemanifest.APIVersion || manifest.APIVersion != math.Trunc(manifest.APIVersion) ||
		!packagemanifest.ValidSemVer(manifest.PackageVersion) ||
		!packagemanifest.ValidTilecastRange(manifest.Tilecast.Version) ||
		!packagemanifest.ValidOCIReference(manifest.Distribution.OCI) {
		return releaseManifest{}, ErrManifestInvalid
	}
	return manifest, nil
}
