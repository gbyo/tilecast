// Package pipeline turns package discovery into activation.
//
// A custom repository resolves through its latest published release: the
// repository must exist and be public, the release tag names the OCI tag,
// and the manifest read from git declares the package. A marketplace
// listing resolves through its pinned digest. Either way the pipeline
// verifies Sigstore provenance for the digest, pulls the artifact by
// digest, verifies the layout, cross-checks the published manifest
// against the discovered one, and hands the result to the installer,
// which re-enforces compatibility, namespace, collision, and trust.
//
// Installs pin digests; tags and branches are never executed or stored.
// Studio-supplied digests are untrusted input: updates re-resolve fresh
// and confirm the digest before applying.
package pipeline

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/catalog"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/github"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/installer"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/packages"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/registry"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/services"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/trust"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/wasm"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

var (
	// ErrInvalidRepository answers input that is not a public GitHub
	// repository address.
	ErrInvalidRepository = errors.New("not a GitHub repository URL")
	// ErrRepositoryNotFound answers a repository GitHub does not have.
	ErrRepositoryNotFound = errors.New("GitHub repository not found")
	// ErrRepositoryPrivate answers a repository this release cannot
	// resolve because it is private.
	ErrRepositoryPrivate = errors.New("GitHub repository is private")
	// ErrNoRelease answers a repository with no published release.
	ErrNoRelease = errors.New("repository has no published release")
	// ErrNoManifest answers a release with no readable manifest.
	ErrNoManifest = errors.New("release has no tilecast.package.json")
	// ErrManifestInvalid answers a manifest that fails validation.
	ErrManifestInvalid = errors.New("package manifest is invalid")
	// ErrTagUnusable answers a release tag that cannot name an OCI tag.
	ErrTagUnusable = errors.New("release tag cannot name a package artifact")
	// ErrNoPublishedPackage answers a release with no published package
	// artifact for its tag.
	ErrNoPublishedPackage = errors.New("release has no published package")
	// ErrPackageUnsigned answers an artifact with no verifying
	// provenance when unsigned installs are forbidden.
	ErrPackageUnsigned = errors.New("package has no verifying provenance")
	// ErrTrustUnavailable answers verification without Sigstore trust
	// material, such as an offline server.
	ErrTrustUnavailable = errors.New("provenance verification is unavailable")
	// ErrUpstream answers a failed network dependency: GitHub, the
	// registry, or the marketplace catalog.
	ErrUpstream = errors.New("package source is unreachable")
	// ErrArtifactInvalid answers pulled bytes that fail layout,
	// content, or contribution checks.
	ErrArtifactInvalid = errors.New("package artifact is invalid")
	// ErrCrossCheck answers a published artifact whose manifest does
	// not match the discovered one.
	ErrCrossCheck = errors.New("published package does not match its manifest")
	// ErrAlreadyInstalled answers an install for an active package.
	ErrAlreadyInstalled = errors.New("package is already installed")
	// ErrNotInstalled answers an update for a package with no
	// installation.
	ErrNotInstalled = errors.New("package is not installed")
	// ErrDigestMismatch answers an update confirmation for a digest
	// that no longer matches a fresh resolution, or for an installation
	// that was removed or replaced while the update was prepared.
	ErrDigestMismatch = errors.New("update check expired")
	// ErrReviewExpired answers an install confirmation for a release that is
	// no longer the one offered.
	ErrReviewExpired = errors.New("install review expired")
	// ErrSourceConflict answers a repository already bound to another
	// package.
	ErrSourceConflict = errors.New("repository is already bound to another package")
	// ErrNotGitHub answers a marketplace listing whose repository is
	// not a GitHub address. Provenance binds to GitHub Actions, so only
	// GitHub-backed listings install in this release.
	ErrNotGitHub = errors.New("listing repository is not a GitHub address")
)

// GitHub resolves repositories, releases, manifests, and attestations.
// *github.Client satisfies it; tests substitute fakes.
type GitHub interface {
	Repo(ctx context.Context, repo github.Repository) (string, error)
	LatestRelease(ctx context.Context, repo github.Repository) (github.Release, error)
	Releases(ctx context.Context, repo github.Repository) ([]github.Release, error)
	Manifest(ctx context.Context, repo github.Repository, ref string) (json.RawMessage, error)
	Attestations(ctx context.Context, repo github.Repository, digest string) ([][]byte, error)
}

// Registry resolves tags and pulls layouts. *registry.Repository
// satisfies it; tests substitute fakes.
type Registry interface {
	Resolve(ctx context.Context, ref, tag string) (string, error)
	Pull(ctx context.Context, ref, digest, dir string) error
}

// AttestationVerifier checks provenance bundles.
// *trust.AttestationVerifier satisfies it; tests substitute fakes.
type AttestationVerifier interface {
	Verify(bundleJSON []byte, digest, owner, repo string) (string, error)
}

// Catalog looks up marketplace listings. *catalog.Service satisfies it;
// tests stub it.
type Catalog interface {
	ListingFor(ctx context.Context, packageID string) (catalog.Listing, catalog.Cached, error)
	RefreshPackage(ctx context.Context, packageID string) error
}

var (
	_ GitHub              = (*github.Client)(nil)
	_ Registry            = (*registry.Repository)(nil)
	_ AttestationVerifier = (*trust.AttestationVerifier)(nil)
	_ Catalog             = (*catalog.Service)(nil)
)

// Resolution is a fully resolved, verified artifact: the manifest,
// the pinned digest, and the provenance that approved it.
type Resolution struct {
	listingIdentityOnly bool
	Manifest            packagemanifest.Manifest
	ManifestJSON        json.RawMessage
	Digest              string
	RegistryRef         string
	ReleaseTag          string
	ReleaseName         string
	PublishedAt         time.Time
	Owner               string
	Repo                string
	RepositoryURL       string
	Signer              string
	Trust               installer.TrustState
	Compatible          bool
}

