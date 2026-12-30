package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/extensions/catalog"
)

const (
	digestOne = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	digestTwo = "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	iconURL   = "https://raw.githubusercontent.com/acme/board/v1.0.0/icon.png"
	shotURL   = "https://raw.githubusercontent.com/acme/board/v1.0.0/one.webp"
)

func listed(digest string) catalog.Document {
	return catalog.Document{Listings: []catalog.Listing{{
		PackageID: "acme.board", Digest: digest, Icon: iconURL,
		Screenshots: []catalog.Screenshot{{Src: shotURL, Alt: "One"}},
	}}}
}

func resolves(context.Context, string) (resolvedPackage, error) { return resolvedPackage{}, nil }

func refuses(context.Context, string) (resolvedPackage, error) {
	return resolvedPackage{}, errors.New("provenance does not match")
}

func serves(_ context.Context, src string) (catalog.Artwork, error) {
	if src == iconURL {
		return catalog.Artwork{ContentType: "image/png", Body: []byte("icon")}, nil
	}
	return catalog.Artwork{ContentType: "image/webp", Body: []byte("shot")}, nil
}

// publish runs one refresh and answers what it wrote and warned about.
func publish(t *testing.T, out string, document catalog.Document, resolve resolvePackage,
	fetch func(context.Context, string) (catalog.Artwork, error)) (snapshot, int) {
	t.Helper()
	warnings := 0
	if err := write(t.Context(), document, out, resolve, fetch, func(string, error) { warnings++ }); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(out, snapshotFile))
	if err != nil {
		t.Fatal(err)
	}
	var saved snapshot
	if err := json.Unmarshal(raw, &saved); err != nil {
		t.Fatal(err)
	}
	return saved, warnings
}

func exists(path ...string) bool {
	_, err := os.Stat(filepath.Join(path...))
	return err == nil
}

func TestWriteSavesVerifiedPackagesAndTheirArtwork(t *testing.T) {
	out := t.TempDir()
	saved, warnings := publish(t, out, listed(digestOne), resolves, serves)
	record := saved.Packages["acme.board"]
	if warnings != 0 || record.Digest != digestOne {
		t.Fatalf("record = %+v, %d warnings", record, warnings)
	}
	if record.Artwork.Icon == nil || *record.Artwork.Icon != (image{Source: iconURL, File: "icon.png"}) {
		t.Errorf("icon = %+v", record.Artwork.Icon)
	}
	if len(record.Artwork.Screenshots) != 1 || record.Artwork.Screenshots[0].File != "screenshot-1.webp" {
		t.Errorf("screenshots = %+v", record.Artwork.Screenshots)
	}
	if !exists(out, "acme.board", "icon.png") || !exists(out, "acme.board", "screenshot-1.webp") {
		t.Error("artwork was not saved")
	}
}

func TestWriteLeavesOutArtworkThatFailsItsChecks(t *testing.T) {
	out := t.TempDir()
	publish(t, out, listed(digestOne), resolves, serves)
	saved, warnings := publish(t, out, listed(digestOne), resolves, func(ctx context.Context, src string) (catalog.Artwork, error) {
		if src == shotURL {
			return catalog.Artwork{}, errors.New("not an image")
		}
		return serves(ctx, src)
	})
	if warnings != 1 || len(saved.Packages["acme.board"].Artwork.Screenshots) != 0 {
		t.Errorf("%d warnings, record %+v", warnings, saved.Packages["acme.board"])
	}
	if exists(out, "acme.board", "screenshot-1.webp") {
		t.Error("a picture nothing lists was kept")
	}
}

func TestWriteKeepsAnUnverifiablePackageOnlyForTheSameDigest(t *testing.T) {
	out := t.TempDir()
	publish(t, out, listed(digestOne), resolves, serves)

	same, warnings := publish(t, out, listed(digestOne), refuses, serves)
	if _, ok := same.Packages["acme.board"]; !ok || warnings != 1 || !exists(out, "acme.board", "icon.png") {
		t.Errorf("the verified entry was lost: %+v, %d warnings", same, warnings)
	}
	newer, _ := publish(t, out, listed(digestTwo), refuses, serves)
	if len(newer.Packages) != 0 || exists(out, "acme.board") {
		t.Errorf("an unverified release was published: %+v", newer)
	}
}

