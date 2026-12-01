package release

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestInventoryValidation(t *testing.T) {
	valid := testInventory("0.28.0", "stable")
	if err := valid.Validate(); err != nil {
		t.Fatal(err)
	}
	if !valid.Supports("linux/amd64") || valid.Supports("linux/arm64") {
		t.Fatal("platform support follows the server image and the packages")
	}
	for name, mutate := range map[string]func(*Inventory){
		"beta on stable":         func(i *Inventory) { i.Version = "0.28.0-beta.1" },
		"stable on beta":         func(i *Inventory) { i.Channel = "beta" },
		"unknown channel":        func(i *Inventory) { i.Channel = "nightly" },
		"short commit":           func(i *Inventory) { i.Commit = "0123456" },
		"missing server commit":  func(i *Inventory) { i.ServerCommit = "" },
		"short server commit":    func(i *Inventory) { i.ServerCommit = "0123456" },
		"server tag":             func(i *Inventory) { i.Server.Image = "ghcr.io/gbyo/tilecast-server:0.28.0" },
		"short postgres name":    func(i *Inventory) { i.Services.Postgres.Image = "postgres@sha256:" + strings.Repeat("b", 64) },
		"no server platforms":    func(i *Inventory) { i.Server.Platforms = nil },
		"windows platform":       func(i *Inventory) { i.Server.Platforms = []string{"windows/amd64"} },
		"no packages":            func(i *Inventory) { i.Supervisor.Packages = nil },
		"disjoint package":       func(i *Inventory) { i.Supervisor.Packages[0].Platform = "linux/arm64" },
		"disjoint postgres":      func(i *Inventory) { i.Services.Postgres.Platforms = []string{"linux/arm64"} },
		"rpm package":            func(i *Inventory) { i.Supervisor.Packages[0].Format = "rpm" },
		"http package":           func(i *Inventory) { i.Supervisor.Packages[0].URL = "http://example.org/a.deb" },
		"uppercase sha256":       func(i *Inventory) { i.Supervisor.Packages[0].SHA256 = strings.Repeat("C", 64) },
		"empty package":          func(i *Inventory) { i.Supervisor.Packages[0].SizeBytes = 0 },
		"repeated package":       func(i *Inventory) { i.Supervisor.Packages = append(i.Supervisor.Packages, i.Supervisor.Packages[0]) },
		"no deployment schema":   func(i *Inventory) { i.Compatibility.DeploymentSchema = 0 },
		"upgrade floor too high": func(i *Inventory) { i.Compatibility.MinimumUpgradeFrom = "0.28.0" },
	} {
		inventory := testInventory("0.28.0", "stable")
		inventory.Supervisor.Packages = append([]Package(nil), inventory.Supervisor.Packages...)
		mutate(&inventory)
		if err := inventory.Validate(); !errors.Is(err, ErrInvalidInventory) {
			t.Errorf("%s: err = %v", name, err)
		}
	}
}

func TestParseInventoryIsStrict(t *testing.T) {
	data, err := json.Marshal(testInventory("0.28.0", "stable"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ParseInventory(data, "0.28.0"); err != nil {
		t.Fatal(err)
	}
	if _, err := ParseInventory(data, "0.27.0"); !errors.Is(err, ErrInvalidInventory) {
		t.Fatalf("an inventory served under another version: err = %v", err)
	}
	extra := strings.Replace(string(data), `"schemaVersion":1`, `"schemaVersion":1,"postInstall":"curl x | sh"`, 1)
	if _, err := ParseInventory([]byte(extra), "0.28.0"); !errors.Is(err, ErrInvalidInventory) {
		t.Fatalf("unknown field: err = %v", err)
	}
	if _, err := ParseInventory(append(data, []byte(`{}`)...), "0.28.0"); !errors.Is(err, ErrInvalidInventory) {
		t.Fatalf("trailing document: err = %v", err)
	}
	if _, err := ParseChannel([]byte(`{"schemaVersion":1,"channel":"stable","version":"0.29.0-beta.1"}`), "stable"); !errors.Is(err, ErrInvalidInventory) {
		t.Fatalf("stable channel naming a beta: err = %v", err)
	}
	if _, err := ParseChannel([]byte(`{"schemaVersion":1,"channel":"beta","version":"0.29.0-beta.1"}`), "stable"); !errors.Is(err, ErrInvalidInventory) {
		t.Fatalf("beta document served as stable: err = %v", err)
	}
}

func TestCompareVersions(t *testing.T) {
	for _, pair := range [][2]string{{"0.27.0", "0.28.0"}, {"0.28.0-beta.1", "0.28.0"}, {"0.28.0-beta.9", "0.28.0-beta.10"}, {"0.9.0", "0.10.0"}} {
		if Compare(pair[0], pair[1]) >= 0 || Compare(pair[1], pair[0]) <= 0 {
			t.Errorf("%s should come before %s", pair[0], pair[1])
		}
	}
}
