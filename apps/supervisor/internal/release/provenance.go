package release

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	ocispec "github.com/opencontainers/image-spec/specs-go/v1"
	"github.com/sigstore/sigstore-go/pkg/bundle"
	"github.com/sigstore/sigstore-go/pkg/fulcio/certificate"
	"github.com/sigstore/sigstore-go/pkg/root"
	"github.com/sigstore/sigstore-go/pkg/tuf"
	"github.com/sigstore/sigstore-go/pkg/verify"
	"oras.land/oras-go/v2/content"
	"oras.land/oras-go/v2/errdef"
	"oras.land/oras-go/v2/registry/remote"
	"oras.land/oras-go/v2/registry/remote/auth"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
)

// Errors of image provenance verification.
var (
	// ErrProvenanceMissing answers an image with no Sigstore bundle.
	ErrProvenanceMissing = errors.New("the image has no Sigstore attestation")
	// ErrProvenanceInvalid answers bundles that exist and do not verify
	// against the policy.
	ErrProvenanceInvalid = errors.New("the image attestation does not verify")
	// ErrSigstoreUnavailable answers verification without the Sigstore
	// trust root. The Supervisor fails closed.
	ErrSigstoreUnavailable = errors.New("the Sigstore trust root is unavailable")
)

const (
	githubActionsIssuer = "https://token.actions.githubusercontent.com"
	// slsaProvenanceV1 is the predicate actions/attest-build-provenance
	// writes.
	slsaProvenanceV1 = "https://slsa.dev/provenance/v1"
	// bundleMediaTypePrefix matches every Sigstore bundle version.
	bundleMediaTypePrefix = "application/vnd.dev.sigstore.bundle"
	maxBundleBytes        = 1 << 20
	maxReferrers          = 32
)

// ImagePolicy is who may publish an image. The Fulcio certificate binds
// these values to the GitHub Actions run that signed.
type ImagePolicy struct {
	// Repository is the only image repository the policy accepts.
	Repository string
	Issuer     string
	// SubjectAlternativeName is the workflow that built the image, at the
	// ref it must run from. For a reusable workflow this is the called
	// workflow.
	SubjectAlternativeName string
	// Extensions are further Fulcio certificate values that must match
	// exactly, such as the source repository and the top-level workflow.
	Extensions    certificate.Extensions
	PredicateType string
}

// ServerImagePolicy is the publisher of Tilecast Server release images:
// server-release.yml, called by the coordinated release workflow on main
// in gbyo/tilecast. A Development image from server-image.yml does not
// match.
func ServerImagePolicy() ImagePolicy {
	return ImagePolicy{
		Repository:             "ghcr.io/gbyo/tilecast-server",
		Issuer:                 githubActionsIssuer,
		SubjectAlternativeName: "https://github.com/gbyo/tilecast/.github/workflows/server-release.yml@refs/heads/main",
		Extensions: certificate.Extensions{
			SourceRepositoryURI: "https://github.com/gbyo/tilecast",
			BuildConfigURI:      "https://github.com/gbyo/tilecast/.github/workflows/release.yml@refs/heads/main",
		},
		PredicateType: slsaProvenanceV1,
	}
}

// SupervisorPackagePolicy authenticates only packages from the coordinated
// release workflow. A manual package build is not a coordinated release.
func SupervisorPackagePolicy() ImagePolicy {
	return ImagePolicy{
		Issuer:                 githubActionsIssuer,
		SubjectAlternativeName: "https://github.com/gbyo/tilecast/.github/workflows/supervisor-release.yml@refs/heads/main",
		Extensions: certificate.Extensions{
			SourceRepositoryURI:        "https://github.com/gbyo/tilecast",
			SourceRepositoryIdentifier: "1298598207",
			SourceRepositoryRef:        "refs/heads/main",
			BuildConfigURI:             "https://github.com/gbyo/tilecast/.github/workflows/release.yml@refs/heads/main",
			RunnerEnvironment:          "github-hosted",
		},
		PredicateType: slsaProvenanceV1,
	}
}