// CustomSource is a persisted custom repository binding.
type CustomSource struct {
	PackageID      string
	Owner          string
	Name           string
	RepositoryURL  string
	Manifest       packagemanifest.Manifest
	ResolvedDigest string
	ResolvedAt     time.Time
	AddedAt        time.Time
}

// UpdateCheck reports whether an installed package has a newer
// resolution. Resolution is valid when Available.
type UpdateCheck struct {
	Installed   installer.InstalledPackage
	Available   bool
	Resolution  Resolution
	UpToDate    bool
	LastChecked time.Time
	// Contributions are the available update's nested contribution
	// identities, read from the retained artifact. They stay nil when the
	// artifact cannot be read for review; apply re-reads it and fails
	// there with the real error.
	Contributions []packages.NestedContribution
	// Adoption is what the update hands from the package's legacy managed
	// presentation to a feed, when the available version declares that
	// migration and no feed has taken it over yet. Applying it needs the
	// operator's confirmation.
	Adoption *installer.AdoptionPlan
}

// UpdateConfirmation carries what the operator confirmed in the update
// review beyond the digest.
type UpdateConfirmation struct {
	// AdoptLegacy confirms the adoption the update check described.
	AdoptLegacy bool
}

// UpdateResult is an applied update. Updated is false for an idempotent
// no-op, when the confirmed digest already matches the installation.
type UpdateResult struct {
	Installed installer.InstalledPackage
	Updated   bool
}

// CustomEntry joins a custom source with its installation state for the
// plugin store.
type CustomEntry struct {
	PackageID        string
	Manifest         packagemanifest.Manifest
	RepositoryURL    string
	Installed        bool
	InstalledVersion string
}

// Service resolves and installs external packages.
type Service struct {
	db              *pgxpool.Pool
	installer       *installer.Service
	github          GitHub
	registry        Registry
	attest          AttestationVerifier
	catalog         Catalog
	contributions   Contributions
	wasm            *wasm.Service
	wasmStore       wasm.KVStore
	packagesRoot    string
	tilecastVersion string
	allowUnsigned   bool
	logger          *slog.Logger
	// pulls holds one semaphore (chan struct{}) for each digest.
	pulls   sync.Map
	retryMu sync.Mutex
	retry   catalogRetry
	// retryInitialDelay overrides the first catalog retry delay in tests.
	retryInitialDelay time.Duration
	// Failure-injection seams for post-commit reconciliation. A nil
	// syncJobs runs wasm.SyncJobs; a nil removeExec runs the wasm
	// service's Remove.
	syncJobs   func(ctx context.Context, db *pgxpool.Pool, packageID string, jobs []packagemanifest.BackgroundJob) error
	removeExec func(ctx context.Context, digest, packageID string, store wasm.KVStore) error
}

// Contributions joins installed package definitions into the effective
// content catalog. *contributions.Service satisfies it; a nil
// Contributions leaves package rows inert, as before external
// contributions existed.
type Contributions interface {
	Validate(contentDir string, manifest packagemanifest.Manifest, digest string) error
	Rebuild(ctx context.Context) error
}

// Option configures a Service.
type Option func(*Service)

// WithGitHub sets the repository client.
func WithGitHub(client GitHub) Option {
	return func(s *Service) { s.github = client }
}

// WithRegistry sets the artifact client.
func WithRegistry(client Registry) Option {
	return func(s *Service) { s.registry = client }
}

// WithAttestations sets the provenance verifier.
func WithAttestations(verifier AttestationVerifier) Option {
	return func(s *Service) { s.attest = verifier }
}

// WithCatalog sets the marketplace lookup. Production always sets the
// official catalog service.
func WithCatalog(catalog Catalog) Option {
	return func(s *Service) { s.catalog = catalog }
}

// WithAllowUnsigned permits unsigned installs. The flag comes from
// configuration, honored on development builds only.
func WithAllowUnsigned() Option {
	return func(s *Service) { s.allowUnsigned = true }
}

// WithContributions joins installed package definitions into the
// effective catalog after every mutation, and validates definitions
// before activation. Omit it where contributions stay inert.
func WithContributions(contributions Contributions) Option {
	return func(s *Service) { s.contributions = contributions }
}

// SetContributions wires definition validation and catalog resync after
// construction. Main uses it because the pipeline and the contributions
// service reference each other: the pipeline validates through the
// contributions service, which reads retained bytes through the
// pipeline.
func (s *Service) SetContributions(contributions Contributions) {
	s.contributions = contributions
}

// SetWASM wires execution-state reconciliation after construction. Main
// uses it because the wasm service resolves retained bytes through the
// pipeline. A nil service leaves execution state untouched, for tests
// that exercise activation without a runtime.
func (s *Service) SetWASM(service *wasm.Service, store wasm.KVStore) {
	s.wasm = service
	s.wasmStore = store
}

// reconcileWASMJobs syncs the scheduler rows for one activation after
// the installer commit. Derived execution state must never turn a
// committed activation into an API failure: the sync is idempotent,
// reruns on every lifecycle mutation, and stale rows cannot execute
// (the scheduler re-validates each job against the installed
// manifest), so a failure logs loudly and the committed state stands.
func (s *Service) reconcileWASMJobs(ctx context.Context, operation, packageID string, manifest packagemanifest.Manifest) {
	if s.wasm == nil {
		return
	}
	var jobs []packagemanifest.BackgroundJob
	if manifest.Capabilities != nil && manifest.Capabilities.Background != nil {
		jobs = manifest.Capabilities.Background.Jobs
	}
	sync := s.syncJobs
	if sync == nil {
		sync = wasm.SyncInstalledJobs
	}
	if err := sync(ctx, s.db, packageID, jobs); err != nil {
		s.log().ErrorContext(ctx, "package wasm job sync failed after commit",
			"operation", operation, "package_id", packageID, "error", err)
	}
}

