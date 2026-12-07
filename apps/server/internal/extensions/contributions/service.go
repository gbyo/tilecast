// Package contributions joins installed package contributions into the
// effective content catalog. The Server verifies the package, validates
// each nested manifest against the supported definition contract,
// restricts Data Sources to definition-driven adapters, and executes
// the existing trusted adapters. Packages supply data, never executable
// Server code (docs/content-extension-model.md §13).
package contributions

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/contentdefs"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/installer"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/packages"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/sandbox"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

// externalAdapters are the Data Source adapters an installed package may
// name. Each is definition-driven: http_records fetches through the
// source-fetch policy from the definition's pinned template, and the
// manual adapters project the author's saved configuration. Provider-keyed
// adapters (weather, transit, calendar, cap_alerts, air_quality,
// structured feeds) dispatch on release provider IDs an external
// definition can never carry, so naming one would silently execute the
// wrong fetch.
var externalAdapters = map[string]bool{
	"http_records":   true,
	"manual_object":  true,
	"manual_records": true,
}

// Service rebuilds the effective catalog from installed packages.
type Service struct {
	// mu serializes Rebuild so a slow rebuild that listed packages before a
	// concurrent mutation committed cannot replace the catalog after the
	// newer rebuild already did.
	mu                 sync.Mutex
	db                 *pgxpool.Pool
	installer          *installer.Service
	release            *contentdefs.Catalog
	provider           *contentdefs.Provider
	contentDir         func(ctx context.Context, ref, digest string) (string, error)
	localContentDir    func(ctx context.Context, ref, digest string) (string, error)
	adapterAllowed     func(adapterID string) bool
	validateAdapters   func(catalog *contentdefs.Catalog) error
	logger             *slog.Logger
	verifiedPluginFile func(context.Context, string, string, string, string, int64) ([]byte, error)
	// payloads snapshots one verified player bundle per installed
	// Widget contribution. Like the catalog it swaps atomically, so
	// manifest compilation never blocks on a rebuild.
	payloads atomic.Pointer[payloadSnapshot]
	// refreshing and lastRefresh bound the background catalog refresh a
	// request can start for an epoch this replica has never seen.
	refreshing  atomic.Bool
	lastRefresh atomic.Int64
}

// payloadKey identifies one Widget contribution's player bundle.
type payloadKey struct {
	packageID string
	nestedID  string
}

type payloadSnapshot struct {
	bundles map[payloadKey]contentdefs.WidgetPayload
	plugins map[payloadKey]PluginPayload
	epochs  map[string]uuid.UUID
	// skipped records the execution epoch of a package whose retained bytes
	// were read and rejected, so a negative outcome is as cacheable as a
	// loaded one.
	skipped map[string]uuid.UUID
}

type loadedPackage struct {
	widgets []contentdefs.WidgetDefinition
	sources []contentdefs.DataSourceDefinition
	bundles map[payloadKey]contentdefs.WidgetPayload
	plugins map[payloadKey]PluginPayload
	epoch   uuid.UUID
}

// Option configures a Service.
type Option func(*Service)

func WithVerifiedPluginFiles(read func(context.Context, string, string, string, string, int64) ([]byte, error)) Option {
	return func(s *Service) { s.verifiedPluginFile = read }
}

func (s *Service) pluginFileReader(ctx context.Context, ref, digest string) func(string, string, int64) ([]byte, error) {
	if s.verifiedPluginFile == nil {
		return nil
	}
	return func(path, file string, max int64) ([]byte, error) {
		return s.verifiedPluginFile(ctx, ref, digest, path, file, max)
	}
}

// WithLogger sets the rebuild skip log. The default discards it.
func WithLogger(logger *slog.Logger) Option {
	return func(s *Service) { s.logger = logger }
}

// WithLocalContentDir sets the content lookup RebuildLocal uses. It must
// never reach the network.
func WithLocalContentDir(lookup func(ctx context.Context, ref, digest string) (string, error)) Option {
	return func(s *Service) { s.localContentDir = lookup }
}

// NewService composes installed package contributions over the release
// catalog into the provider. Content comes from the pipeline's retained
// bytes; adapter checks come from the media service, which owns the
// trusted adapter registry.
func NewService(
	db *pgxpool.Pool,
	inst *installer.Service,
	release *contentdefs.Catalog,
	provider *contentdefs.Provider,
	contentDir func(ctx context.Context, ref, digest string) (string, error),
	adapterAllowed func(adapterID string) bool,
	validateAdapters func(catalog *contentdefs.Catalog) error,
	options ...Option,
) *Service {
	service := &Service{
		db: db, installer: inst, release: release, provider: provider,
		contentDir: contentDir, adapterAllowed: adapterAllowed,
		validateAdapters: validateAdapters,
		logger:           slog.Default(),
	}
	for _, option := range options {
		option(service)
	}
	return service
}

