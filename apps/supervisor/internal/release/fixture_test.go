package release

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
)

// scripts/release/managed_inventory.py writes these documents, and its test
// compares them byte for byte. The Supervisor must accept what the release
// tooling produces.
func TestReleaseToolingFixtureParses(t *testing.T) {
	root := filepath.Join("..", "..", "..", "..", "scripts", "release", "testdata", "managed")
	data, err := os.ReadFile(filepath.Join(root, "releases", "0.28.0.json"))
	if err != nil {
		t.Fatal(err)
	}
	inventory, err := ParseInventory(data, "0.28.0")
	if err != nil {
		t.Fatal(err)
	}
	if !inventory.Supports("linux/amd64") || inventory.Supports("linux/arm64") {
		t.Fatal("the fixture Server image is amd64 only")
	}
	for _, channel := range []string{"stable", "beta"} {
		data, err := os.ReadFile(filepath.Join(root, "channels", channel+".json"))
		if err != nil {
			t.Fatal(err)
		}
		if _, err := ParseChannel(data, channel); err != nil {
			t.Fatal(err)
		}
	}
}

// deploy/managed/release.json feeds every release inventory. Its
// compatibility values must be the ones this Supervisor implements.
func TestManagedReleaseInputsMatchTheSupervisor(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "deploy", "managed", "release.json"))
	if err != nil {
		t.Fatal(err)
	}
	var managed struct {
		DeploymentSchema   int `json:"deploymentSchema"`
		SupervisorProtocol int `json:"supervisorProtocol"`
		Services           struct {
			Postgres Image `json:"postgres"`
			Proxy    Image `json:"proxy"`
			Tunnel   Image `json:"tunnel"`
		} `json:"services"`
	}
	if err := json.Unmarshal(data, &managed); err != nil {
		t.Fatal(err)
	}
	if managed.DeploymentSchema != deployment.SchemaVersion || managed.SupervisorProtocol != state.ProtocolVersion {
		t.Fatalf("release.json = %+v, Supervisor = schema %d protocol %d", managed, deployment.SchemaVersion, state.ProtocolVersion)
	}
	if err := deployment.PinnedReference(managed.Services.Postgres.Image); err != nil {
		t.Fatal(err)
	}
	for service, image := range map[string]Image{
		deployment.ServicePostgres: managed.Services.Postgres,
		deployment.ServiceProxy:    managed.Services.Proxy,
		deployment.ServiceTunnel:   managed.Services.Tunnel,
	} {
		if err := deployment.PinnedReference(image.Image); err != nil {
			t.Fatalf("%s: %v", service, err)
		}
		if deployment.Repository(image.Image) != deployment.DefaultPolicy().Repositories[service] {
			t.Fatalf("the %s image is outside the deployment policy", service)
		}
		if len(image.Platforms) != 2 {
			t.Fatalf("the %s image must cover both Managed platforms", service)
		}
	}
}