// reconcileRemove clears execution state after the removal commit:
// the compiled module leaves the cache, the package's keys are
// deleted, and its job rows are removed. Like the job sync, a failure
// logs and the committed removal stands.
func (s *Service) reconcileRemove(ctx context.Context, packageID, digest string) {
	if s.wasm == nil {
		return
	}
	remove := s.removeExec
	if remove == nil {
		remove = s.wasm.Remove
	}
	if err := remove(ctx, digest, packageID, s.wasmStore); err != nil {
		s.log().ErrorContext(ctx, "package execution-state removal failed after commit",
			"operation", "remove", "package_id", packageID, "error", err)
	}
	s.reconcileWASMJobs(ctx, "remove", packageID, packagemanifest.Manifest{})
}

func (s *Service) log() *slog.Logger {
	if s.logger == nil {
		return slog.Default()
	}
	return s.logger
}

// NewService orchestrates package resolution into installer activation.
// packagesRoot retains verified package bytes by digest. tilecastVersion
// is the running release, checked against every manifest range.
func NewService(db *pgxpool.Pool, inst *installer.Service, packagesRoot, tilecastVersion string, options ...Option) *Service {
	service := &Service{db: db, installer: inst, packagesRoot: packagesRoot, tilecastVersion: tilecastVersion}
	for _, option := range options {
		option(service)
	}
	return service
}

// ResolveCustom resolves a repository URL to a verified artifact without
// persisting or pulling anything. Studio shows the answer as the install
// review.
func (s *Service) ResolveCustom(ctx context.Context, repoURL string) (Resolution, error) {
	repo, err := github.ParseRepositoryURL(repoURL)
	if err != nil {
		return Resolution{}, ErrInvalidRepository
	}
	if s.github == nil || s.registry == nil {
		return Resolution{}, fmt.Errorf("package resolution is not configured: %w", ErrUpstream)
	}
	if _, err := s.github.Repo(ctx, repo); err != nil {
		return Resolution{}, mapGitHubError(err)
	}
	release, err := s.github.LatestRelease(ctx, repo)
	if err != nil {
		return Resolution{}, mapGitHubError(err)
	}
	resolution, err := s.resolveRelease(ctx, repo, release)
	if err == nil && resolution.Compatible {
		return resolution, nil
	}
	if err != nil && !errors.Is(err, ErrManifestInvalid) {
		return Resolution{}, err
	}
	// This server cannot run the latest release, or cannot read its manifest.
	// Offer the newest earlier release that it can run.
	earlier, listErr := s.github.Releases(ctx, repo)
	if listErr != nil {
		return resolution, err
	}
	tried := 0
	for _, candidate := range earlier {
		if candidate.Tag == release.Tag {
			continue
		}
		if tried == maxEarlierReleases {
			break
		}
		tried++
		older, olderErr := s.resolveRelease(ctx, repo, candidate)
		if olderErr == nil && older.Compatible && (err != nil || older.Manifest.PackageID == resolution.Manifest.PackageID) {
			return older, nil
		}
	}
	return resolution, err
}

// maxEarlierReleases bounds how far back a repository install looks for a
// release this server can run.
const maxEarlierReleases = 10

// resolveRelease resolves and verifies the package of one release.
func (s *Service) resolveRelease(ctx context.Context, repo github.Repository, release github.Release) (Resolution, error) {
	raw, err := s.github.Manifest(ctx, repo, release.Tag)
	if err != nil {
		return Resolution{}, mapGitHubError(err)
	}
	manifest, err := packagemanifest.Parse(raw)
	if err != nil {
		return Resolution{}, fmt.Errorf("%w: %v", ErrManifestInvalid, err)
	}
	if manifest.Capabilities != nil {
		if err := services.ValidateGrants(manifest.Capabilities.Services); err != nil {
			return Resolution{}, fmt.Errorf("%w: %v", ErrManifestInvalid, err)
		}
	}
	digest, err := s.registry.Resolve(ctx, manifest.Distribution.OCI, release.Tag)
	if err != nil {
		return Resolution{}, mapRegistryError(manifest.Distribution.OCI, release.Tag, err)
	}
	signer, trustState, err := s.provenance(ctx, repo, digest)
	if err != nil {
		return Resolution{}, err
	}
	return Resolution{
		Manifest:      manifest,
		ManifestJSON:  bytes.Clone(raw),
		Digest:        digest,
		RegistryRef:   manifest.Distribution.OCI,
		ReleaseTag:    release.Tag,
		ReleaseName:   release.Name,
		PublishedAt:   release.PublishedAt,
		Owner:         repo.Owner,
		Repo:          repo.Name,
		RepositoryURL: repo.URL(),
		Signer:        signer,
		Trust:         trustState,
		Compatible:    packages.AllowsTilecastRange(manifest.Tilecast.Version, s.tilecastVersion),
	}, nil
}

func mapGitHubError(err error) error {
	switch {
	case errors.Is(err, github.ErrNotFound):
		return ErrRepositoryNotFound
	case errors.Is(err, github.ErrPrivate):
		return ErrRepositoryPrivate
	case errors.Is(err, github.ErrNoRelease):
		return ErrNoRelease
	case errors.Is(err, github.ErrNoManifest):
		return ErrNoManifest
	default:
		return fmt.Errorf("%w: %v", ErrUpstream, err)
	}
}

