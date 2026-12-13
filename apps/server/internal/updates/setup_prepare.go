package updates

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// ErrNoSetupCandidate means the release list has no Stable Player for the
// requested device.
var ErrNoSetupCandidate = errors.New("no Stable Player release is listed for this device")

// CacheTimeout bounds one release download, from claim to verified file.
const CacheTimeout = 15 * time.Minute

// AbandonedCacheAge is how long a download claim can go without progress
// before no worker can still hold it. Progress writes refresh the claim, and
// a worker gives up after CacheTimeout, so an older claim was left by a
// Server that stopped mid-download and may be claimed again.
const AbandonedCacheAge = CacheTimeout + time.Minute

// SetupCandidate is the newest listed Stable release that setup can cache for
// one device. Its cache state says whether a download is needed.
type SetupCandidate struct {
	ID                 uuid.UUID
	VersionName        string
	SizeBytes          int64
	DownloadedBytes    int64
	CacheStatus        string
	VerificationStatus string
	// Abandoned marks a download claim that no worker holds any more.
	Abandoned bool
}

// SetupFamilyArchitectures lists the devices setup can prepare. Android has
// one universal artifact, so it takes no architecture.
var SetupFamilyArchitectures = map[string][]string{
	FamilyAndroid: {""},
	FamilyWindows: {"x86_64", "aarch64"},
	FamilyEdge:    {"x86_64", "aarch64"},
}

// ValidSetupDevice reports whether setup can prepare this family and
// architecture.
func ValidSetupDevice(family, architecture string) bool {
	for _, candidate := range SetupFamilyArchitectures[family] {
		if candidate == architecture {
			return true
		}
	}
	return false
}

// LatestSetupCandidate selects the newest Stable release for a device. It
// never selects a Beta, so setup installs what a new screen should run.
func (s *Service) LatestSetupCandidate(ctx context.Context, family, architecture string) (SetupCandidate, error) {
	if !ValidSetupDevice(family, architecture) {
		return SetupCandidate{}, ErrNoSetupCandidate
	}
	var candidate SetupCandidate
	err := s.db.QueryRow(ctx, `SELECT id,version_name,apk_size,cache_downloaded_bytes,cache_status,verification_status,
			cache_status='downloading' AND updated_at < now() - make_interval(secs => $3)
		FROM player_releases
		WHERE channel='stable' AND player_family=$1 AND ($2='' OR architecture=$2)
		ORDER BY version_code DESC, id LIMIT 1`, family, architecture, AbandonedCacheAge.Seconds()).
		Scan(&candidate.ID, &candidate.VersionName, &candidate.SizeBytes, &candidate.DownloadedBytes, &candidate.CacheStatus, &candidate.VerificationStatus, &candidate.Abandoned)
	if errors.Is(err, pgx.ErrNoRows) {
		return SetupCandidate{}, ErrNoSetupCandidate
	}
	return candidate, err
}

// SetupReady reports whether a Stable, verified Player for the device is
// already cached and installable.
func (s *Service) SetupReady(ctx context.Context, family, architecture string) (bool, error) {
	if family == FamilyEdge {
		_, err := s.LatestInstallableEdge(ctx, architecture)
		if errors.Is(err, ErrEdgeInstallReleaseUnavailable) {
			return false, nil
		}
		return err == nil, err
	}
	releases, err := s.SetupReleases(ctx)
	if err != nil {
		return false, err
	}
	for _, release := range releases {
		if release.Family == family && (architecture == "" || release.Architecture == architecture) {
			return true, nil
		}
	}
	return false, nil
}