// SkippedPackage is one installed package whose contributions did not
// join the catalog: retained bytes unreadable or definitions invalid.
// The installation stays; only its definitions are absent until a later
// rebuild succeeds.
type SkippedPackage struct {
	PackageID string
	Err       error
}

func (s SkippedPackage) Error() string {
	return fmt.Sprintf("package %s: %v", s.PackageID, s.Err)
}

func (s SkippedPackage) Unwrap() error { return s.Err }

// SkipsOnly reports whether err is nil or only package skips, as opposed
// to a hard rebuild failure. Boot warns and serves degraded on skips;
// anything else fails fast.
func SkipsOnly(err error) bool {
	if err == nil {
		return true
	}
	// errors.Join trees match the slice-unwrap interface; a single
	// SkippedPackage unwraps one error, never a slice, so it falls
	// through to the leaf check below.
	var joined interface{ Unwrap() []error }
	if errors.As(err, &joined) {
		for _, leaf := range joined.Unwrap() {
			if !SkipsOnly(leaf) {
				return false
			}
		}
		return true
	}
	var skip SkippedPackage
	return errors.As(err, &skip)
}

// Validate decodes every Widget and Data Source contribution of a
// verified package directory. The pipeline runs this before activation
// so an invalid definition fails the install instead of installing an
// inert package. External API 2 plugins validate their descriptor and frame;
// external API 1 plugin contributions retain their inert contract.
func (s *Service) Validate(contentDir string, manifest packagemanifest.Manifest, digest string) error {
	widgets, _, _, err := s.decode(contentDir, manifest, digest)
	if err != nil {
		return err
	}
	if err := s.attachGalleryPreviews(contentDir, manifest, widgets); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	_, err = decodePluginPayloads(contentDir, manifest, digest, s.pluginFileReader(ctx, manifest.Distribution.OCI, digest))
	return err
}

// WidgetPayload answers the verified player bundle of one installed
// Widget contribution, or false when the package is not installed, the
// contribution is not a Widget, or the latest rebuild skipped it.
func (s *Service) WidgetPayload(packageID, nestedID string) (contentdefs.WidgetPayload, bool) {
	snapshot := s.payloads.Load()
	if snapshot == nil {
		return contentdefs.WidgetPayload{}, false
	}
	payload, ok := snapshot.bundles[payloadKey{packageID: packageID, nestedID: nestedID}]
	return payload, ok
}

// Rebuild recomposes the effective catalog from every installed package.
// Packages compose one at a time in package ID order: a package whose
// bytes are missing, whose definitions fail validation, or whose
// definitions collide with an earlier package is skipped with a log
// entry while every other package still joins. The returned error joins
// the skips, or is nil when nothing skipped.
func (s *Service) Rebuild(ctx context.Context) error {
	return s.rebuild(ctx, s.contentDir)
}

// RebuildLocal is Rebuild restricted to retained bytes: a package whose
// bytes this server does not hold is skipped, never pulled. Startup uses
// it so the registry cannot block or fail boot.
func (s *Service) RebuildLocal(ctx context.Context) error {
	if s.localContentDir == nil {
		return errors.New("contributions: no local content lookup configured")
	}
	return s.rebuild(ctx, s.localContentDir)
}

func (s *Service) rebuild(ctx context.Context, contentDir func(ctx context.Context, ref, digest string) (string, error)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	installed, err := s.installer.List(ctx)
	if err != nil {
		return err
	}
	composed := s.release
	bundles := map[payloadKey]contentdefs.WidgetPayload{}
	pluginPayloads := map[payloadKey]PluginPayload{}
	epochs := map[string]uuid.UUID{}
	rejected := map[string]uuid.UUID{}
	var skipped []error
	for _, item := range installed {
		loaded, err := s.loadPackage(ctx, item, contentDir)
		if err != nil {
			skipped = append(skipped, err)
			if loaded.epoch != uuid.Nil {
				rejected[item.PackageID] = loaded.epoch
			}
			continue
		}
		next, err := composed.WithExternal(loaded.widgets, loaded.sources)
		if err != nil {
			skipped = append(skipped, SkippedPackage{PackageID: item.PackageID, Err: err})
			rejected[item.PackageID] = loaded.epoch
			continue
		}
		composed = next
		for key, bundle := range loaded.bundles {
			bundles[key] = bundle
		}
		for key, payload := range loaded.plugins {
			pluginPayloads[key] = payload
		}
		epochs[item.PackageID] = loaded.epoch
	}
	if err := s.validateAdapters(composed); err != nil {
		return err
	}
	s.provider.Replace(composed)
	s.payloads.Store(&payloadSnapshot{bundles: bundles, plugins: pluginPayloads, epochs: epochs, skipped: rejected})
	for _, skip := range skipped {
		s.logger.Warn("package contributions skipped", "error", skip)
	}
	return errors.Join(skipped...)
}