func mapRegistryError(ref, tag string, err error) error {
	switch {
	case errors.Is(err, registry.ErrUnknownTag):
		return fmt.Errorf("%w for release %s", ErrNoPublishedPackage, tag)
	case errors.Is(err, registry.ErrInvalidTag):
		return fmt.Errorf("%w: release %s", ErrTagUnusable, tag)
	default:
		return fmt.Errorf("%w: %v", ErrUpstream, err)
	}
}

// provenance verifies the artifact digest against the repository's
// attestations. The first verifying bundle wins. No verifying bundle
// falls back to an unsigned development install when allowed, and
// refuses otherwise.
func (s *Service) provenance(ctx context.Context, repo github.Repository, digest string) (string, installer.TrustState, error) {
	if s.attest == nil {
		return "", "", fmt.Errorf("provenance verification is not configured: %w", ErrTrustUnavailable)
	}
	bundles, err := s.github.Attestations(ctx, repo, digest)
	if err != nil {
		return "", "", fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	for _, bundleJSON := range bundles {
		signer, err := s.attest.Verify(bundleJSON, digest, repo.Owner, repo.Name)
		if err == nil {
			return signer, installer.TrustVerified, nil
		}
		if errors.Is(err, trust.ErrTrustRootUnavailable) {
			return "", "", ErrTrustUnavailable
		}
	}
	if !s.allowUnsigned {
		return "", "", ErrPackageUnsigned
	}
	return "", installer.TrustUnsignedDevelopment, nil
}

// InstallCustom resolves a repository URL, persists the custom source,
// pulls and verifies the artifact, and activates it. An installed
// package answers ErrAlreadyInstalled: updates go through ApplyUpdate.
func (s *Service) InstallCustom(ctx context.Context, repoURL string, userID uuid.UUID) (installer.InstalledPackage, error) {
	return s.InstallReviewedCustom(ctx, repoURL, "", userID)
}

// InstallReviewedCustom is InstallCustom bound to the digest the install
// review showed. An empty digest binds nothing.
func (s *Service) InstallReviewedCustom(ctx context.Context, repoURL, digest string, userID uuid.UUID) (installer.InstalledPackage, error) {
	resolution, err := s.ResolveCustom(ctx, repoURL)
	if err != nil {
		return installer.InstalledPackage{}, err
	}
	if digest != "" && resolution.Digest != digest {
		return installer.InstalledPackage{}, ErrReviewExpired
	}
	if _, err := s.installer.Get(ctx, resolution.Manifest.PackageID); err == nil {
		return installer.InstalledPackage{}, ErrAlreadyInstalled
	} else if !errors.Is(err, installer.ErrNotFound) {
		return installer.InstalledPackage{}, err
	}
	if err := s.bindSource(ctx, resolution, userID); err != nil {
		return installer.InstalledPackage{}, err
	}
	ociManifest, contributions, err := s.materialize(ctx, resolution)
	if err != nil {
		return installer.InstalledPackage{}, err
	}
	installed, err := s.installer.Activate(ctx, Activation(resolution, ociManifest, contributions, userID))
	if err != nil {
		return installer.InstalledPackage{}, mapActivationError(err)
	}
	s.reconcileWASMJobs(ctx, "install", installed.PackageID, ociManifest)
	// The activation committed; a resync failure degrades the effective
	// catalog, which the contributions service already logged per
	// package, so it never fails the request.
	_ = s.resync(ctx)
	return installed, nil
}

// Activation builds the installer activation for a resolution: the
// published manifest and contributions, the pinned digest, and the
// provenance that approved them.
func Activation(resolution Resolution, ociManifest packagemanifest.Manifest, nested []packages.NestedContribution, userID uuid.UUID) installer.Activation {
	contributions := make([]installer.Contribution, 0, len(nested))
	for _, item := range nested {
		contributions = append(contributions, installer.Contribution{Kind: item.Kind, ID: item.ID, Path: item.Path, Digest: item.Digest})
	}
	kind := installer.SourceCustom
	reference := resolution.RepositoryURL + "@" + resolution.ReleaseTag
	if resolution.ReleaseTag == "" {
		kind = installer.SourceMarketplace
		reference = "marketplace:" + resolution.Manifest.PackageID + "@" + resolution.Manifest.PackageVersion
	}
	return installer.Activation{
		Manifest:          ociManifest,
		Digest:            resolution.Digest,
		SourceKind:        kind,
		SourceReference:   reference,
		RegistryReference: resolution.RegistryRef,
		SignerIdentity:    resolution.Signer,
		Trust:             resolution.Trust,
		InstalledBy:       userID,
		Contributions:     contributions,
	}
}

// bindSource persists the custom repository binding, rebinding the
// package when the operator explicitly installs from another repository.
// A repository already bound to a different package answers
// ErrSourceConflict: one repository supplies one package.
func (s *Service) bindSource(ctx context.Context, resolution Resolution, userID uuid.UUID) error {
	manifestJSON, err := json.Marshal(resolution.Manifest)
	if err != nil {
		return err
	}
	var bound string
	err = s.db.QueryRow(ctx, `SELECT package_id FROM custom_package_sources
		WHERE repository_owner=$1 AND repository_name=$2`,
		resolution.Owner, resolution.Repo).Scan(&bound)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	if bound != "" && bound != resolution.Manifest.PackageID {
		return fmt.Errorf("%w: repository supplies %s", ErrSourceConflict, bound)
	}
	_, err = s.db.Exec(ctx, `INSERT INTO custom_package_sources(organization_id,
		package_id,repository_owner,repository_name,repository_url,manifest,
		resolved_digest,resolved_at,added_by)
		SELECT id,$1,$2,$3,$4,$5,$6,now(),$7 FROM organization_settings WHERE singleton
		ON CONFLICT (organization_id, package_id) DO UPDATE SET
		repository_owner=EXCLUDED.repository_owner,
		repository_name=EXCLUDED.repository_name,
		repository_url=EXCLUDED.repository_url,
		manifest=EXCLUDED.manifest,
		resolved_digest=EXCLUDED.resolved_digest,
		resolved_at=now()`,
		resolution.Manifest.PackageID, resolution.Owner, resolution.Repo,
		resolution.RepositoryURL, manifestJSON, resolution.Digest, userID)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return ErrSourceConflict
		}
		return err
	}
	return nil
}

