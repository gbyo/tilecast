package pipeline

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/tilecast/tilecast/apps/server/internal/extensions/installer"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/packages"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

// WidgetBundle is one installed Widget contribution's verified player
// bundle: the activated package digest, the bundle hash and size the
// manifest claims, and the file to serve. The bytes come from the
// digest-pinned retained layout, which ContentDir re-verifies before
// every use; the hash below then covers exactly what the Player
// downloads.
type WidgetBundle struct {
	PackageID string
	NestedID  string
	Digest    string
	SHA256Hex string
	Size      int64
	Path      string
}

// WidgetBundle resolves the player bundle of one installed Widget
// contribution. Unknown packages, non-Widget contributions, and missing
// or oversized bundles answer installer.ErrNotFound: Players must never
// distinguish "no such package" from "no such bundle".
func (s *Service) WidgetBundle(ctx context.Context, packageID, nestedID string) (WidgetBundle, error) {
	installed, contentDir, dir, err := s.widgetContribution(ctx, packageID, nestedID)
	if err != nil {
		return WidgetBundle{}, err
	}
	joined := filepath.Join(contentDir, dir, packages.WidgetPayloadRel)
	rel, err := filepath.Rel(contentDir, joined)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return WidgetBundle{}, installer.ErrNotFound
	}
	info, err := os.Stat(joined)
	if err != nil || !info.Mode().IsRegular() {
		return WidgetBundle{}, installer.ErrNotFound
	}
	if info.Size() == 0 || info.Size() > packages.MaxWidgetPayloadBytes {
		return WidgetBundle{}, installer.ErrNotFound
	}
	raw, err := os.ReadFile(joined)
	if err != nil {
		return WidgetBundle{}, installer.ErrNotFound
	}
	if int64(len(raw)) != info.Size() {
		return WidgetBundle{}, fmt.Errorf("bundle changed during read: %w", ErrArtifactInvalid)
	}
	sum := sha256.Sum256(raw)
	return WidgetBundle{
		PackageID: packageID, NestedID: nestedID,
		Digest: installed.Digest, SHA256Hex: hex.EncodeToString(sum[:]),
		Size: info.Size(), Path: joined,
	}, nil
}

// WidgetGalleryImage resolves the gallery image of one installed Widget
// contribution. Unknown packages, non-Widget contributions, and missing or
// unusable images answer installer.ErrNotFound.
func (s *Service) WidgetGalleryImage(ctx context.Context, packageID, nestedID string) (packages.WidgetGalleryImage, error) {
	_, contentDir, dir, err := s.widgetContribution(ctx, packageID, nestedID)
	if err != nil {
		return packages.WidgetGalleryImage{}, err
	}
	image, err := packages.ReadWidgetGalleryImage(filepath.Join(contentDir, dir))
	if err != nil {
		return packages.WidgetGalleryImage{}, installer.ErrNotFound
	}
	return image, nil
}

// widgetContribution finds one installed Widget contribution: its package,
// the package's verified content directory, and the contribution directory
// inside it.
func (s *Service) widgetContribution(ctx context.Context, packageID, nestedID string) (installer.InstalledPackage, string, string, error) {
	qualified := packageID + "." + nestedID
	installed, err := s.installer.Get(ctx, packageID)
	if err != nil {
		return installer.InstalledPackage{}, "", "", err
	}
	contributions, err := s.installer.Contributions(ctx, packageID)
	if err != nil {
		return installer.InstalledPackage{}, "", "", err
	}
	for _, contribution := range contributions {
		if contribution.Kind == packagemanifest.ContributionWidget && contribution.ID == qualified {
			contentDir, err := s.ContentDir(ctx, installed.RegistryReference, installed.Digest)
			return installed, contentDir, contribution.Path, err
		}
	}
	return installer.InstalledPackage{}, "", "", installer.ErrNotFound
}
