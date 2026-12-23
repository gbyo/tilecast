package opstatus

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/google/uuid"
)

func TestStudioPathsMatchTheSharedList(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "packages", "api-schema", "operations", "studio-paths.json"))
	if err != nil {
		t.Fatal(err)
	}
	var shared struct {
		Paths map[string]string `json:"paths"`
	}
	if err := json.Unmarshal(raw, &shared); err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"fleet":     StudioFleetPath,
		"screen":    studioScreenPath,
		"group":     studioGroupPath,
		"incidents": StudioIncidentsPath,
		"updates":   StudioUpdatesPath,
	}
	if len(shared.Paths) != len(want) {
		t.Fatalf("shared list has %d paths, the Server has %d", len(shared.Paths), len(want))
	}
	for name, path := range want {
		if shared.Paths[name] != path {
			t.Errorf("%s: shared %q, Server %q", name, shared.Paths[name], path)
		}
	}
	id := uuid.MustParse("6e3b1d9a-4c7e-4f0b-9a55-2d2d7e1c9b10")
	if got := StudioScreenPath(id); got != "/screens/"+id.String() {
		t.Errorf("screen path %q", got)
	}
	if got := StudioGroupPath(id); got != "/groups/"+id.String() {
		t.Errorf("group path %q", got)
	}
}
