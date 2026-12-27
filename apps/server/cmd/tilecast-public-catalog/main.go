// Command tilecast-public-catalog writes what the public website shows about
// each Marketplace package: its releases, what it adds, what it may do, and
// its artwork.
//
// It reads marketplace/catalog.json and the GitHub releases of each listed
// repository, and picks the newest release that supports the current Stable
// version. A published server can offer an older one, because it selects with
// its own rules. It resolves
// that release with the code a Tilecast server uses to install one: release
// provenance, the OCI digest, the package manifest, and each nested definition are all verified.
// It fetches artwork under the server's artwork rules. It runs no package
// code and reads no installation.
//
//	tilecast-public-catalog -catalog ../../marketplace/catalog.json \
//	    -released ../docs/src/catalog/released.json \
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

// packageRecord is one verified package: the newest release that supports the
// current Stable version, and the history around it.
type packageRecord struct {
	// Repository is where the record came from. A listing that moved to
	// another repository does not use it.
	Repository    string                     `json:"repository"`
	Version       string                     `json:"version"`
	TilecastRange string                     `json:"tilecastRange"`
	Digest        string                     `json:"digest"`
	Releases      []release                  `json:"releases"`
	Capabilities  *pipeline.CapabilityReview `json:"capabilities"`
	Contributions []contribution             `json:"contributions"`
	Widgets       []widget                   `json:"widgets"`
	Artwork       artwork                    `json:"artwork"`
}

// release is one verified release. The digest is the one recorded when the
// release was first verified.
type release struct {
	Version       string    `json:"version"`
	Tag           string    `json:"tag"`
	PublishedAt   time.Time `json:"publishedAt"`
	TilecastRange string    `json:"tilecastRange"`
	ManifestAPI   int       `json:"manifestApi"`
	OCI           string    `json:"oci"`
	Digest        string    `json:"digest"`
	URL           string    `json:"url"`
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
	released := flag.String("released", "../docs/src/catalog/released.json", "snapshot that names the current Stable release")
	out := flag.String("out", "../docs/src/catalog/marketplace", "output directory")
	flag.Parse()
	if err := run(context.Background(), *catalogPath, *released, *out); err != nil {
		fmt.Fprintln(os.Stderr, "tilecast-public-catalog:", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, catalogPath, releasedPath, out string) error {
	raw, err := os.ReadFile(catalogPath)
	if err != nil {
		return err
	}
	document, err := catalog.ParseCatalog(raw)
	if err != nil {
		return err
	}
	var released struct {
		Stable string `json:"stable"`
	}
	if raw, err = os.ReadFile(releasedPath); err != nil {
		return err
	}
	if err := json.Unmarshal(raw, &released); err != nil {
		return err
	}
	if !packagemanifest.ValidSemVer(released.Stable) {
		return fmt.Errorf("%s names no Stable release", releasedPath)
	}
	resolver, err := newPackageResolver()
	if err != nil {
		return err
	}
	defer os.RemoveAll(resolver.root)
	document = offerReleases(ctx, document, readSnapshot(filepath.Join(out, snapshotFile)), released.Stable, resolver.service, warn)
	resolver.catalog.Document = document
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

// offerReleases reads what each listed repository published and names the
// release a server of this version offers. A release that an earlier run
// verified keeps its recorded digest. When a repository does not answer, its
// recorded history stands.
func offerReleases(ctx context.Context, document catalog.Document, previous snapshot, tilecast string,
	source catalog.ReleaseSource, report func(string, error)) catalog.Document {
	listings := make([]catalog.Listing, 0, len(document.Listings))
	for _, listing := range document.Listings {
		recorded := map[string]catalog.Release{}
		for _, one := range previous.Packages[listing.PackageID].Releases {
			// A listing that moved to another repository starts over.
			if one.URL != catalog.ReleaseURL(listing.Repository, one.Tag) {
				continue
			}
			recorded[one.Tag] = catalog.Release{
				Version: one.Version, Tag: one.Tag, ManifestAPI: one.ManifestAPI,
				TilecastRange: one.TilecastRange, OCI: one.OCI, Digest: one.Digest, PublishedAt: one.PublishedAt,
			}
		}
		history := []catalog.Release{}
		one, cancel := context.WithTimeout(ctx, packageTimeout)
		published, err := source.PublishedReleases(one, listing.Repository)
		if err != nil {
			report(listing.PackageID, err)
			for _, release := range recorded {
				history = append(history, release)
			}
		}
		for _, candidate := range published {
			if release, ok := recorded[candidate.Tag]; ok {
				history = append(history, release)
				continue
			}
			release, err := source.VerifyRelease(one, listing, candidate)
			if err != nil {
				report(listing.PackageID, fmt.Errorf("release %s: %w", candidate.Tag, err))
				continue
			}
			history = append(history, release)
		}
		cancel()
		listings = append(listings, catalog.Offer(listing, history, tilecast))
	}
	document.Listings = listings
	return document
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
			kept, ok := previous.Packages[listing.PackageID]
			// The artifact is the same, so what was read from it still holds.
			// The release history is this run's, so a withdrawn release does
			// not come back. An older record names no repository.
			if ok && kept.Digest == listing.Digest && (kept.Repository == "" || kept.Repository == listing.Repository) {
				kept.Repository, kept.Version, kept.TilecastRange = listing.Repository, listing.Version, listing.TilecastRange
				kept.Releases = releaseRecords(listing)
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
		Repository: listing.Repository, Version: listing.Version, TilecastRange: listing.TilecastRange,
		Digest: listing.Digest, Releases: releaseRecords(listing), Capabilities: capabilities,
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

func releaseRecords(listing catalog.Listing) []release {
	out := make([]release, 0, len(listing.Releases))
	for _, one := range listing.Releases {
		out = append(out, release{
			Version: one.Version, Tag: one.Tag, PublishedAt: one.PublishedAt,
			TilecastRange: one.TilecastRange, ManifestAPI: one.ManifestAPI, OCI: one.OCI, Digest: one.Digest,
			URL: catalog.ReleaseURL(listing.Repository, one.Tag),
		})
	}
	return out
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
	catalog *documentCatalog
	root    string
}

func newPackageResolver() (*packageResolver, error) {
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
	// The document names the release to resolve and the website states the
	// range itself, so no running version takes part.
	listings := &documentCatalog{}
	service := pipeline.NewService(nil, nil, root, "",
		pipeline.WithGitHub(client),
		pipeline.WithRegistry(registry.NewRepository()),
		pipeline.WithAttestations(trust.NewAttestationVerifier()),
		pipeline.WithCatalog(listings))
	service.SetContributions(contributions.NewService(nil, nil, definitions, contentdefs.NewProvider(definitions),
		service.ContentDir, media.RegisteredDataSourceAdapter, media.ValidateContentAdapters,
		contributions.WithVerifiedPluginFiles(service.PluginFile)))
	return &packageResolver{service: service, catalog: listings, root: root}, nil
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
type documentCatalog struct{ catalog.Document }

func (d documentCatalog) ListingFor(_ context.Context, packageID string) (catalog.Listing, catalog.Cached, error) {
	for _, listing := range d.Listings {
		if listing.PackageID == packageID {
			return listing, catalog.Cached{}, nil
		}
	}
	return catalog.Listing{}, catalog.Cached{}, fmt.Errorf("%s is not listed", packageID)
}

func (documentCatalog) RefreshPackage(context.Context, string) error { return nil }