// loadPackage reads one installed package's Widget and Data Source
// definitions from its retained bytes.
func (s *Service) loadPackage(ctx context.Context, item installer.InstalledPackage, contentDir func(ctx context.Context, ref, digest string) (string, error)) (loadedPackage, error) {
	current, manifest, err := s.installer.ExecutionSnapshot(ctx, item.PackageID)
	if err != nil {
		return loadedPackage{}, SkippedPackage{PackageID: item.PackageID, Err: err}
	}
	dir, err := contentDir(ctx, current.RegistryReference, current.Digest)
	if err != nil {
		return loadedPackage{}, SkippedPackage{PackageID: item.PackageID, Err: err}
	}
	// Past this point the retained bytes were read, so a rejection is final
	// for this epoch and carries it back to be cached.
	packageWidgets, packageSources, packageBundles, err := s.decode(dir, manifest, current.Digest)
	if err != nil {
		return loadedPackage{epoch: current.ExecutionEpoch}, SkippedPackage{PackageID: item.PackageID, Err: err}
	}
	// Installation refuses an unusable gallery image. A package installed
	// before that check keeps working and shows its icon instead.
	if err := s.attachGalleryPreviews(dir, manifest, packageWidgets); err != nil {
		s.logger.Warn("package gallery image ignored", "package", item.PackageID, "error", err)
	}
	pluginPayloads, err := decodePluginPayloads(dir, manifest, current.Digest, s.pluginFileReader(ctx, current.RegistryReference, current.Digest))
	if err != nil {
		return loadedPackage{epoch: current.ExecutionEpoch}, SkippedPackage{PackageID: item.PackageID, Err: err}
	}
	for key, payload := range pluginPayloads {
		payload.ExecutionEpoch = current.ExecutionEpoch
		pluginPayloads[key] = payload
	}
	return loadedPackage{widgets: packageWidgets, sources: packageSources, bundles: packageBundles, plugins: pluginPayloads, epoch: current.ExecutionEpoch}, nil
}

// decode reads and validates one package's Widget and Data Source
// definitions from extracted content. Contribution paths recheck
// containment after joining; manifests recheck identity, API version,
// and the adapter allowlist. Every Widget contribution also hashes its
// player bundle: a Widget without deliverable code cannot join the
// catalog as a component, so installs fail and rebuilds skip it.
func (s *Service) decode(contentDir string, manifest packagemanifest.Manifest, digest string) ([]contentdefs.WidgetDefinition, []contentdefs.DataSourceDefinition, map[payloadKey]contentdefs.WidgetPayload, error) {
	source := contentdefs.PackageSource(manifest.PackageID, manifest.PackageVersion, digest)
	var widgets []contentdefs.WidgetDefinition
	var sources []contentdefs.DataSourceDefinition
	bundles := map[payloadKey]contentdefs.WidgetPayload{}
	for _, contribution := range manifest.Contributions {
		if contribution.Type == packagemanifest.ContributionPlugin {
			// Plugins use their own versioned decoder and execution contract.
			continue
		}
		file, ok := packages.NestedManifestFile(contribution.Type)
		if !ok {
			return nil, nil, nil, fmt.Errorf("package %s: unknown contribution type %q", manifest.PackageID, contribution.Type)
		}
		joined := filepath.Join(contentDir, contribution.Path, file)
		rel, err := filepath.Rel(contentDir, joined)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return nil, nil, nil, fmt.Errorf("package %s: contribution path %q escapes the package", manifest.PackageID, contribution.Path)
		}
		raw, err := os.ReadFile(joined)
		if err != nil {
			return nil, nil, nil, fmt.Errorf("package %s: contribution %q has no readable %s", manifest.PackageID, contribution.Path, file)
		}
		if len(raw) > packages.MaxNestedManifestBytes {
			return nil, nil, nil, fmt.Errorf("package %s: contribution %q exceeds the manifest size limit", manifest.PackageID, contribution.Path)
		}
		switch contribution.Type {
		case packagemanifest.ContributionWidget:
			definition, err := contentdefs.DecodePackageWidget(manifest.PackageID, raw, source)
			if err != nil {
				return nil, nil, nil, err
			}
			nestedID, _ := strings.CutPrefix(definition.ID, manifest.PackageID+".")
			payload, err := hashWidgetPayload(contentDir, contribution.Path, manifest.PackageID, nestedID, digest)
			if err != nil {
				return nil, nil, nil, err
			}
			bundles[payloadKey{packageID: manifest.PackageID, nestedID: nestedID}] = payload
			widgets = append(widgets, definition)
		case packagemanifest.ContributionDataSource:
			definition, err := contentdefs.DecodePackageDataSource(manifest.PackageID, raw, source)
			if err != nil {
				return nil, nil, nil, err
			}
			if !s.adapterAllowed(definition.AdapterID) {
				return nil, nil, nil, fmt.Errorf("package %s: Data Source %q uses unregistered adapter %q", manifest.PackageID, definition.ID, definition.AdapterID)
			}
			if !externalAdapters[definition.AdapterID] {
				return nil, nil, nil, fmt.Errorf("package %s: Data Source %q uses adapter %q, which cannot serve external definitions", manifest.PackageID, definition.ID, definition.AdapterID)
			}
			sources = append(sources, definition)
		default:
			return nil, nil, nil, fmt.Errorf("package %s: unknown contribution type %q", manifest.PackageID, contribution.Type)
		}
	}
	for _, feed := range manifest.Feeds {
		sources = append(sources, contentdefs.PackageFeedDefinition(manifest, feed, source))
	}
	return widgets, sources, bundles, nil
}