// materialize pulls the resolved artifact by digest, verifies the layout,
// cross-checks the published manifest against the discovered one, and
// extracts content to the retained directory. It returns the published
// manifest and its contributions for activation.
func (s *Service) materialize(ctx context.Context, resolution Resolution) (packagemanifest.Manifest, []packages.NestedContribution, error) {
	layoutDir, contentDir, err := s.ensureContent(ctx, resolution.RegistryRef, resolution.Digest)
	if err != nil {
		return packagemanifest.Manifest{}, nil, err
	}
	verified, err := packages.VerifyLayout(layoutDir)
	if err != nil {
		return packagemanifest.Manifest{}, nil, fmt.Errorf("%w: %v", ErrArtifactInvalid, err)
	}
	if verified.Manifest.Capabilities != nil {
		if err := services.ValidateGrants(verified.Manifest.Capabilities.Services); err != nil {
			return packagemanifest.Manifest{}, nil, fmt.Errorf("%w: %v", ErrArtifactInvalid, err)
		}
	}
	// Identity, version, origin, and compatibility range must agree: the
	// review showed the discovered manifest, and activation runs the
	// published one. Anything else drifts display text only.
	if verified.Manifest.PackageID != resolution.Manifest.PackageID ||
		verified.Manifest.PackageVersion != resolution.Manifest.PackageVersion ||
		verified.Manifest.Distribution.OCI != resolution.Manifest.Distribution.OCI ||
		verified.Manifest.Tilecast.Version != resolution.Manifest.Tilecast.Version ||
		(!resolution.listingIdentityOnly && (verified.Manifest.APIVersion != resolution.Manifest.APIVersion ||
			!reflect.DeepEqual(verified.Manifest.Runtime, resolution.Manifest.Runtime) ||
			!reflect.DeepEqual(verified.Manifest.Capabilities, resolution.Manifest.Capabilities) ||
			!reflect.DeepEqual(verified.Manifest.Settings, resolution.Manifest.Settings) ||
			!reflect.DeepEqual(verified.Manifest.Feeds, resolution.Manifest.Feeds) ||
			!reflect.DeepEqual(verified.Manifest.Contributions, resolution.Manifest.Contributions))) {
		return packagemanifest.Manifest{}, nil, ErrCrossCheck
	}
	contributions, err := packages.ReadVerifiedContributions(ctx, layoutDir, contentDir, verified)
	if err != nil {
		return packagemanifest.Manifest{}, nil, fmt.Errorf("%w: %v", ErrArtifactInvalid, err)
	}
	// Definitions validate before activation: an invalid Widget or Data
	// Source fails the install instead of installing an inert package.
	if s.contributions != nil {
		if err := s.contributions.Validate(contentDir, verified.Manifest, resolution.Digest); err != nil {
			return packagemanifest.Manifest{}, nil, fmt.Errorf("%w: %v", ErrArtifactInvalid, err)
		}
	}
	// The runtime module and Studio entry validate the same way: shape,
	// bounds, and ABI before anything is retained or executed.
	if err := wasm.ValidatePackageRuntime(contentDir, verified.Manifest); err != nil {
		return packagemanifest.Manifest{}, nil, fmt.Errorf("%w: %v", ErrArtifactInvalid, err)
	}
	return verified.Manifest, contributions, nil
}

// ReviewContributions reads verified Player permissions without installing.
// Legacy packages without plugin contributions keep the manifest-only review.
func (s *Service) ReviewContributions(ctx context.Context, resolution Resolution) ([]packages.NestedContribution, error) {
	for _, contribution := range resolution.Manifest.Contributions {
		if contribution.Type == packagemanifest.ContributionPlugin {
			_, nested, err := s.materialize(ctx, resolution)
			return nested, err
		}
	}
	return nil, nil
}

// ContentDir returns the extracted content directory for a retained
// artifact, pulling it first when this server has not retained it yet.
// The layout re-verifies on every call; content extraction is trusted
// from the verified pull.
func (s *Service) ContentDir(ctx context.Context, ref, digest string) (string, error) {
	layoutDir, contentDir, err := s.ensureContent(ctx, ref, digest)
	if err != nil {
		return "", err
	}
	if _, err := packages.VerifyLayout(layoutDir); err != nil {
		return "", fmt.Errorf("%w: %v", ErrArtifactInvalid, err)
	}
	return contentDir, nil
}

// LocalContentDir returns the extracted content directory of a digest this
// server already retains. It never reaches the registry, so callers that
// must not block on the network, such as startup, use it instead of
// ContentDir. An unretained digest is an error.
func (s *Service) LocalContentDir(_ context.Context, _, digest string) (string, error) {
	retained := filepath.Join(s.packagesRoot, strings.ReplaceAll(digest, ":", "-"))
	if !complete(retained, digest) {
		return "", fmt.Errorf("package content %s is not retained on this server", digest)
	}
	layoutDir := filepath.Join(retained, "layout")
	if _, err := packages.VerifyLayout(layoutDir); err != nil {
		return "", fmt.Errorf("%w: %v", ErrArtifactInvalid, err)
	}
	return filepath.Join(retained, "content"), nil
}

