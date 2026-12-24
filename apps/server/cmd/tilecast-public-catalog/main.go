// Command tilecast-public-catalog writes what the public website shows about
// each Marketplace package: what it adds, what it may do, and its artwork.
//
// It reads marketplace/catalog.json and resolves every listing with the code
// a Tilecast server uses to install one: release provenance, the pinned OCI
// digest, the package manifest, and each nested definition are all verified.
// It fetches artwork under the server's artwork rules. It runs no package
// code and reads no installation.
//
//	tilecast-public-catalog -catalog ../../marketplace/catalog.json \
//	    -out ../docs/src/catalog/marketplace
//
// A package it cannot verify keeps the entry the output already holds for the
// same digest, and otherwise gets none; the website then shows the listing
// alone. A missing image is left out. Both are reported as warnings.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"time"

	"github.com/tilecast/tilecast/apps/server/internal/contentdefs"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/catalog"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/contributions"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/github"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/packages"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/pipeline"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/registry"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/trust"
	"github.com/tilecast/tilecast/apps/server/internal/media"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

const (
	formatVersion  = 1
	snapshotFile   = "packages.json"
	packageTimeout = 3 * time.Minute
)

// snapshot is the whole output document.
type snapshot struct {
	FormatVersion int                      `json:"formatVersion"`
	Packages      map[string]packageRecord `json:"packages"`
}

// packageRecord is one verified package. The website uses it only while its
// digest is the one the catalog lists.
type packageRecord struct {
	Digest        string                     `json:"digest"`
	Capabilities  *pipeline.CapabilityReview `json:"capabilities"`
	Contributions []contribution             `json:"contributions"`
	Widgets       []widget                   `json:"widgets"`
	Artwork       artwork                    `json:"artwork"`
}

type contribution struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
	Path string `json:"path"`
}

// widget is one Widget the package registers.
type widget struct {
	ID string `json:"id"`
	// Manifest is the Widget's own tilecast.widget.json.
	Manifest json.RawMessage `json:"manifest"`
	Preview  *preview        `json:"preview,omitempty"`
}

