package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/release"
	"github.com/tilecast/tilecast/apps/supervisor/internal/release/releasetest"
)

func repository(t *testing.T, delegatedExpiry time.Time) (string, string, string) {
	t.Helper()
	repo, err := releasetest.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	commit := strings.Repeat("0123456789", 4)
	inventory := release.Inventory{
		SchemaVersion: 1, Version: "0.30.0", Channel: "stable", Commit: commit, ServerCommit: commit,
		Server:   release.Image{Image: "ghcr.io/gbyo/tilecast-server@sha256:" + strings.Repeat("a", 64), Platforms: []string{"linux/amd64"}},
		Services: release.Services{Postgres: release.Image{Image: "docker.io/library/postgres:17-alpine@sha256:" + strings.Repeat("b", 64), Platforms: []string{"linux/amd64"}}},
		Supervisor: release.Supervisor{Packages: []release.Package{{
			Platform: "linux/amd64", Format: "deb", SHA256: strings.Repeat("c", 64), SizeBytes: 1,
			URL: "https://github.com/gbyo/tilecast/releases/download/v0.30.0/tilecast-supervisor_0.30.0_amd64.deb",
		}}},
		Compatibility: release.Compatibility{DeploymentSchema: 1, SupervisorProtocol: 1},
	}
	if err := repo.AddJSONTarget("releases/0.30.0.json", inventory); err != nil {
		t.Fatal(err)
	}
	if err := repo.AddJSONTarget("channels/stable.json", release.Channel{SchemaVersion: 1, Channel: "stable", Version: "0.30.0"}); err != nil {
		t.Fatal(err)
	}
	if !delegatedExpiry.IsZero() {
		err = repo.PublishDelegated(delegatedExpiry)
	} else {
		err = repo.Publish()
	}
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.FileServer(http.Dir(repo.Dir)))
	t.Cleanup(server.Close)
	root, err := repo.RootJSON()
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "root.json")
	if err := os.WriteFile(path, root, 0o600); err != nil {
		t.Fatal(err)
	}
	return path, server.URL + "/metadata/", server.URL + "/targets/"
}

func TestCheckReportsAListedRelease(t *testing.T) {
	root, metadata, targets := repository(t, time.Time{})
	result := check("0.30.0", "stable", root, metadata, targets, time.Hour)
	if !result.Listed || result.Expired || result.Error != "" || len(result.Warnings) != 0 || result.Channels["stable"] != "0.30.0" {
		t.Fatalf("report = %+v", result)
	}
	// The releasetest metadata expires in a day; a two-day margin warns.
	if warned := check("0.30.0", "stable", root, metadata, targets, 48*time.Hour); len(warned.Warnings) == 0 {
		t.Fatalf("no expiry warning: %+v", warned)
	}
	if missing := check("0.31.0", "", root, metadata, targets, time.Hour); missing.Listed || missing.Error == "" {
		t.Fatalf("an unlisted release passed: %+v", missing)
	}
	if beta := check("0.30.0", "beta", root, metadata, targets, time.Hour); beta.Listed {
		t.Fatalf("a channel that does not offer the release passed: %+v", beta)
	}
}

func TestCheckWarnsAboutDelegatedReleaseExpiry(t *testing.T) {
	root, metadata, targets := repository(t, time.Now().Add(30*time.Minute))
	// Scheduled checks need no version; they must still load the delegation.
	result := check("", "", root, metadata, targets, time.Hour)
	if result.Error != "" || !result.Listed || result.Expired {
		t.Fatalf("report = %+v", result)
	}
	if _, ok := result.Roles["releases"]; !ok || len(result.Warnings) != 1 || !strings.HasPrefix(result.Warnings[0], "releases ") {
		t.Fatalf("delegated expiry warning missing: %+v", result)
	}
}

func TestCheckRejectsExpiredDelegatedRelease(t *testing.T) {
	root, metadata, targets := repository(t, time.Now().Add(-time.Hour))
	result := check("", "", root, metadata, targets, time.Hour)
	if result.Listed || result.Error == "" || result.Channels["stable"] != "0.30.0" {
		t.Fatalf("expired release delegation passed: %+v", result)
	}
}