// VerifySupervisorPackage checks the bundle of the exact TUF-authenticated
// package digest and release commit. The source cannot choose a bundle host.
// The package bytes are separately checked against this same digest by the
// downloader and again by the executor.
func VerifySupervisorPackage(ctx context.Context, client *http.Client, trusted TrustedMaterialSource, inventory Inventory, platform string) error {
	pkg := inventory.Package(platform)
	if pkg == nil || !commitPattern.MatchString(inventory.Commit) ||
		pkg.URL != SupervisorPackageURL(inventory.Version, platform) || !sha256Pattern.MatchString(pkg.SHA256) {
		return fmt.Errorf("%w: invalid Supervisor package identity", ErrProvenanceInvalid)
	}
	if client == nil {
		client = &http.Client{Timeout: 60 * time.Second}
	}
	checked := *client
	checked.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= 5 || req.URL.Scheme != "https" || req.URL.User != nil ||
			(req.URL.Host != "github.com" && req.URL.Host != "release-assets.githubusercontent.com" && req.URL.Host != "objects.githubusercontent.com") {
			return fmt.Errorf("%w: unexpected package bundle redirect", ErrProvenanceInvalid)
		}
		return nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, pkg.URL+".sigstore.json", nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "tilecast-supervisor")
	response, err := checked.Do(req)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("%w: Supervisor package bundle HTTP %d", ErrProvenanceMissing, response.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, maxBundleBytes+1))
	if err != nil {
		return err
	}
	if len(data) > maxBundleBytes {
		return fmt.Errorf("%w: Supervisor package bundle too large", ErrProvenanceInvalid)
	}
	var entity bundle.Bundle
	if err := entity.UnmarshalJSON(data); err != nil {
		return fmt.Errorf("%w: %v", ErrProvenanceInvalid, err)
	}
	material, err := trusted(ctx)
	if err != nil || material == nil {
		return fmt.Errorf("%w: %v", ErrSigstoreUnavailable, err)
	}
	verifier := NewImageVerifier(SupervisorPackagePolicy(), nil, nil)
	provenance, err := verifier.VerifyEntity(material, &entity, "sha256:"+pkg.SHA256)
	if err != nil {
		return err
	}
	return provenance.verifySourceCommit(inventory.Commit)
}

// Provenance is the verified origin of an image.
type Provenance struct {
	Image          string    `json:"image"`
	Signer         string    `json:"signer"`
	SourceCommit   string    `json:"sourceCommit,omitempty"`
	PredicateType  string    `json:"predicateType"`
	IntegratedTime time.Time `json:"integratedTime"`
}

// BundleSource returns the Sigstore bundles attached to an image digest.
type BundleSource interface {
	Bundles(ctx context.Context, repository, digest string) ([][]byte, error)
}

// TrustedMaterialSource returns the Sigstore trust root.
type TrustedMaterialSource func(ctx context.Context) (root.TrustedMaterial, error)

// SigstorePublicGood fetches the Sigstore public-good trust root through
// Sigstore's own TUF repository and caches it below dir.
func SigstorePublicGood(dir string) TrustedMaterialSource {
	return func(ctx context.Context) (root.TrustedMaterial, error) {
		if err := ensurePrivateDir(dir); err != nil {
			return nil, err
		}
		options := tuf.DefaultOptions().WithCachePath(dir).WithContext(ctx)
		trusted, err := root.FetchTrustedRootWithOptions(options)
		if err != nil {
			return nil, err
		}
		return trusted, nil
	}
}

// ImageVerifier checks that a digest-pinned image carries a valid Sigstore
// attestation from the publisher in its policy.
type ImageVerifier struct {
	policy  ImagePolicy
	bundles BundleSource
	trusted TrustedMaterialSource
}

// NewImageVerifier returns a verifier for policy.
func NewImageVerifier(policy ImagePolicy, bundles BundleSource, trusted TrustedMaterialSource) *ImageVerifier {
	return &ImageVerifier{policy: policy, bundles: bundles, trusted: trusted}
}

