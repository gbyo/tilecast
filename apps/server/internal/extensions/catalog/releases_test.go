package catalog

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"testing"
	"time"
)

func release(version, tilecast string, api int) Release {
	return Release{Version: version, Tag: "v" + version, ManifestAPI: api, TilecastRange: tilecast,
		OCI: "ghcr.io/acme/tilecast-athletics", Digest: "digest-" + version}
}

func versions(releases []Release) string {
	out := ""
	for _, one := range releases {
		out += one.Version + " "
	}
	return out
}

func TestOfferPicksTheNewestSupportedRelease(t *testing.T) {
	history := []Release{
		release("0.2.0", ">=1.6.0 <2.0.0", 5),
		release("0.10.0", ">=1.8.0 <2.0.0", 6),
		release("0.3.0", ">=1.7.0 <2.0.0", 6),
		// The range admits every server here; the manifest version does not.
		release("0.4.0", ">=1.6.0 <2.0.0", 9999),
	}
	listing := Listing{Version: "0.1.0", Digest: "pinned", TilecastRange: ">=1.0.0"}
	for server, want := range map[string]string{
		"1.6.0": "0.2.0", "1.7.0": "0.3.0", "1.8.2": "0.10.0",
		// Development builds try the newest release they can load.
		"0.0.0-dev": "0.10.0",
		// Nothing runs on 1.5, so the newest release says what it needs.
		"1.5.0": "0.10.0",
	} {
		offered := Offer(listing, history, server)
		if offered.Version != want || offered.Digest != "digest-"+want {
			t.Errorf("%s: offered %s (%s), want %s", server, offered.Version, offered.Digest, want)
		}
		if got := versions(offered.Releases); got != "0.10.0 0.4.0 0.3.0 0.2.0 " {
			t.Errorf("%s: history = %s", server, got)
		}
	}
	if offered := Offer(listing, nil, "1.7.0"); offered.Version != "0.1.0" || offered.Digest != "pinned" {
		t.Errorf("a listing without a history offers %+v", offered)
	}
}

// fakeReleases publishes releases and counts what the catalog verifies.
type fakeReleases struct {
	published []PublishedRelease
	verified  map[string]Release
	listErr   error
	checkErr  map[string]error
	checks    []string
}

func (f *fakeReleases) publish(at time.Time, one Release) {
	f.published = append([]PublishedRelease{{Tag: one.Tag, PublishedAt: at}}, f.published...)
	one.PublishedAt = at
	f.verified[one.Tag] = one
}

func (f *fakeReleases) PublishedReleases(context.Context, string) ([]PublishedRelease, error) {
	return f.published, f.listErr
}

func (f *fakeReleases) VerifyRelease(_ context.Context, _ Listing, one PublishedRelease) (Release, error) {
	f.checks = append(f.checks, one.Tag)
	if err := f.checkErr[one.Tag]; err != nil {
		return Release{}, err
	}
	return f.verified[one.Tag], nil
}