// attachGalleryPreviews names the gallery image of each decoded Widget that
// ships a usable one. decode answers Widgets in contribution order and has
// already checked that each contribution path stays inside the package. The
// returned error joins the unusable images.
func (s *Service) attachGalleryPreviews(contentDir string, manifest packagemanifest.Manifest, widgets []contentdefs.WidgetDefinition) error {
	var unusable []error
	next := 0
	for _, contribution := range manifest.Contributions {
		if contribution.Type != packagemanifest.ContributionWidget {
			continue
		}
		widget := &widgets[next]
		next++
		image, err := packages.ReadWidgetGalleryImage(filepath.Join(contentDir, contribution.Path))
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			unusable = append(unusable, fmt.Errorf("package %s: Widget %q: %w", manifest.PackageID, widget.ID, err))
			continue
		}
		nestedID := strings.TrimPrefix(widget.ID, manifest.PackageID+".")
		sum := sha256.Sum256(image.Body)
		widget.GalleryPreview = &contentdefs.GalleryPreview{
			// The hash makes a new image a new address, so responses can be
			// cached without revalidation.
			URL:    "/api/v1/packages/" + manifest.PackageID + "/widgets/" + nestedID + "/preview?v=" + hex.EncodeToString(sum[:6]),
			Width:  image.Width,
			Height: image.Height,
		}
	}
	return errors.Join(unusable...)
}

// hashWidgetPayload reads and hashes one Widget contribution's fixed
// player bundle. The bundle path is never author-declared, containment
// is rechecked after joining, and an oversized bundle fails like a
// missing one: the package cannot serve Players code it cannot name.
// The assembled sandbox frame over those same bytes is snapshotted
// beside the bundle, so manifest compilation names the exact executable
// document without reassembling it per manifest.
func hashWidgetPayload(contentDir, contributionPath, packageID, nestedID, digest string) (contentdefs.WidgetPayload, error) {
	joined := filepath.Join(contentDir, contributionPath, packages.WidgetPayloadRel)
	rel, err := filepath.Rel(contentDir, joined)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return contentdefs.WidgetPayload{}, fmt.Errorf("package %s: contribution path %q escapes the package", packageID, contributionPath)
	}
	raw, err := os.ReadFile(joined)
	if err != nil {
		return contentdefs.WidgetPayload{}, fmt.Errorf("package %s: Widget %q has no player bundle at %s", packageID, nestedID, packages.WidgetPayloadRel)
	}
	if len(raw) == 0 || len(raw) > packages.MaxWidgetPayloadBytes {
		return contentdefs.WidgetPayload{}, fmt.Errorf("package %s: Widget %q has an unusable player bundle", packageID, nestedID)
	}
	sum := sha256.Sum256(raw)
	frame, err := sandbox.AssembleFrame(string(raw))
	if err != nil {
		return contentdefs.WidgetPayload{}, fmt.Errorf("package %s: Widget %q has an unusable player frame: %w", packageID, nestedID, err)
	}
	return contentdefs.WidgetPayload{
		PackageDigest:  digest,
		SHA256Hex:      hex.EncodeToString(sum[:]),
		Size:           int64(len(raw)),
		FrameSHA256Hex: frame.SHA256Hex,
		FrameSize:      frame.Size,
	}, nil
}
