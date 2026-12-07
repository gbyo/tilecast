package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tilecast/tilecast/apps/supervisor/internal/release"
)

const commit = "0123456789abcdef0123456789abcdef01234567"

func serve(t *testing.T) (*httptest.Server, release.Repository) {
	t.Helper()
	dir := t.TempDir()
	deb := filepath.Join(t.TempDir(), "tilecast-supervisor_0.28.0_arm64.deb")
	if err := os.WriteFile(deb, []byte("package"), 0o600); err != nil {
		t.Fatal(err)
	}
	handler, inventory, err := newRepository(options{
		dir: dir, version: "0.28.0", commit: commit,
		serverImage:     "ghcr.io/gbyo/tilecast-server@sha256:" + strings.Repeat("a", 64),
		serverPlatforms: "linux/arm64",
		postgresImage:   "docker.io/library/postgres:17-alpine@sha256:" + strings.Repeat("b", 64),
		packages:        deb, releases: "https://github.com/gbyo/tilecast/releases/download",
	})
	if err != nil {
		t.Fatal(err)
	}
	if got := inventory.Supervisor.Packages; len(got) != 1 || got[0].Platform != "linux/arm64" || got[0].SizeBytes != 7 {
		t.Fatalf("packages = %+v", got)
	}
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	root, err := os.ReadFile(filepath.Join(dir, "root.json"))
	if err != nil {
		t.Fatal(err)
	}
	return server, release.Repository{MetadataURL: server.URL + "/metadata/", TargetsURL: server.URL + "/targets/", Root: root}
}

func resolve(t *testing.T, repository release.Repository, state string) error {
	t.Helper()
	client, err := release.NewClient(repository, state)
	if err != nil {
		t.Fatal(err)
	}
	session, err := client.Refresh(context.Background())
	if err != nil {
		return err
	}
	_, err = session.Resolve("stable", "")
	return err
}

func control(t *testing.T, server *httptest.Server, fault string) {
	t.Helper()
	response, err := http.Post(server.URL+"/_control/"+fault, "text/plain", nil)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("%s: %s", fault, response.Status)
	}
}

// The real release client verifies the disposable repository and refuses
// every fault the harness can request.
func TestRepositoryVerifiesAndFaultsAreRefused(t *testing.T) {
	cases := []struct {
		faults []string
		want   error
	}{
		{nil, nil},
		{[]string{"rotate-root"}, nil},
		{[]string{"rotate-targets"}, nil},
		{[]string{"publish", "rollback"}, release.ErrMetadataInvalid},
		{[]string{"tamper"}, release.ErrMetadataInvalid},
		{[]string{"expire"}, release.ErrMetadataExpired},
		{[]string{"unavailable"}, release.ErrUnreachable},
	}
	for _, c := range cases {
		t.Run(strings.Join(c.faults, "+"), func(t *testing.T) {
			server, repository := serve(t)
			state := filepath.Join(t.TempDir(), "tuf")
			if err := resolve(t, repository, state); err != nil {
				t.Fatal(err)
			}
			for _, fault := range c.faults {
				control(t, server, fault)
				if fault == "publish" {
					if err := resolve(t, repository, state); err != nil {
						t.Fatal(err)
					}
				}
			}
			if err := resolve(t, repository, state); !errors.Is(err, c.want) && !(c.want == nil && err == nil) {
				t.Fatalf("err = %v, want %v", err, c.want)
			}
		})
	}
}

func TestListenMustBeLoopback(t *testing.T) {
	if err := run(options{listen: "0.0.0.0:8700"}); err == nil || !strings.Contains(err.Error(), "loopback") {
		t.Fatalf("err = %v", err)
	}
}