type preview struct {
	File   string `json:"file"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

// artwork names files in the package's output directory.
type artwork struct {
	Icon        *image  `json:"icon,omitempty"`
	Screenshots []image `json:"screenshots"`
}

// image is one saved picture. Source is the address the catalog listed for
// it, so a listing that changes its artwork stops using a saved one.
type image struct {
	Source string `json:"source"`
	File   string `json:"file"`
}

func main() {
	catalogPath := flag.String("catalog", "../../marketplace/catalog.json", "Marketplace catalog")
	out := flag.String("out", "../docs/src/catalog/marketplace", "output directory")
	flag.Parse()
	if err := run(context.Background(), *catalogPath, *out); err != nil {
		fmt.Fprintln(os.Stderr, "tilecast-public-catalog:", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, catalogPath, out string) error {
	raw, err := os.ReadFile(catalogPath)
	if err != nil {
		return err
	}
	document, err := catalog.ParseCatalog(raw)
	if err != nil {
		return err
	}
	resolver, err := newPackageResolver(document)
	if err != nil {
		return err
	}
	defer os.RemoveAll(resolver.root)
	return write(ctx, document, out, resolver.resolve, catalog.FetchArtwork, warn)
}

// resolvePackage answers one verified package.
type resolvePackage func(ctx context.Context, packageID string) (resolvedPackage, error)

// resolvedPackage is a verified package and the directory of its content.
type resolvedPackage struct {
	manifest      packagemanifest.Manifest
	contributions []packages.NestedContribution
	contentDir    string
}

func write(ctx context.Context, document catalog.Document, out string, resolve resolvePackage,
	fetch func(context.Context, string) (catalog.Artwork, error), report func(string, error)) error {
	previous := readSnapshot(filepath.Join(out, snapshotFile))
	if err := os.MkdirAll(out, 0o755); err != nil {
		return err
	}
	next := snapshot{FormatVersion: formatVersion, Packages: map[string]packageRecord{}}
	for _, listing := range document.Listings {
		one, cancel := context.WithTimeout(ctx, packageTimeout)
		record, files, err := buildRecord(one, listing, resolve, fetch, report)
		cancel()
		if err != nil {
			report(listing.PackageID, err)
			if kept, ok := previous.Packages[listing.PackageID]; ok && kept.Digest == listing.Digest {
				next.Packages[listing.PackageID] = kept
			}
			continue
		}
		dir := filepath.Join(out, listing.PackageID)
		if err := replaceFiles(dir, files); err != nil {
			return err
		}
		next.Packages[listing.PackageID] = record
	}
	// A delisted package leaves nothing behind.
	for id := range previous.Packages {
		if _, ok := next.Packages[id]; !ok && packagemanifest.ValidPackageID(id) {
			if err := os.RemoveAll(filepath.Join(out, id)); err != nil {
				return err
			}
		}
	}
	encoded, err := json.MarshalIndent(next, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(out, snapshotFile), append(encoded, '\n'), 0o644)
}

func buildRecord(ctx context.Context, listing catalog.Listing, resolve resolvePackage,
	fetch func(context.Context, string) (catalog.Artwork, error), report func(string, error)) (packageRecord, map[string][]byte, error) {
	resolved, err := resolve(ctx, listing.PackageID)
	if err != nil {
		return packageRecord{}, nil, err
	}
	capabilities, err := pipeline.ReviewCapabilities(resolved.manifest)
	if err != nil {
		return packageRecord{}, nil, err
	}
	files := map[string][]byte{}
	record := packageRecord{
		Digest: listing.Digest, Capabilities: capabilities,
		Contributions: []contribution{}, Widgets: []widget{}, Artwork: artwork{Screenshots: []image{}},
	}
	for _, item := range resolved.contributions {
		record.Contributions = append(record.Contributions, contribution{Kind: item.Kind, ID: item.ID, Path: item.Path})
		if item.Kind != packagemanifest.ContributionWidget {
			continue
		}
		dir := filepath.Join(resolved.contentDir, filepath.FromSlash(item.Path))
		one, err := readWidget(item, dir, files)
		if err != nil {
			return packageRecord{}, nil, err
		}
		record.Widgets = append(record.Widgets, one)
	}
	save := func(name, src string) *image {
		fetched, err := fetch(ctx, src)
		if err != nil {
			report(listing.PackageID, fmt.Errorf("%s: %w", src, err))
			return nil
		}
		file := name + extension(fetched.ContentType)
		files[file] = fetched.Body
		return &image{Source: src, File: file}
	}
	if listing.Icon != "" {
		record.Artwork.Icon = save("icon", listing.Icon)
	}
	for index, shot := range listing.Screenshots {
		if saved := save(fmt.Sprintf("screenshot-%d", index+1), shot.Src); saved != nil {
			record.Artwork.Screenshots = append(record.Artwork.Screenshots, *saved)
		}
	}
	return record, files, nil
}

func readWidget(item packages.NestedContribution, dir string, files map[string][]byte) (widget, error) {
	file, _ := packages.NestedManifestFile(item.Kind)
	raw, err := os.ReadFile(filepath.Join(dir, file))
	if err != nil {
		return widget{}, err
	}
	one := widget{ID: item.ID, Manifest: raw}
	picture, err := packages.ReadWidgetGalleryImage(dir)
	switch {
	case errors.Is(err, fs.ErrNotExist):
	case err != nil:
		return widget{}, err
	default:
		name := fmt.Sprintf("widget-%s.webp", item.Digest[:12])
		files[name] = picture.Body
		one.Preview = &preview{File: name, Width: picture.Width, Height: picture.Height}
	}
	return one, nil
}

// extension names the file of a checked artwork content type.
func extension(contentType string) string {
	switch contentType {
	case "image/png":
		return ".png"
	case "image/jpeg":
		return ".jpg"
	case "image/gif":
		return ".gif"
	}
	return ".webp"
}

// replaceFiles makes dir hold exactly files.
func replaceFiles(dir string, files map[string][]byte) error {
	if err := os.RemoveAll(dir); err != nil {
		return err
	}
	if len(files) == 0 {
		return nil
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(dir, name), body, 0o644); err != nil {
			return err
		}
	}
	return nil
}

// readSnapshot answers the saved output, or an empty one when there is none
// this command can read.
func readSnapshot(path string) snapshot {
	var saved snapshot
	raw, err := os.ReadFile(path)
	if err != nil || json.Unmarshal(raw, &saved) != nil || saved.FormatVersion != formatVersion {
		return snapshot{}
	}
	return saved
}

func warn(packageID string, err error) {
	fmt.Fprintf(os.Stderr, "::warning::%s: %v\n", packageID, err)
}

// packageResolver verifies packages the way a server does before it installs
// one. It has no database, so it can resolve and review but never install.
type packageResolver struct {
	service *pipeline.Service
	root    string
}

func newPackageResolver(document catalog.Document) (*packageResolver, error) {
	client, err := github.NewClient("", os.Getenv("GH_TOKEN"))
	if err != nil {
		return nil, err
	}
	definitions, err := contentdefs.Load()
	if err != nil {
		return nil, err
	}
	root, err := os.MkdirTemp("", "tilecast-public-catalog-*")
	if err != nil {
		return nil, err
	}
	// The catalog already pins each release, and the website states the range
	// itself, so no running version takes part.
	service := pipeline.NewService(nil, nil, root, "",
		pipeline.WithGitHub(client),
		pipeline.WithRegistry(registry.NewRepository()),
		pipeline.WithAttestations(trust.NewAttestationVerifier()),
		pipeline.WithCatalog(documentCatalog(document)))
	service.SetContributions(contributions.NewService(nil, nil, definitions, contentdefs.NewProvider(definitions),
		service.ContentDir, media.RegisteredDataSourceAdapter, media.ValidateContentAdapters,
		contributions.WithVerifiedPluginFiles(service.PluginFile)))
	return &packageResolver{service: service, root: root}, nil
}

func (r *packageResolver) resolve(ctx context.Context, packageID string) (resolvedPackage, error) {
	resolution, err := r.service.ResolveMarketplace(ctx, packageID)
	if err != nil {
		return resolvedPackage{}, err
	}
	contentDir, err := r.service.ContentDir(ctx, resolution.RegistryRef, resolution.Digest)
	if err != nil {
		return resolvedPackage{}, err
	}
	layoutDir := filepath.Join(filepath.Dir(contentDir), "layout")
	verified, err := packages.VerifyLayout(layoutDir)
	if err != nil {
		return resolvedPackage{}, err
	}
	if !reflect.DeepEqual(verified.Manifest, resolution.Manifest) {
		return resolvedPackage{}, pipeline.ErrCrossCheck
	}
	nested, err := packages.ReadVerifiedContributions(ctx, layoutDir, contentDir, verified)
	if err != nil {
		return resolvedPackage{}, err
	}
	return resolvedPackage{manifest: resolution.Manifest, contributions: nested, contentDir: contentDir}, nil
}

// documentCatalog is the Marketplace as one document.
type documentCatalog catalog.Document

func (d documentCatalog) ListingFor(_ context.Context, packageID string) (catalog.Listing, catalog.Cached, error) {
	for _, listing := range d.Listings {
		if listing.PackageID == packageID {
			return listing, catalog.Cached{}, nil
		}
	}
	return catalog.Listing{}, catalog.Cached{}, fmt.Errorf("%s is not listed", packageID)
}

func (documentCatalog) Refresh(context.Context) error { return nil }