// resync recomposes the effective catalog after a mutation. The
// contributions service logs what it skips. A hard rebuild failure cannot
// undo the committed activation, so it is retried in the background until
// the in-memory catalog matches the committed package state.
func (s *Service) resync(ctx context.Context) error {
	if s.contributions == nil {
		return nil
	}
	err := s.contributions.Rebuild(ctx)
	s.afterCatalogRebuild(ctx, err)
	return err
}

// ensureContent returns the verified layout and extracted content
// directories for a digest, pulling and extracting when this server has
// not retained them yet. Retained directories are content-addressed and
// never rewritten: a complete marker names the digest they hold. One
// caller at a time pulls a digest, so a second caller never removes a
// directory that the first one is reading.
func (s *Service) ensureContent(ctx context.Context, ref, digest string) (string, string, error) {
	if s.registry == nil {
		return "", "", fmt.Errorf("package artifacts are not configured: %w", ErrUpstream)
	}
	if err := os.MkdirAll(s.packagesRoot, 0o755); err != nil {
		return "", "", err
	}
	encoded := strings.ReplaceAll(digest, ":", "-")
	retained := filepath.Join(s.packagesRoot, encoded)
	if complete(retained, digest) {
		return filepath.Join(retained, "layout"), filepath.Join(retained, "content"), nil
	}
	slot, _ := s.pulls.LoadOrStore(digest, make(chan struct{}, 1))
	pulling := slot.(chan struct{})
	select {
	case pulling <- struct{}{}:
		defer func() { <-pulling }()
	case <-ctx.Done():
		return "", "", ctx.Err()
	}
	if complete(retained, digest) {
		return filepath.Join(retained, "layout"), filepath.Join(retained, "content"), nil
	}
	staging, err := os.MkdirTemp(s.packagesRoot, "staging-*")
	if err != nil {
		return "", "", err
	}
	defer os.RemoveAll(staging)
	layoutDir := filepath.Join(staging, "layout")
	if err := s.registry.Pull(ctx, ref, digest, layoutDir); err != nil {
		return "", "", fmt.Errorf("%w: %v", ErrUpstream, err)
	}
	verified, err := packages.VerifyLayout(layoutDir)
	if err != nil {
		return "", "", fmt.Errorf("%w: %v", ErrArtifactInvalid, err)
	}
	contentDir := filepath.Join(staging, "content")
	if err := packages.ExtractContent(layoutDir, verified, contentDir); err != nil {
		return "", "", fmt.Errorf("%w: %v", ErrArtifactInvalid, err)
	}
	// Publish atomically: a crash before the rename leaves no retained
	// directory, and a crash after leaves a complete one.
	os.RemoveAll(retained)
	if err := os.Rename(staging, retained); err != nil {
		return "", "", err
	}
	if err := os.WriteFile(filepath.Join(retained, ".complete"), []byte(digest), 0o644); err != nil {
		os.RemoveAll(retained)
		return "", "", err
	}
	return filepath.Join(retained, "layout"), filepath.Join(retained, "content"), nil
}

func complete(retained, digest string) bool {
	raw, err := os.ReadFile(filepath.Join(retained, ".complete"))
	if err != nil {
		return false
	}
	return string(raw) == digest
}

// ResolveMarketplace resolves a cached marketplace listing for review.
// The pinned artifact verifies provenance, pulls by digest, and reads
// the published manifest, so the returned manifest — not the listing —
// is authoritative for capabilities. Review pulls into the local
// content cache; it installs nothing.
func (s *Service) ResolveMarketplace(ctx context.Context, packageID string) (Resolution, error) {
	resolution, _, err := s.resolveMarketplace(ctx, packageID)
	return resolution, err
}

func (s *Service) resolveMarketplace(ctx context.Context, packageID string) (Resolution, []packages.NestedContribution, error) {
	listing, _, err := s.catalog.ListingFor(ctx, packageID)
	if err != nil {
		return Resolution{}, nil, err
	}
	resolution, err := s.resolveListing(ctx, listing)
	if err != nil {
		return Resolution{}, nil, err
	}
	ociManifest, contributions, err := s.materialize(ctx, resolution)
	if err != nil {
		return Resolution{}, nil, err
	}
	resolution.Manifest = ociManifest
	resolution.Compatible = packages.AllowsTilecastRange(ociManifest.Tilecast.Version, s.tilecastVersion)
	return resolution, contributions, nil
}

// InstallMarketplace installs a cached marketplace listing by package
// ID. The listing digest is already pinned, so no tag resolves; the
// artifact still verifies provenance, pulls by digest, and cross-checks
// the published manifest against the listing. Marketplace installs keep
// no custom source: the catalog is the update plane.
func (s *Service) InstallMarketplace(ctx context.Context, packageID string, userID uuid.UUID) (installer.InstalledPackage, error) {
	return s.InstallReviewedMarketplace(ctx, packageID, "", userID)
}

// InstallReviewedMarketplace is InstallMarketplace bound to the digest the
// install review showed. A release published after the review changes what the
// listing offers, so a different digest answers ErrReviewExpired. An empty
// digest binds nothing.
func (s *Service) InstallReviewedMarketplace(ctx context.Context, packageID, digest string, userID uuid.UUID) (installer.InstalledPackage, error) {
	if _, err := s.installer.Get(ctx, packageID); err == nil {
		return installer.InstalledPackage{}, ErrAlreadyInstalled
	} else if !errors.Is(err, installer.ErrNotFound) {
		return installer.InstalledPackage{}, err
	}
	resolution, contributions, err := s.resolveMarketplace(ctx, packageID)
	if err != nil {
		return installer.InstalledPackage{}, err
	}
	if digest != "" && resolution.Digest != digest {
		return installer.InstalledPackage{}, ErrReviewExpired
	}
	installed, err := s.installer.Activate(ctx, Activation(resolution, resolution.Manifest, contributions, userID))
	if err != nil {
		return installer.InstalledPackage{}, mapActivationError(err)
	}
	s.reconcileWASMJobs(ctx, "install", installed.PackageID, resolution.Manifest)
	// The activation committed; a resync failure degrades the effective
	// catalog, which the contributions service already logged per
	// package, so it never fails the request.
	_ = s.resync(ctx)
	return installed, nil
}

