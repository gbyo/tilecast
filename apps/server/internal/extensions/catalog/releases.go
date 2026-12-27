package catalog

import (
	"context"
	"errors"
	"log/slog"
	"net/url"
	"slices"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/tilecast/tilecast/apps/server/internal/extensions/packages"
	"github.com/tilecast/tilecast/apps/server/internal/ghrepo"
	packagemanifest "github.com/tilecast/tilecast/packages/package-sdk/go/package"
)

const (
	// maxReleaseChecks bounds the releases one refresh verifies for one
	// listing. The newest go first and later refreshes take the rest, so a
	// long history never spends the GitHub request budget at once.
	maxReleaseChecks = 10
	// releaseSettling is how long after its publication an unverified release
	// is checked on every refresh. GitHub announces a release before its
	// workflow has published and attested the package.
	releaseSettling = 24 * time.Hour
	// releaseRecheck is how often an older unverified release is checked.
	releaseRecheck = 24 * time.Hour
	// maxProblem bounds a stored verification error.
	maxProblem = 512
	// maxTag is the longest release tag the history stores. An OCI tag holds
	// 128 characters, so a longer one could never install.
	maxTag = 256
	// backgroundReleaseTimeout bounds one listing in a catalog refresh.
	backgroundReleaseTimeout = 2 * time.Minute
	// requestReleaseTimeout bounds an update check, which answers inside the
	// server's write timeout.
	requestReleaseTimeout = 20 * time.Second
)

// ErrReleaseUnavailable answers a release that cannot install: it holds no
// valid package, no published artifact, or no verifying provenance.
var ErrReleaseUnavailable = errors.New("release has no verified package")

// errReleasesPending says one refresh did not reach every release that could
// change the offer.
var errReleasesPending = errors.New("not every newer release has been checked yet")

// PublishedRelease is one release GitHub lists for a repository.
type PublishedRelease struct {
	Tag         string
	PublishedAt time.Time
}

// Release is one verified release of a listed package.
type Release struct {
	Version string
	Tag     string
	// ManifestAPI is the package manifest version the release declares. A
	// server older than the release may not know it.
	ManifestAPI   int
	TilecastRange string
	OCI           string
	Digest        string
	PublishedAt   time.Time
}

// SupportedBy reports whether a server of this version can load and run the
// release.
func (r Release) SupportedBy(serverVersion string) bool {
	return slices.Contains(packagemanifest.SupportedAPIVersions, r.ManifestAPI) &&
		packages.AllowsTilecastRange(r.TilecastRange, serverVersion)
}

// ReleaseURL is the page of one release on GitHub.
func ReleaseURL(repository, tag string) string {
	repo, err := ghrepo.ParseRepositoryURL(repository)
	if err != nil {
		return repository
	}
	return repo.URL() + "/releases/tag/" + url.PathEscape(tag)
}

// ReleaseSource reads what a listed repository publishes. The package pipeline
// implements it, so a release enters the history through the same checks an
// installation makes.
type ReleaseSource interface {
	// PublishedReleases lists the published releases, newest first, without
	// drafts and prereleases.
	PublishedReleases(ctx context.Context, repository string) ([]PublishedRelease, error)
	// VerifyRelease answers the verified package of one release. An error
	// that wraps ErrReleaseUnavailable says the release cannot install; any
	// other error says it could not be checked now.
	VerifyRelease(ctx context.Context, listing Listing, release PublishedRelease) (Release, error)
}

// SetReleaseSource wires the release history after construction, because the
// pipeline that verifies releases reads listings from this service. Without a
// source, each listing offers the release the catalog names.
func (s *Service) SetReleaseSource(source ReleaseSource, serverVersion string, logger *slog.Logger) {
	s.releases = source
	s.serverVersion = serverVersion
	s.logger = logger
}