func TestRefreshFollowsReleasesWithoutACatalogChange(t *testing.T) {
	f := newCatalogFixture(t)
	ctx := context.Background()
	server := f.marketplace(t, func() []byte { return f.document(nil) })
	defer server.Close()
	source := &fakeReleases{verified: map[string]Release{}, checkErr: map[string]error{}}
	service := f.service(server.URL)
	service.SetReleaseSource(source, "1.6.0", slog.New(slog.NewTextHandler(io.Discard, nil)))
	offered := func() Listing {
		t.Helper()
		listing, _, err := service.ListingFor(ctx, "acme.athletics")
		if err != nil {
			t.Fatal(err)
		}
		return listing
	}
	refresh := func() []string {
		t.Helper()
		source.checks = nil
		if err := service.RefreshPackage(ctx, "acme.athletics"); err != nil {
			t.Fatal(err)
		}
		return source.checks
	}

	// Before any release is known, the catalog's own version stands.
	refresh()
	if got := offered(); got.Version != "2.4.1" || got.Digest != testDigest {
		t.Fatalf("offered = %+v", got)
	}

	old := time.Now().Add(-90 * 24 * time.Hour).Truncate(time.Second)
	source.publish(old, release("2.4.1", ">=1.2.0 <2.0.0", 1))
	source.publish(old.Add(time.Hour), release("2.5.0", ">=1.2.0 <2.0.0", 1))
	source.publish(old.Add(2*time.Hour), release("3.0.0", ">=1.7.0 <2.0.0", 1))
	refresh()
	got := offered()
	if got.Version != "2.5.0" || versions(got.Releases) != "3.0.0 2.5.0 2.4.1 " {
		t.Fatalf("offered %s of %s", got.Version, versions(got.Releases))
	}
	if !got.Releases[0].PublishedAt.Equal(old.Add(2 * time.Hour)) {
		t.Fatalf("published at %s", got.Releases[0].PublishedAt)
	}
	// A verified release is never read again, so its digest cannot move.
	source.verified["v2.5.0"] = Release{Version: "2.5.0", Tag: "v2.5.0", Digest: "moved"}
	if checks := refresh(); len(checks) != 0 {
		t.Fatalf("verified releases were read again: %v", checks)
	}
	if offered().Digest != "digest-2.5.0" {
		t.Fatalf("digest = %s", offered().Digest)
	}

	// The publisher takes a release down: it is no longer offered.
	source.published = append(source.published[:1:1], source.published[2:]...)
	refresh()
	if got := offered(); got.Version != "2.4.1" || versions(got.Releases) != "3.0.0 2.4.1 " {
		t.Fatalf("offered %s of %s", got.Version, versions(got.Releases))
	}

	// GitHub does not answer: the history stands, a check for updates says
	// so, and the refresh of the whole Marketplace still succeeds.
	source.listErr = errors.New("GitHub is down")
	if err := service.RefreshPackage(ctx, "acme.athletics"); err == nil {
		t.Fatal("an unread history was reported as current")
	}
	if err := service.Refresh(ctx); err != nil {
		t.Fatal(err)
	}
	if offered().Version != "2.4.1" {
		t.Fatalf("offered %s", offered().Version)
	}
}

func TestRefreshRetriesUnverifiedReleases(t *testing.T) {
	f := newCatalogFixture(t)
	ctx := context.Background()
	server := f.marketplace(t, func() []byte { return f.document(nil) })
	defer server.Close()
	source := &fakeReleases{verified: map[string]Release{}, checkErr: map[string]error{}}
	service := f.service(server.URL)
	service.SetReleaseSource(source, "1.6.0", slog.New(slog.NewTextHandler(io.Discard, nil)))
	refresh := func() ([]string, error) {
		source.checks = nil
		err := service.RefreshPackage(ctx, "acme.athletics")
		return source.checks, err
	}

	source.publish(time.Now().Add(-90*24*time.Hour), release("2.5.0", ">=1.2.0", 1))
	source.publish(time.Now(), release("2.6.0", ">=1.2.0", 1))
	source.checkErr["v2.5.0"] = fmt.Errorf("%w: unsigned", ErrReleaseUnavailable)
	source.checkErr["v2.6.0"] = fmt.Errorf("%w: no artifact yet", ErrReleaseUnavailable)
	if _, err := refresh(); err != nil {
		t.Fatal(err)
	}
	listing, _, err := service.ListingFor(ctx, "acme.athletics")
	if err != nil || listing.Version != "2.4.1" || len(listing.Releases) != 0 {
		t.Fatalf("an unverified release was offered: %+v, %v", listing, err)
	}
	// Its workflow may still be publishing the new one; the old one waits.
	delete(source.checkErr, "v2.6.0")
	if checks, err := refresh(); err != nil || len(checks) != 1 || checks[0] != "v2.6.0" {
		t.Fatalf("checked %v, %v", checks, err)
	}
	if listing, _, _ = service.ListingFor(ctx, "acme.athletics"); listing.Version != "2.6.0" {
		t.Fatalf("offered %s", listing.Version)
	}

	// The newest release cannot be read now: that is not "up to date".
	source.publish(time.Now(), release("2.7.0", ">=1.2.0", 1))
	source.checkErr["v2.7.0"] = errors.New("registry is down")
	if _, err := refresh(); err == nil {
		t.Fatal("an unread release was reported as current")
	}
	delete(source.checkErr, "v2.7.0")
	if checks, err := refresh(); err != nil || len(checks) != 1 {
		t.Fatalf("checked %v, %v", checks, err)
	}
}