// UpdateCheck resolves the latest artifact for an installed package. A
// custom package re-resolves its bound repository; a marketplace package
// refreshes the catalog first so the check reads a fresh listing.
func (s *Service) UpdateCheck(ctx context.Context, packageID string) (UpdateCheck, error) {
	installed, err := s.installer.Get(ctx, packageID)
	if err != nil {
		if errors.Is(err, installer.ErrNotFound) {
			return UpdateCheck{}, ErrNotInstalled
		}
		return UpdateCheck{}, err
	}
	check := UpdateCheck{Installed: installed, LastChecked: time.Now()}
	var resolution Resolution
	switch installed.SourceKind {
	case installer.SourceCustom:
		source, err := s.CustomSource(ctx, packageID)
		if err != nil {
			return UpdateCheck{}, err
		}
		resolution, err = s.ResolveCustom(ctx, source.RepositoryURL)
		if err != nil {
			return UpdateCheck{}, err
		}
	case installer.SourceMarketplace:
		if err := s.catalog.RefreshPackage(ctx, packageID); err != nil {
			return UpdateCheck{}, fmt.Errorf("%w: marketplace refresh failed", ErrUpstream)
		}
		listing, _, err := s.catalog.ListingFor(ctx, packageID)
		if err != nil {
			return UpdateCheck{}, err
		}
		resolution, err = s.resolveListing(ctx, listing)
		if err != nil {
			return UpdateCheck{}, err
		}
	default:
		return UpdateCheck{}, fmt.Errorf("package %s has no update plane", packageID)
	}
	// Both versions validated as SemVer before reaching their rows, so
	// an uncomparable pair is corrupt data, not a caller error.
	compare, ok := packagemanifest.CompareSemver(resolution.Manifest.PackageVersion, installed.Version)
	if !ok {
		return UpdateCheck{}, fmt.Errorf("installed version %q does not compare", installed.Version)
	}
	check.Available = compare > 0 || (compare == 0 && resolution.Digest != installed.Digest)
	check.UpToDate = !check.Available
	check.Resolution = resolution
	if check.Available {
		// Reading the artifact lets the review compare qualified
		// contribution IDs, which can change while paths stay put. The
		// bytes stay retained, so applying the update reuses them.
		if _, nested, err := s.materialize(ctx, resolution); err == nil {
			check.Contributions = nested
		}
		adoption, err := s.installer.PreviewAdoption(ctx, resolution.Manifest)
		if err != nil {
			return UpdateCheck{}, err
		}
		check.Adoption = adoption
	}
	return check, nil
}

// ApplyUpdate activates the digest an update check approved. The check
// re-resolves fresh, so a digest that no longer matches answers
// ErrDigestMismatch instead of installing stale bytes. A digest that
// already matches the installation answers the current package without
// activating.
func (s *Service) ApplyUpdate(ctx context.Context, packageID, digest string, userID uuid.UUID) (UpdateResult, error) {
	return s.ApplyConfirmedUpdate(ctx, packageID, digest, userID, UpdateConfirmation{})
}

// ApplyConfirmedUpdate is ApplyUpdate with the operator's confirmations from
// the update review.
func (s *Service) ApplyConfirmedUpdate(ctx context.Context, packageID, digest string, userID uuid.UUID, confirmation UpdateConfirmation) (UpdateResult, error) {
	check, err := s.UpdateCheck(ctx, packageID)
	if err != nil {
		return UpdateResult{}, err
	}
	if !check.Available {
		return UpdateResult{Installed: check.Installed}, nil
	}
	if check.Resolution.Digest != digest {
		return UpdateResult{}, ErrDigestMismatch
	}
	if check.Installed.SourceKind == installer.SourceCustom {
		if err := s.bindSource(ctx, check.Resolution, userID); err != nil {
			return UpdateResult{}, err
		}
	}
	ociManifest, contributions, err := s.materialize(ctx, check.Resolution)
	if err != nil {
		return UpdateResult{}, err
	}
	activation := Activation(check.Resolution, ociManifest, contributions, userID)
	// The check observed this installation. A removal or another update
	// that ran during materialization makes the activation stale, so it
	// must not reinstall the package or overwrite the newer activation.
	activation.Replaces = check.Installed.Digest
	activation.AdoptLegacy = confirmation.AdoptLegacy
	installed, err := s.installer.Activate(ctx, activation)
	if err != nil {
		if errors.Is(err, installer.ErrStale) {
			return UpdateResult{}, ErrDigestMismatch
		}
		return UpdateResult{}, mapActivationError(err)
	}
	if s.wasm != nil {
		s.wasm.Evict(ctx, check.Installed.Digest)
	}
	s.reconcileWASMJobs(ctx, "update", installed.PackageID, ociManifest)
	_ = s.resync(ctx)
	return UpdateResult{Installed: installed, Updated: true}, nil
}

// Rollback restores the previous activation.
func (s *Service) Rollback(ctx context.Context, packageID string, userID uuid.UUID) (installer.InstalledPackage, error) {
	previous, err := s.installer.Get(ctx, packageID)
	if err != nil {
		return installer.InstalledPackage{}, mapActivationError(err)
	}
	installed, err := s.installer.Rollback(ctx, packageID, userID)
	if err != nil {
		return installer.InstalledPackage{}, mapActivationError(err)
	}
	if s.wasm != nil {
		s.wasm.Evict(ctx, previous.Digest)
	}
	// The rollback committed above; without its manifest the job sync
	// cannot run, so a read failure logs and the restored activation
	// stands. The next lifecycle mutation re-syncs.
	manifest, err := s.installer.Manifest(ctx, packageID)
	if err != nil {
		s.log().ErrorContext(ctx, "package manifest read failed after rollback commit",
			"operation", "rollback", "package_id", packageID, "error", err)
	} else {
		s.reconcileWASMJobs(ctx, "rollback", packageID, manifest)
	}
	_ = s.resync(ctx)
	return installed, nil
}

