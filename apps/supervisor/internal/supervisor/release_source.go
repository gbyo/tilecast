package supervisor

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/release"
)

// ReleaseSource answers release questions from authenticated metadata.
// The production source refreshes TUF metadata for every question and
// verifies Server images with Sigstore. Nothing here trusts a registry
// tag, a GitHub release, or a caller.
type ReleaseSource interface {
	// Resolve returns the inventory the channel offers, or the pinned
	// version when pinned is not empty.
	Resolve(ctx context.Context, channel, pinned string) (release.Inventory, error)
	// Inventory returns the inventory of one listed version.
	Inventory(ctx context.Context, version string) (release.Inventory, error)
	// VerifyServer verifies the Server image provenance of an inventory
	// against its originating build commit.
	VerifyServer(ctx context.Context, inventory release.Inventory) (release.Provenance, error)
	VerifyPackage(ctx context.Context, inventory release.Inventory, platform string) error
}

// TUFSource is the production ReleaseSource.
type TUFSource struct {
	Repository release.Repository
	// Dir is /var/lib/tilecast/release. Its tuf and sigstore directories
	// hold verified metadata.
	Dir       string
	UserAgent string
}

func (t TUFSource) session(ctx context.Context) (*release.Session, error) {
	if err := os.MkdirAll(t.Dir, 0o700); err != nil {
		return nil, err
	}
	client, err := release.NewClient(t.Repository, filepath.Join(t.Dir, "tuf"), release.WithUserAgent(t.UserAgent))
	if err != nil {
		return nil, err
	}
	return client.Refresh(ctx)
}

// Resolve implements ReleaseSource.
func (t TUFSource) Resolve(ctx context.Context, channel, pinned string) (release.Inventory, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	session, err := t.session(ctx)
	if err != nil {
		return release.Inventory{}, err
	}
	return session.Resolve(channel, pinned)
}

// Inventory implements ReleaseSource.
func (t TUFSource) Inventory(ctx context.Context, version string) (release.Inventory, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	session, err := t.session(ctx)
	if err != nil {
		return release.Inventory{}, err
	}
	return session.Inventory(version)
}

// VerifyServer implements ReleaseSource.
func (t TUFSource) VerifyServer(ctx context.Context, inventory release.Inventory) (release.Provenance, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	verifier := release.NewImageVerifier(release.ServerImagePolicy(), release.OCIBundles{}, release.SigstorePublicGood(filepath.Join(t.Dir, "sigstore")))
	return verifier.VerifyForCommit(ctx, inventory.Server.Image, inventory.ServerCommit)
}

// VerifyPackage authenticates a Supervisor package for both installation and rollback.
func (t TUFSource) VerifyPackage(ctx context.Context, inventory release.Inventory, platform string) error {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	return release.VerifySupervisorPackage(ctx, nil, release.SigstorePublicGood(filepath.Join(t.Dir, "sigstore")), inventory, platform)
}

// unconfiguredSource answers every question with ErrNotConfigured. A
// build without a trust anchor uses it.
type unconfiguredSource struct{}

func (unconfiguredSource) Resolve(context.Context, string, string) (release.Inventory, error) {
	return release.Inventory{}, release.ErrNotConfigured
}

func (unconfiguredSource) Inventory(context.Context, string) (release.Inventory, error) {
	return release.Inventory{}, release.ErrNotConfigured
}

func (unconfiguredSource) VerifyServer(context.Context, release.Inventory) (release.Provenance, error) {
	return release.Provenance{}, release.ErrNotConfigured
}

func (unconfiguredSource) VerifyPackage(context.Context, release.Inventory, string) error {
	return release.ErrNotConfigured
}

// SetReleaseSource replaces the release source. main sets the TUF source;
// tests set a signed test repository or a fake.
func (s *Supervisor) SetReleaseSource(source ReleaseSource) { s.releases = source }

// ReleaseError is a stable, explainable release lookup failure.
type ReleaseError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// ClassifyRelease maps a release error to its stable code.
func ClassifyRelease(err error) ReleaseError { return classifyRelease(err) }

// classifyRelease maps release errors to stable codes and explanations
// that an administrator can act on.
func classifyRelease(err error) ReleaseError {
	switch {
	case errors.Is(err, release.ErrNotConfigured):
		return ReleaseError{"release_not_configured", "This build has no release trust anchor, so it cannot verify or install releases."}
	case errors.Is(err, release.ErrMetadataExpired):
		return ReleaseError{"metadata_expired", "The signed release metadata has expired. Check the host clock; if it is correct, the release repository is stale."}
	case errors.Is(err, release.ErrUnreachable):
		return ReleaseError{"metadata_unavailable", "The release repository could not be reached. Check the Internet connection of the host."}
	case errors.Is(err, release.ErrUnknownRelease):
		return ReleaseError{"unknown_release", "The signed release metadata does not list that release for this channel."}
	case errors.Is(err, release.ErrInvalidInventory):
		return ReleaseError{"verification_failed", "The release inventory does not pass validation."}
	case errors.Is(err, release.ErrProvenanceMissing), errors.Is(err, release.ErrProvenanceInvalid):
		return ReleaseError{"provenance_failed", "The Server image attestation does not match the Tilecast release workflow and the signed build commit."}
	case errors.Is(err, release.ErrSigstoreUnavailable):
		return ReleaseError{"metadata_unavailable", "The Sigstore trust root could not be refreshed, so the Server image cannot be verified now."}
	case errors.Is(err, release.ErrMetadataInvalid):
		return ReleaseError{"verification_failed", "The signed release metadata does not verify. Nothing was changed."}
	default:
		return ReleaseError{"release_check_failed", "The release check failed."}
	}
}