func TestWriteRemovesADelistedPackage(t *testing.T) {
	out := t.TempDir()
	publish(t, out, listed(digestOne), resolves, serves)
	saved, _ := publish(t, out, catalog.Document{}, resolves, serves)
	if len(saved.Packages) != 0 || exists(out, "acme.board") {
		t.Errorf("a delisted package was kept: %+v", saved)
	}
}

// published answers a repository's releases without a network.
type published struct {
	releases map[string]catalog.Release
	err      error
	verified []string
}

func (p *published) PublishedReleases(context.Context, string) ([]catalog.PublishedRelease, error) {
	out := []catalog.PublishedRelease{}
	for tag := range p.releases {
		out = append(out, catalog.PublishedRelease{Tag: tag})
	}
	return out, p.err
}

func (p *published) VerifyRelease(_ context.Context, _ catalog.Listing, one catalog.PublishedRelease) (catalog.Release, error) {
	p.verified = append(p.verified, one.Tag)
	return p.releases[one.Tag], nil
}

func TestOfferReleasesFollowsTheStableRelease(t *testing.T) {
	out := t.TempDir()
	document := listed(digestOne)
	document.Listings[0].Repository = "https://github.com/acme/board"
	source := &published{releases: map[string]catalog.Release{
		"v1.0.0": {Version: "1.0.0", Tag: "v1.0.0", ManifestAPI: 1, TilecastRange: ">=1.6.0", Digest: digestOne},
		"v2.0.0": {Version: "2.0.0", Tag: "v2.0.0", ManifestAPI: 1, TilecastRange: ">=1.7.0", Digest: digestTwo},
	}}
	ignore := func(string, error) {}
	offered := offerReleases(t.Context(), document, snapshot{}, "1.6.0", source, ignore)
	saved, _ := publish(t, out, offered, resolves, serves)
	record := saved.Packages["acme.board"]
	if record.Version != "1.0.0" || record.Digest != digestOne || len(record.Releases) != 2 ||
		record.Releases[0].URL != "https://github.com/acme/board/releases/tag/v2.0.0" {
		t.Fatalf("record = %+v", record)
	}

	// A verified release keeps its digest, and the history outlives an outage.
	source.verified, source.err, source.releases = nil, errors.New("GitHub is down"), nil
	next := offerReleases(t.Context(), document, saved, "1.7.0", source, ignore).Listings[0]
	if next.Version != "2.0.0" || next.Digest != digestTwo || len(source.verified) != 0 {
		t.Fatalf("offered %+v after verifying %v", next, source.verified)
	}
}

// A record kept because its package cannot be verified now still carries this
// run's history, so a withdrawn release does not come back. A record written
// before releases were listed gains the fields the website reads.
func TestWriteRefreshesTheHistoryOfAKeptRecord(t *testing.T) {
	out := t.TempDir()
	document := listed(digestOne)
	listing := &document.Listings[0]
	listing.Repository, listing.Version = "https://github.com/acme/board", "1.0.0"
	listing.Releases = []catalog.Release{{Version: "2.0.0", Tag: "v2.0.0"}, {Version: "1.0.0", Tag: "v1.0.0"}}
	publish(t, out, document, resolves, serves)

	listing.Releases = listing.Releases[1:]
	saved, _ := publish(t, out, document, refuses, serves)
	if record := saved.Packages["acme.board"]; len(record.Releases) != 1 || record.Releases[0].Version != "1.0.0" {
		t.Fatalf("record = %+v", record)
	}

	old := `{"formatVersion":1,"packages":{"acme.board":{"digest":"` + digestOne + `"}}}`
	if err := os.WriteFile(filepath.Join(out, snapshotFile), []byte(old), 0o644); err != nil {
		t.Fatal(err)
	}
	listing.Releases = nil
	saved, _ = publish(t, out, document, refuses, serves)
	record := saved.Packages["acme.board"]
	if record.Version != "1.0.0" || record.Releases == nil || record.Repository != listing.Repository {
		t.Fatalf("record = %+v", record)
	}

	listing.Repository = "https://github.com/other/board"
	if moved, _ := publish(t, out, document, refuses, serves); len(moved.Packages) != 0 {
		t.Fatalf("another repository's record was kept: %+v", moved)
	}
}
