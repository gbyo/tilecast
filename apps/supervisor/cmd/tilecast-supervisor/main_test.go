package main

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/spf13/cobra"
	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
)

func TestParseBindingsRequiresAnAddress(t *testing.T) {
	if _, err := parseBindings(nil); err == nil {
		t.Fatal("empty bindings accepted")
	}
	bindings, err := parseBindings([]string{"127.0.0.1:8080", "[::1]:8080"})
	if err != nil {
		t.Fatal(err)
	}
	if len(bindings) != 2 || bindings[0].Address != "127.0.0.1" || bindings[1].Address != "::1" || bindings[1].Port != 8080 {
		t.Fatalf("bindings = %+v", bindings)
	}
}

func TestInitRejectsUnapprovedImagesBeforeStoringADeployment(t *testing.T) {
	for _, service := range deployment.Services {
		t.Run(service, func(t *testing.T) {
			dir := t.TempDir()
			global := &globalOptions{stateDir: filepath.Join(dir, "state"), configDir: filepath.Join(dir, "config")}
			digest := "@sha256:" + strings.Repeat("a", 64)
			options := &initOptions{
				project: "tilecast", channel: deployment.ChannelStable, version: "0.27.0",
				platform:        "linux/amd64",
				allowUnverified: true,
				serverImage:     "ghcr.io/gbyo/tilecast-server" + digest,
				postgresImage:   "docker.io/library/postgres" + digest,
				bindings:        []string{"127.0.0.1:8080"},
			}
			if service == deployment.ServiceServer {
				options.serverImage = "ghcr.io/other/tilecast-server" + digest
			} else {
				options.postgresImage = "ghcr.io/other/postgres" + digest
			}
			if err := initialize(&cobra.Command{}, global, options); !errors.Is(err, deployment.ErrInvalid) || !strings.Contains(err.Error(), service+" image repository") {
				t.Fatalf("initialize = %v, want repository policy rejection", err)
			}
			store, err := state.Open(filepath.Join(global.stateDir, "supervisor.db"))
			if err != nil {
				t.Fatal(err)
			}
			defer store.Close()
			if _, err := store.Desired(); !errors.Is(err, state.ErrNotFound) {
				t.Fatalf("init stored a deployment: %v", err)
			}
		})
	}
}