// Verify checks image, a fully qualified reference pinned to a sha256
// digest. It returns the provenance of the first bundle that verifies.
func (v *ImageVerifier) Verify(ctx context.Context, image string) (Provenance, error) {
	return v.verify(ctx, image, "")
}

// VerifyForCommit accepts only an attestation of the originating build
// commit authenticated by the signed inventory. A missing source commit
// is not proof of that build. Other valid attestations cannot mask a match.
func (v *ImageVerifier) VerifyForCommit(ctx context.Context, image, commit string) (Provenance, error) {
	if !commitPattern.MatchString(commit) {
		return Provenance{}, fmt.Errorf("%w: expected source commit must be a full lowercase Git commit", ErrProvenanceInvalid)
	}
	return v.verify(ctx, image, commit)
}

func (v *ImageVerifier) verify(ctx context.Context, image, commit string) (Provenance, error) {
	if err := deployment.PinnedReference(image); err != nil {
		return Provenance{}, fmt.Errorf("%w: %v", ErrProvenanceInvalid, err)
	}
	repository, digest := deployment.Repository(image), deployment.Digest(image)
	if repository != v.policy.Repository {
		return Provenance{}, fmt.Errorf("%w: %s is not the approved repository %s", ErrProvenanceInvalid, repository, v.policy.Repository)
	}
	raw, err := v.bundles.Bundles(ctx, repository, digest)
	if err != nil {
		return Provenance{}, err
	}
	if len(raw) == 0 {
		return Provenance{}, fmt.Errorf("%w: %s", ErrProvenanceMissing, image)
	}
	trusted, err := v.trusted(ctx)
	if err != nil || trusted == nil {
		return Provenance{}, fmt.Errorf("%w: %v", ErrSigstoreUnavailable, err)
	}
	var problems []string
	for _, data := range raw {
		var entity bundle.Bundle
		if err := entity.UnmarshalJSON(data); err != nil {
			problems = append(problems, "a bundle is not valid: "+err.Error())
			continue
		}
		provenance, err := v.VerifyEntity(trusted, &entity, digest)
		if err == nil && commit != "" {
			err = provenance.verifySourceCommit(commit)
		}
		if err == nil {
			provenance.Image = image
			return provenance, nil
		}
		problems = append(problems, err.Error())
	}
	return Provenance{}, fmt.Errorf("%w: %s", ErrProvenanceInvalid, strings.Join(problems, "; "))
}

func (p Provenance) verifySourceCommit(commit string) error {
	if p.SourceCommit != commit {
		return fmt.Errorf("%w: the artifact attestation names source commit %q, but the signed inventory names %s", ErrProvenanceInvalid, p.SourceCommit, commit)
	}
	return nil
}

// VerifyEntity verifies one signed entity for digest (sha256:<hex>).
func (v *ImageVerifier) VerifyEntity(trusted root.TrustedMaterial, entity verify.SignedEntity, digest string) (Provenance, error) {
	algorithm, encoded, _ := strings.Cut(digest, ":")
	value, err := hex.DecodeString(encoded)
	if algorithm != "sha256" || err != nil || len(value) != 32 {
		return Provenance{}, fmt.Errorf("%w: digest %q is not sha256", ErrProvenanceInvalid, digest)
	}
	verifier, err := verify.NewVerifier(trusted, verify.WithTransparencyLog(1), verify.WithObserverTimestamps(1))
	if err != nil {
		return Provenance{}, fmt.Errorf("attestation verifier: %w", err)
	}
	san, err := verify.NewSANMatcher(v.policy.SubjectAlternativeName, "")
	if err != nil {
		return Provenance{}, err
	}
	issuer, err := verify.NewIssuerMatcher(v.policy.Issuer, "")
	if err != nil {
		return Provenance{}, err
	}
	identity, err := verify.NewCertificateIdentity(san, issuer, v.policy.Extensions)
	if err != nil {
		return Provenance{}, err
	}
	result, err := verifier.Verify(entity, verify.NewPolicy(
		verify.WithArtifactDigest(algorithm, value),
		verify.WithCertificateIdentity(identity),
	))
	if err != nil {
		return Provenance{}, fmt.Errorf("%w: %v", ErrProvenanceInvalid, err)
	}
	if result.Statement == nil {
		return Provenance{}, fmt.Errorf("%w: the bundle is not an in-toto attestation", ErrProvenanceInvalid)
	}
	if v.policy.PredicateType != "" && result.Statement.GetPredicateType() != v.policy.PredicateType {
		return Provenance{}, fmt.Errorf("%w: predicate %q is not %q", ErrProvenanceInvalid, result.Statement.GetPredicateType(), v.policy.PredicateType)
	}
	provenance := Provenance{PredicateType: result.Statement.GetPredicateType()}
	if result.Signature != nil && result.Signature.Certificate != nil {
		provenance.Signer = result.Signature.Certificate.SubjectAlternativeName
		provenance.SourceCommit = result.Signature.Certificate.SourceRepositoryDigest
	}
	for _, timestamp := range result.VerifiedTimestamps {
		if provenance.IntegratedTime.IsZero() || timestamp.Timestamp.Before(provenance.IntegratedTime) {
			provenance.IntegratedTime = timestamp.Timestamp.UTC()
		}
	}
	return provenance, nil
}