// Offer returns the listing as a server of this version offers it: the newest
// release it supports, with the whole history attached. When it supports none,
// the listing names the newest release and stays incompatible. A listing with
// no known releases keeps the one the catalog names.
func Offer(listing Listing, releases []Release, serverVersion string) Listing {
	if len(releases) == 0 {
		return listing
	}
	releases = slices.Clone(releases)
	slices.SortStableFunc(releases, func(a, b Release) int {
		if order, ok := packagemanifest.CompareSemver(b.Version, a.Version); ok && order != 0 {
			return order
		}
		return b.PublishedAt.Compare(a.PublishedAt)
	})
	releases = slices.CompactFunc(releases, func(a, b Release) bool { return a.Version == b.Version })
	offered := releases[0]
	for _, release := range releases {
		if release.SupportedBy(serverVersion) {
			offered = release
			break
		}
	}
	listing.Version = offered.Version
	listing.TilecastRange = offered.TilecastRange
	listing.OCI = offered.OCI
	listing.Digest = offered.Digest
	listing.Releases = releases
	return listing
}

// refreshReleases brings one listing's history up to date: it verifies new
// releases, retries unverified ones, and marks the ones the publisher took
// down. Each result is stored at once, so a refresh that ends early keeps its
// progress. It fails when a release newer than the newest one this server can
// run could not be checked, because the offer may then be out of date.
func (s *Service) refreshReleases(ctx context.Context, listing Listing) error {
	if s.releases == nil {
		return nil
	}
	unlock, err := s.lockReleases(ctx, listing.PackageID)
	if err != nil {
		return err
	}
	defer unlock()
	all, err := s.releases.PublishedReleases(ctx, listing.Repository)
	if err != nil {
		return err
	}
	published := make([]PublishedRelease, 0, len(all))
	tags := make([]string, 0, len(all))
	for _, release := range all {
		if utf8.RuneCountInString(release.Tag) > maxTag {
			continue
		}
		published = append(published, release)
		tags = append(tags, release.Tag)
	}
	// A verified release that was taken down keeps its row. It tells a
	// withdrawn release from one that was never read, and it keeps the
	// recorded digest if the release returns.
	if _, err := s.db.Exec(ctx, `DELETE FROM marketplace_release_cache
		WHERE package_id=$1 AND (repository<>$2 OR version='' AND NOT (tag=ANY($3)))`,
		listing.PackageID, listing.Repository, tags); err != nil {
		return err
	}
	if _, err := s.db.Exec(ctx, `UPDATE marketplace_release_cache SET withdrawn=NOT (tag=ANY($2))
		WHERE package_id=$1`, listing.PackageID, tags); err != nil {
		return err
	}
	known, err := s.checkedReleases(ctx, listing.PackageID)
	if err != nil {
		return err
	}
	now := time.Now()
	checks := 0
	// Publication order stands in for version order: once a release this
	// server can run is known, what was published before it cannot hide an
	// update.
	found := false
	var incomplete error
	for _, release := range published {
		if previous, ok := known[release.Tag]; ok {
			settled := now.Sub(release.PublishedAt) > releaseSettling
			if previous.verified || settled && now.Sub(previous.at) < releaseRecheck {
				found = found || previous.verified && previous.release.SupportedBy(s.serverVersion)
				continue
			}
		}
		if checks == maxReleaseChecks {
			if !found && incomplete == nil {
				incomplete = errReleasesPending
			}
			break
		}
		checks++
		verified, err := s.releases.VerifyRelease(ctx, listing, release)
		problem := ""
		if errors.Is(err, ErrReleaseUnavailable) {
			verified, problem = Release{}, err.Error()
			s.log().WarnContext(ctx, "marketplace release is not offered",
				"package_id", listing.PackageID, "release", release.Tag, "error", err)
		} else if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if !found && incomplete == nil {
				incomplete = err
			}
			s.log().WarnContext(ctx, "marketplace release could not be checked",
				"package_id", listing.PackageID, "release", release.Tag, "error", err)
			continue
		}
		if err := s.storeRelease(ctx, listing, release, verified, problem); err != nil {
			return err
		}
		found = found || problem == "" && verified.SupportedBy(s.serverVersion)
	}
	return incomplete
}

