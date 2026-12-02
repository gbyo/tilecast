package updates

import (
	"context"
	"errors"
	"os"
	"path/filepath"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

var ErrEdgeInstallReleaseUnavailable = errors.New("cached Stable Edge release is unavailable")

// InstallableEdgeRelease describes one cached release. The envelope is kept
// byte-for-byte because the release signature covers its exact encoding.
type InstallableEdgeRelease struct {
	ID           uuid.UUID
	Architecture string
	VersionName  string
	VersionCode  int64
	SizeBytes    int64
	SHA256       string
	Envelope     []byte
	Signature    string
	path         string
}

const installableEdgeQuery = `SELECT id,architecture,version_name,version_code,apk_size,apk_sha256,manifest_bytes,manifest_signature
	FROM player_releases WHERE player_family='edge' AND channel='stable' AND verification_status='verified' AND cache_status='cached'`

// LatestInstallableEdge selects a release for a machine with no device
// credential. Both manually imported and provider releases use this cache.
func (s *Service) LatestInstallableEdge(ctx context.Context, architecture string) (InstallableEdgeRelease, error) {
	if !EnvelopeArchitectures[architecture] {
		return InstallableEdgeRelease{}, ErrEdgeInstallReleaseUnavailable
	}
	rows, err := s.db.Query(ctx, installableEdgeQuery+
		` AND architecture=$1 ORDER BY version_code DESC, id`, architecture)
	if err != nil {
		return InstallableEdgeRelease{}, err
	}
	defer rows.Close()
	for rows.Next() {
		release, err := s.readInstallableEdge(rows)
		if err == nil {
			return release, nil
		}
		if !errors.Is(err, ErrEdgeInstallReleaseUnavailable) {
			return InstallableEdgeRelease{}, err
		}
	}
	if err := rows.Err(); err != nil {
		return InstallableEdgeRelease{}, err
	}
	return InstallableEdgeRelease{}, ErrEdgeInstallReleaseUnavailable
}

// InstallableEdgeByID never reselects the latest release. A purge can make a
// selected release unavailable, but cannot substitute a different release.
func (s *Service) InstallableEdgeByID(ctx context.Context, id uuid.UUID) (InstallableEdgeRelease, error) {
	return s.readInstallableEdge(s.db.QueryRow(ctx, installableEdgeQuery+` AND id=$1`, id))
}

func (s *Service) readInstallableEdge(row pgx.Row) (InstallableEdgeRelease, error) {
	var release InstallableEdgeRelease
	err := row.Scan(&release.ID, &release.Architecture, &release.VersionName, &release.VersionCode,
		&release.SizeBytes, &release.SHA256, &release.Envelope, &release.Signature)
	if errors.Is(err, pgx.ErrNoRows) {
		return InstallableEdgeRelease{}, ErrEdgeInstallReleaseUnavailable
	}
	if err != nil {
		return InstallableEdgeRelease{}, err
	}
	// Check the signed envelope against the cache record. The cache already
	// verified the archive bytes when it admitted the artifact.
	manifest, err := ParseAndVerifyManifest(release.Envelope, []byte(release.Signature), s.key)
	if err != nil || manifest.NormalizedFamily() != FamilyEdge || manifest.Channel != "stable" ||
		manifest.Architecture() != release.Architecture || manifest.VersionName != release.VersionName ||
		manifest.VersionCode != release.VersionCode || manifest.ArtifactSize() != release.SizeBytes ||
		manifest.ArtifactHash() != release.SHA256 {
		return InstallableEdgeRelease{}, ErrEdgeInstallReleaseUnavailable
	}
	release.path = filepath.Join(s.root, release.ID.String()+artifactSuffix(FamilyEdge))
	info, err := os.Lstat(release.path)
	if err != nil || !info.Mode().IsRegular() || info.Size() != release.SizeBytes {
		return InstallableEdgeRelease{}, ErrEdgeInstallReleaseUnavailable
	}
	return release, nil
}

// OpenArchive holds one file descriptor across a range request. A concurrent
// purge can unlink the file while an already-open download finishes.
func (r InstallableEdgeRelease) OpenArchive() (*os.File, error) {
	file, err := os.Open(r.path)
	if err != nil {
		return nil, err
	}
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() != r.SizeBytes {
		_ = file.Close()
		return nil, ErrEdgeInstallReleaseUnavailable
	}
	return file, nil
}
