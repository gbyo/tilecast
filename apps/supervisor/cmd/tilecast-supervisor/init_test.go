package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tilecast/tilecast/apps/supervisor/internal/release"
	"github.com/tilecast/tilecast/apps/supervisor/internal/release/releasetest"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
)

func runInit(t *testing.T, dirs [2]string, args ...string) (string, error) {
	t.Helper()
	root := rootCommand()
	var out bytes.Buffer
	root.SetOut(&out)
	root.SetErr(&out)
	root.SetArgs(append([]string{"init", "--config-dir", dirs[0], "--state-dir", dirs[1], "--docker-host", "unix:///nonexistent.sock", "--platform", "linux/amd64"}, args...))
	err := root.Execute()
	return out.String(), err
}

// Nothing is written when init cannot authenticate a release: no secret,
// no setup code, and no deployment.
func assertNothingWritten(t *testing.T, dirs [2]string) {
	t.Helper()
	if entries, err := os.ReadDir(filepath.Join(dirs[0], "secrets")); err == nil && len(entries) > 0 {
		t.Fatalf("secrets were written: %v", entries)
	}
	store, err := state.Open(filepath.Join(dirs[1], "supervisor.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	if _, err := store.Desired(); err == nil {
		t.Fatal("a deployment was stored")
	}
}

func tempDirs(t *testing.T) [2]string {
	return [2]string{filepath.Join(t.TempDir(), "etc"), filepath.Join(t.TempDir(), "lib")}
}

func TestInitWithoutTrustAnchorFailsClosed(t *testing.T) {
	dirs := tempDirs(t)
	if _, err := runInit(t, dirs); err == nil || !strings.Contains(err.Error(), "not configured") {
		t.Fatalf("err = %v", err)
	}
	assertNothingWritten(t, dirs)
}

func TestInitRefusesUnverifiedImagesWithoutTheDevelopmentFlag(t *testing.T) {
	dirs := tempDirs(t)
	image := "ghcr.io/gbyo/tilecast-server@sha256:" + strings.Repeat("a", 64)
	if _, err := runInit(t, dirs, "--server-image", image, "--postgres-image", image); err == nil || !strings.Contains(err.Error(), "--allow-unverified-images") {
		t.Fatalf("err = %v", err)
	}
	assertNothingWritten(t, dirs)
}

func TestInitRefusesReleasesTheMetadataDoesNotAllow(t *testing.T) {
	repo, err := releasetest.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	inventory := release.Inventory{
		SchemaVersion: 1, Version: "0.28.0", Channel: "stable", Commit: strings.Repeat("ab", 20),
		Server:   release.Image{Image: "ghcr.io/gbyo/tilecast-server@sha256:" + strings.Repeat("a", 64), Platforms: []string{"linux/arm64"}},
		Services: release.Services{Postgres: release.Image{Image: "docker.io/library/postgres@sha256:" + strings.Repeat("b", 64), Platforms: []string{"linux/amd64", "linux/arm64"}}},
		Supervisor: release.Supervisor{Packages: []release.Package{{
			Platform: "linux/arm64", Format: "deb", URL: "https://example.org/a.deb", SHA256: strings.Repeat("c", 64), SizeBytes: 1,
		}}},
		Compatibility: release.Compatibility{DeploymentSchema: 1, SupervisorProtocol: 1},
	}
	beta := inventory
	beta.Version, beta.Channel = "0.29.0-beta.1", "beta"
	future := inventory
	future.Version, future.Compatibility.DeploymentSchema = "0.30.0", 2
	for _, document := range []release.Inventory{inventory, beta, future} {
		if err := repo.AddJSONTarget("releases/"+document.Version+".json", document); err != nil {
			t.Fatal(err)
		}
	}
	if err := repo.AddJSONTarget("channels/stable.json", release.Channel{SchemaVersion: 1, Channel: "stable", Version: "0.28.0"}); err != nil {
		t.Fatal(err)
	}
	if err := repo.Publish(); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.FileServer(http.Dir(repo.Dir)))
	defer server.Close()
	rootJSON, _ := repo.RootJSON()
	rootPath := filepath.Join(t.TempDir(), "root.json")
	if err := os.WriteFile(rootPath, rootJSON, 0o600); err != nil {
		t.Fatal(err)
	}
	trust := []string{"--trust-root", rootPath, "--trust-metadata-url", server.URL + "/metadata/", "--trust-targets-url", server.URL + "/targets/"}

	for name, test := range map[string]struct {
		args []string
		want string
	}{
		"architecture": {args: nil, want: "not available for linux/amd64"},
		"beta pin":     {args: []string{"--version", "0.29.0-beta.1"}, want: "beta release"},
		"newer schema": {args: []string{"--version", "0.30.0"}, want: "deployment schema 2"},
		"unlisted":     {args: []string{"--version", "0.31.0"}, want: "not listed"},
	} {
		t.Run(name, func(t *testing.T) {
			dirs := tempDirs(t)
			if _, err := runInit(t, dirs, append(trust, test.args...)...); err == nil || !strings.Contains(err.Error(), test.want) {
				t.Fatalf("err = %v, want %q", err, test.want)
			}
			assertNothingWritten(t, dirs)
		})
	}
}