func TestRefreshWithdrawsEveryReleaseThePublisherDeletes(t *testing.T) {
	f := newCatalogFixture(t)
	ctx := context.Background()
	server := f.marketplace(t, func() []byte { return f.document(nil) })
	defer server.Close()
	source := &fakeReleases{verified: map[string]Release{}}
	service := f.service(server.URL)
	service.SetReleaseSource(source, "1.6.0", slog.New(slog.NewTextHandler(io.Discard, nil)))
	offered := func() Listing {
		t.Helper()
		if err := service.RefreshPackage(ctx, "acme.athletics"); err != nil {
			t.Fatal(err)
		}
		listing, _, err := service.ListingFor(ctx, "acme.athletics")
		if err != nil {
			t.Fatal(err)
		}
		return listing
	}

	// A repository that never published a release keeps the pin.
	if got := offered(); got.Withdrawn || got.Digest != testDigest {
		t.Fatalf("offered = %+v", got)
	}
	source.publish(time.Now().Add(-90*24*time.Hour), release("2.4.1", ">=1.2.0", 1))
	published := source.published
	offered()
	source.published = nil
	if got := offered(); !got.Withdrawn || len(got.Releases) != 0 {
		t.Fatalf("a deleted release is still offered: %+v", got)
	}
	// A release that returns under its tag keeps the recorded digest.
	source.published = published
	source.verified["v2.4.1"] = Release{Version: "2.4.1", Tag: "v2.4.1", Digest: "moved", ManifestAPI: 1, TilecastRange: ">=1.2.0"}
	if got := offered(); got.Withdrawn || got.Digest != "digest-2.4.1" {
		t.Fatalf("offered = %+v", got)
	}
}

// An update check must not say "up to date" while a release that could be
// newer than the offer is unread.
func TestRefreshReportsAnUnreadReleaseAboveTheOffer(t *testing.T) {
	f := newCatalogFixture(t)
	ctx := context.Background()
	server := f.marketplace(t, func() []byte { return f.document(nil) })
	defer server.Close()
	source := &fakeReleases{verified: map[string]Release{}, checkErr: map[string]error{}}
	service := f.service(server.URL)
	service.SetReleaseSource(source, "1.6.0", slog.New(slog.NewTextHandler(io.Discard, nil)))
	old := time.Now().Add(-90 * 24 * time.Hour)
	source.publish(old, release("2.4.1", ">=1.2.0", 1))
	source.publish(old.Add(time.Hour), release("2.5.0", ">=1.2.0", 1))
	source.publish(old.Add(2*time.Hour), release("3.0.0", ">=1.7.0", 1))
	source.checkErr["v2.5.0"] = errors.New("registry is down")
	if err := service.RefreshPackage(ctx, "acme.athletics"); err == nil {
		t.Fatal("an unread release above the offer was reported as current")
	}
	delete(source.checkErr, "v2.5.0")
	source.checkErr["v2.4.1"] = errors.New("registry is down")
	if err := service.RefreshPackage(ctx, "acme.athletics"); err != nil {
		t.Fatalf("a release below the offer failed the check: %v", err)
	}
}

func TestRefreshOfOneListingDoesNotWaitForAnother(t *testing.T) {
	service := &Service{}
	ctx, cancel := context.WithCancel(context.Background())
	unlock, err := service.lockReleases(ctx, "acme.athletics")
	if err != nil {
		t.Fatal(err)
	}
	defer unlock()
	other, err := service.lockReleases(ctx, "acme.other")
	if err != nil {
		t.Fatal(err)
	}
	other()
	cancel()
	if _, err := service.lockReleases(ctx, "acme.athletics"); !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v", err)
	}
}

func TestRefreshSpreadsALongHistory(t *testing.T) {
	f := newCatalogFixture(t)
	ctx := context.Background()
	server := f.marketplace(t, func() []byte { return f.document(nil) })
	defer server.Close()
	source := &fakeReleases{verified: map[string]Release{}}
	for minor := range maxReleaseChecks + 5 {
		source.publish(time.Now().Add(-1000*time.Hour+time.Duration(minor)*time.Hour), release(fmt.Sprintf("1.%d.0", minor), ">=1.2.0", 1))
	}
	service := f.service(server.URL)
	service.SetReleaseSource(source, "1.6.0", nil)
	for _, want := range []int{maxReleaseChecks, 5, 0} {
		source.checks = nil
		if err := service.RefreshPackage(ctx, "acme.athletics"); err != nil {
			t.Fatal(err)
		}
		if len(source.checks) != want {
			t.Fatalf("one refresh verified %d releases, want %d", len(source.checks), want)
		}
	}
}
