package main

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
)

func TestDefaultPublicURL(t *testing.T) {
	for _, tc := range []struct {
		name     string
		bindings []string
		explicit string
		want     string
	}{
		{"default LAN", []string{"127.0.0.1:8080", "192.168.1.42:8080"}, "", "http://192.168.1.42:8080"},
		{"explicit binding", []string{"192.168.1.42:9090"}, "", "http://192.168.1.42:9090"},
		{"IPv6", []string{"[::1]:8080", "[fd00::42]:9090"}, "", "http://[fd00::42]:9090"},
		{"loopback only", []string{"[::1]:9090", "127.0.0.1:8080"}, "", "http://[::1]:9090"},
		{"explicit URL", []string{"127.0.0.1:8080", "192.168.1.42:8080"}, "https://tilecast.example.org", "https://tilecast.example.org"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			bindings, err := parseBindings(tc.bindings)
			if err != nil {
				t.Fatal(err)
			}
			if got := defaultPublicURL(tc.explicit, bindings); got != tc.want {
				t.Fatalf("public URL = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestInitialNetworkPreservesRequestedBindings(t *testing.T) {
	for _, tc := range []struct {
		name     string
		bindings []string
		reject   bool
	}{
		{"local and recovery", []string{"127.0.0.1:8080", "192.168.1.42:9090"}, false},
		{"local only", []string{"192.168.1.42:9090"}, false},
		{"IPv6 local", []string{"[fd00::42]:9090"}, false},
		{"two LAN addresses", []string{"192.168.1.42:8080", "192.168.1.43:8080"}, true},
		{"two LAN ports", []string{"192.168.1.42:8080", "192.168.1.42:9090"}, true},
		{"IPv6 loopback", []string{"[::1]:8080"}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			bindings, err := parseBindings(tc.bindings)
			if err != nil {
				t.Fatal(err)
			}
			next, err := initialNetwork(deployment.DesiredState{
				Bindings: bindings, PublicURL: defaultPublicURL("", bindings),
			})
			if tc.reject {
				if err == nil {
					t.Fatal("lossy conversion was accepted")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			for _, binding := range bindings {
				if !slices.Contains(next.Bindings, binding) {
					t.Fatalf("missing requested binding %+v", binding)
				}
			}
		})
	}
}

func TestInitialNetworkPreservesExplicitPublicURL(t *testing.T) {
	bindings, err := parseBindings([]string{"192.168.1.42:8080"})
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		url    string
		reject bool
	}{
		{"http://signage.local:8080", false},
		{"http://signage.local:9080", true},
		{"http://192.168.1.43:8080", true},
		{"https://signage.example.org:443", false},
	} {
		_, err := initialNetwork(deployment.DesiredState{Bindings: bindings, PublicURL: tc.url})
		if (err != nil) != tc.reject {
			t.Errorf("%s: %v", tc.url, err)
		}
	}
}

func TestCheckApprovedRepositories(t *testing.T) {
	digest := "@sha256:" + strings.Repeat("a", 64)
	good := deployment.Images{Server: "ghcr.io/gbyo/tilecast-server" + digest, Postgres: "docker.io/library/postgres" + digest}
	if err := checkApprovedRepositories(good); err != nil {
		t.Fatal(err)
	}
	bad := good
	bad.Server = "ghcr.io/someone/else" + digest
	if err := checkApprovedRepositories(bad); err == nil {
		t.Fatal("unapproved Server repository accepted")
	}
	bad = good
	bad.Tunnel = "docker.io/library/postgres" + digest
	if err := checkApprovedRepositories(bad); err == nil {
		t.Fatal("tunnel image from another service's repository accepted")
	}
}

func TestFailedFirstInitLeavesNoStateFile(t *testing.T) {
	dir := t.TempDir()
	global := &globalOptions{configDir: filepath.Join(dir, "etc"), stateDir: filepath.Join(dir, "var")}
	options := &initOptions{
		channel: "stable", version: "0.28.0", platform: "linux/arm64",
		trustRoot: filepath.Join(dir, "missing-root.json"), trustMetadataURL: "http://127.0.0.1:1/metadata/", trustTargetsURL: "http://127.0.0.1:1/targets/",
	}
	command := initCommand(global)
	command.SetOut(io.Discard)
	if err := initialize(command, global, options); err == nil {
		t.Fatal("init succeeded without release metadata")
	}
	if _, err := os.Stat(filepath.Join(global.stateDir, "supervisor.db")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("a failed first init left the state file: %v", err)
	}
}