// OCIBundles reads Sigstore bundles that are attached to an image as OCI
// referrers, as actions/attest-build-provenance pushes them. It uses ORAS,
// which falls back to the referrers tag schema on registries without the
// referrers API.
type OCIBundles struct {
	// PlainHTTP allows a cleartext registry. Tests only.
	PlainHTTP bool
	Client    *http.Client
}

// Bundles returns at most 32 bundles, each at most 1 MiB.
func (o OCIBundles) Bundles(ctx context.Context, repository, digest string) ([][]byte, error) {
	repo, err := remote.NewRepository(repository)
	if err != nil {
		return nil, fmt.Errorf("registry repository %s: %w", repository, err)
	}
	repo.PlainHTTP = o.PlainHTTP
	client := o.Client
	if client == nil {
		client = &http.Client{Timeout: 60 * time.Second}
	}
	repo.Client = &auth.Client{Client: client, Cache: auth.NewCache()}
	subject, err := repo.Resolve(ctx, digest)
	if errors.Is(err, errdef.ErrNotFound) {
		// The release names an image that the registry does not have, so
		// it has no attestation either.
		return nil, fmt.Errorf("%w: %s@%s is not in the registry", ErrProvenanceMissing, repository, digest)
	}
	if err != nil {
		return nil, fmt.Errorf("resolve %s@%s: %w", repository, digest, err)
	}
	var referrers []ocispec.Descriptor
	err = repo.Referrers(ctx, subject, "", func(page []ocispec.Descriptor) error {
		for _, descriptor := range page {
			if strings.HasPrefix(descriptor.ArtifactType, bundleMediaTypePrefix) {
				referrers = append(referrers, descriptor)
			}
		}
		if len(referrers) > maxReferrers {
			return fmt.Errorf("more than %d attestations", maxReferrers)
		}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("list attestations of %s@%s: %w", repository, digest, err)
	}
	var bundles [][]byte
	for _, descriptor := range referrers {
		if descriptor.Size > maxBundleBytes {
			continue
		}
		manifestBytes, err := content.FetchAll(ctx, repo, descriptor)
		if err != nil {
			return nil, fmt.Errorf("fetch attestation manifest %s: %w", descriptor.Digest, err)
		}
		var manifest ocispec.Manifest
		if err := json.Unmarshal(manifestBytes, &manifest); err != nil || len(manifest.Layers) == 0 {
			continue
		}
		layer := manifest.Layers[0]
		if !strings.HasPrefix(layer.MediaType, bundleMediaTypePrefix) || layer.Size > maxBundleBytes {
			continue
		}
		data, err := content.FetchAll(ctx, repo.Blobs(), layer)
		if err != nil {
			return nil, fmt.Errorf("fetch attestation %s: %w", layer.Digest, err)
		}
		bundles = append(bundles, data)
	}
	return bundles, nil
}