// Remove deletes the installation and its contribution rows. Package
// bytes stay retained: rollback snapshots and reinstalls reference them,
// and no collector runs in this release. Execution state does not
// survive: the compiled module leaves the cache and the package's keys
// and job rows are deleted, so a reinstall starts clean.
func (s *Service) Remove(ctx context.Context, packageID string, userID uuid.UUID) error {
	previous, err := s.installer.Get(ctx, packageID)
	if err != nil {
		return mapActivationError(err)
	}
	if err := s.installer.Remove(ctx, packageID, userID); err != nil {
		return mapActivationError(err)
	}
	s.reconcileRemove(ctx, packageID, previous.Digest)
	_ = s.resync(ctx)
	return nil
}

func mapActivationError(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return ErrAlreadyInstalled
	}
	return err
}

// resolveListing resolves a marketplace listing through its pinned digest
// to a verified resolution. The listing carries identity and version for
// the cross-check; the published manifest supplies the rest.
func (s *Service) resolveListing(ctx context.Context, listing catalog.Listing) (Resolution, error) {
	if listing.Withdrawn {
		return Resolution{}, fmt.Errorf("%w: the publisher took every release down", ErrNoPublishedPackage)
	}
	repo, err := github.ParseRepositoryURL(listing.Repository)
	if err != nil {
		return Resolution{}, ErrNotGitHub
	}
	signer, trustState, err := s.provenance(ctx, repo, listing.Digest)
	if err != nil {
		return Resolution{}, err
	}
	return Resolution{
		listingIdentityOnly: true,
		Manifest: packagemanifest.Manifest{
			// Listing-derived manifests declare no version 2 features.
			APIVersion:     1,
			PackageID:      listing.PackageID,
			PackageVersion: listing.Version,
			Name:           listing.Name,
			Publisher:      packagemanifest.Publisher{ID: listing.Publisher.ID, Name: listing.Publisher.Name},
			Distribution:   packagemanifest.Distribution{OCI: listing.OCI},
			Tilecast:       packagemanifest.TilecastCompat{Version: listing.TilecastRange},
		},
		Digest:        listing.Digest,
		RegistryRef:   listing.OCI,
		Owner:         repo.Owner,
		Repo:          repo.Name,
		RepositoryURL: repo.URL(),
		Signer:        signer,
		Trust:         trustState,
		Compatible:    packages.AllowsTilecastRange(listing.TilecastRange, s.tilecastVersion),
	}, nil
}

// CustomSource reports the persisted binding for a package.
func (s *Service) CustomSource(ctx context.Context, packageID string) (CustomSource, error) {
	var source CustomSource
	var manifestJSON []byte
	err := s.db.QueryRow(ctx, `SELECT package_id,repository_owner,repository_name,
		repository_url,manifest,resolved_digest,resolved_at,added_at
		FROM custom_package_sources WHERE package_id=$1`, packageID).Scan(
		&source.PackageID, &source.Owner, &source.Name, &source.RepositoryURL,
		&manifestJSON, &source.ResolvedDigest, &source.ResolvedAt, &source.AddedAt)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return CustomSource{}, ErrNotInstalled
		}
		return CustomSource{}, err
	}
	if err := json.Unmarshal(manifestJSON, &source.Manifest); err != nil {
		return CustomSource{}, fmt.Errorf("custom source manifest is corrupt: %w", err)
	}
	return source, nil
}

// ListCustomSources reports every persisted binding in package ID order.
func (s *Service) ListCustomSources(ctx context.Context) ([]CustomSource, error) {
	rows, err := s.db.Query(ctx, `SELECT package_id,repository_owner,repository_name,
		repository_url,manifest,resolved_digest,resolved_at,added_at
		FROM custom_package_sources ORDER BY package_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []CustomSource{}
	for rows.Next() {
		var source CustomSource
		var manifestJSON []byte
		if err := rows.Scan(&source.PackageID, &source.Owner, &source.Name,
			&source.RepositoryURL, &manifestJSON, &source.ResolvedDigest,
			&source.ResolvedAt, &source.AddedAt); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(manifestJSON, &source.Manifest); err != nil {
			return nil, fmt.Errorf("custom source manifest is corrupt: %w", err)
		}
		out = append(out, source)
	}
	return out, rows.Err()
}

// CustomEntries joins custom sources with installation state for the
// plugin store. The source manifest names the entry; the installed row,
// when present, marks it installed.
func (s *Service) CustomEntries(ctx context.Context) ([]CustomEntry, error) {
	rows, err := s.db.Query(ctx, `SELECT s.package_id,s.repository_url,s.manifest,
		p.package_version IS NOT NULL,COALESCE(p.package_version,'')
		FROM custom_package_sources s
		LEFT JOIN installed_packages p USING (organization_id, package_id)
		ORDER BY s.package_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []CustomEntry{}
	for rows.Next() {
		var entry CustomEntry
		var manifestJSON []byte
		if err := rows.Scan(&entry.PackageID, &entry.RepositoryURL,
			&manifestJSON, &entry.Installed, &entry.InstalledVersion); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(manifestJSON, &entry.Manifest); err != nil {
			return nil, fmt.Errorf("custom source manifest is corrupt: %w", err)
		}
		out = append(out, entry)
	}
	return out, rows.Err()
}