// lockReleases serialises the refreshes of one listing, so a slow repository
// never holds back another. A caller that gives up stops waiting.
func (s *Service) lockReleases(ctx context.Context, packageID string) (func(), error) {
	value, _ := s.releaseLocks.LoadOrStore(packageID, make(chan struct{}, 1))
	lock := value.(chan struct{})
	select {
	case lock <- struct{}{}:
		return func() { <-lock }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

type releaseCheck struct {
	verified bool
	// release holds what decides whether a server supports it.
	release Release
	at      time.Time
}

func (s *Service) checkedReleases(ctx context.Context, packageID string) (map[string]releaseCheck, error) {
	rows, err := s.db.Query(ctx, `SELECT tag,version<>'',manifest_api,tilecast_range,checked_at
		FROM marketplace_release_cache WHERE package_id=$1`, packageID)
	if err != nil {
		return nil, err
	}
	known := map[string]releaseCheck{}
	var tag string
	var check releaseCheck
	_, err = pgx.ForEachRow(rows, []any{&tag, &check.verified, &check.release.ManifestAPI,
		&check.release.TilecastRange, &check.at}, func() error {
		known[tag] = check
		return nil
	})
	return known, err
}

func (s *Service) storeRelease(ctx context.Context, listing Listing, published PublishedRelease, release Release, problem string) error {
	if runes := []rune(problem); len(runes) > maxProblem {
		problem = string(runes[:maxProblem])
	}
	_, err := s.db.Exec(ctx, `INSERT INTO marketplace_release_cache(
		organization_id,package_id,repository,tag,published_at,version,manifest_api,
		tilecast_range,oci,digest,problem,checked_at)
		SELECT id,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now() FROM organization_settings WHERE singleton
		ON CONFLICT (organization_id,package_id,tag) DO UPDATE SET
		published_at=EXCLUDED.published_at,version=EXCLUDED.version,
		manifest_api=EXCLUDED.manifest_api,tilecast_range=EXCLUDED.tilecast_range,
		oci=EXCLUDED.oci,digest=EXCLUDED.digest,problem=EXCLUDED.problem,checked_at=now()`,
		listing.PackageID, listing.Repository, published.Tag,
		pgtype.Timestamptz{Time: published.PublishedAt, Valid: !published.PublishedAt.IsZero()},
		release.Version, release.ManifestAPI, release.TilecastRange, release.OCI, release.Digest, problem)
	return err
}

// withReleases applies the stored history to a document's listings. A history
// read from another repository belongs to an earlier listing and is ignored. A
// listing whose every verified release was taken down is marked withdrawn.
func (s *Service) withReleases(ctx context.Context, document Document) (Document, error) {
	if s.releases == nil || len(document.Listings) == 0 {
		return document, nil
	}
	rows, err := s.db.Query(ctx, `SELECT package_id,repository,tag,published_at,version,
		manifest_api,tilecast_range,oci,digest,withdrawn
		FROM marketplace_release_cache WHERE version<>''`)
	if err != nil {
		return Document{}, err
	}
	type source struct{ packageID, repository string }
	histories := map[source][]Release{}
	withdrawn := map[source]bool{}
	var gone bool
	var from source
	var release Release
	var publishedAt pgtype.Timestamptz
	if _, err := pgx.ForEachRow(rows, []any{&from.packageID, &from.repository, &release.Tag, &publishedAt,
		&release.Version, &release.ManifestAPI, &release.TilecastRange, &release.OCI, &release.Digest, &gone}, func() error {
		release.PublishedAt = publishedAt.Time
		if gone {
			withdrawn[from] = true
			return nil
		}
		histories[from] = append(histories[from], release)
		return nil
	}); err != nil {
		return Document{}, err
	}
	listings := make([]Listing, len(document.Listings))
	for index, listing := range document.Listings {
		key := source{listing.PackageID, listing.Repository}
		listings[index] = Offer(listing, histories[key], s.serverVersion)
		listings[index].Withdrawn = withdrawn[key] && len(histories[key]) == 0
	}
	document.Listings = listings
	return document, nil
}

func (s *Service) log() *slog.Logger {
	if s.logger == nil {
		return slog.Default()
	}
	return s.logger
}
