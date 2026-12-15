package plugin

import (
	"net/http"
	"strings"
	"testing"
)

const accessManifest = `{
  "apiVersion": %v,
  "id": "access_check",
  "definitionVersion": 1,
  "name": "Access Check",
  "description": "Declares plugin capabilities.",
  "category": "Workflow",
  "icon": "key",
  "maintainers": ["@gbyo"],
  "instanceNoun": { "singular": "item", "plural": "items" },
  "server": { "entrypoint": "./plugin.go" },
  "api": { "basePaths": ["/plugins/access-check"] },
  "access": { "capabilities": [%s] },
  "docs": { "reference": "packages/plugin-sdk/go/plugin" }
}`

func accessManifestJSON(version int, capabilities string) []byte {
	text := strings.Replace(accessManifest, "%v", map[int]string{2: "2", 3: "3"}[version], 1)
	return []byte(strings.Replace(text, "%s", capabilities, 1))
}

func TestPluginCapabilityDeclarations(t *testing.T) {
	valid := `{"name":"operate","title":"Operate","description":"Run it."},
		{"name":"supervise","title":"Supervise","description":"Undo it.","requires":["operate","screen.read"]}`
	manifest, err := ParseManifest(accessManifestJSON(3, valid))
	if err != nil {
		t.Fatal(err)
	}
	if err = manifest.Validate(); err != nil {
		t.Fatalf("valid declarations: %v", err)
	}
	for name, capabilities := range map[string]string{
		"bad name":        `{"name":"Operate","title":"T","description":"D"}`,
		"duplicate":       `{"name":"a","title":"T","description":"D"},{"name":"a","title":"T","description":"D"}`,
		"no title":        `{"name":"a","title":"","description":"D"}`,
		"unknown require": `{"name":"a","title":"T","description":"D","requires":["b"]}`,
		"other plugin":    `{"name":"a","title":"T","description":"D","requires":["plugin.other.b"]}`,
		"self":            `{"name":"a","title":"T","description":"D","requires":["a"]}`,
		"cycle":           `{"name":"a","title":"T","description":"D","requires":["b"]},{"name":"b","title":"T","description":"D","requires":["a"]}`,
	} {
		manifest, err := ParseManifest(accessManifestJSON(3, capabilities))
		if err == nil {
			err = manifest.Validate()
		}
		if err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	manifest, err = ParseManifest(accessManifestJSON(2, valid))
	if err == nil {
		err = manifest.Validate()
	}
	if err == nil || !strings.Contains(err.Error(), "access") {
		t.Fatalf("access on API 2: %v", err)
	}
}

type accessRoutes struct {
	Bundle
	capability string
}

func (p accessRoutes) Routes(r Router) {
	r.Handle(http.MethodPost, "/plugins/access-check/run", AccessCapability(p.capability), func(http.ResponseWriter, *http.Request) error { return nil })
}

func TestCapabilityRoutesNameDeclaredOrCoreCapabilities(t *testing.T) {
	declared := `{"name":"operate","title":"Operate","description":"Run it."}`
	for capability, ok := range map[string]bool{
		"operate":               true,
		"screen.read":           true,
		"missing":               false,
		"plugin.other.operate":  false,
		"plugin.access_check.x": false,
		"":                      false,
	} {
		p := accessRoutes{Bundle: NewBundle(accessManifestJSON(3, declared), nil), capability: capability}
		err := CheckDeclarations(p)
		if ok && err != nil {
			t.Errorf("%q: %v", capability, err)
		}
		if !ok && err == nil {
			t.Errorf("%q: accepted", capability)
		}
	}
	if (Access{}).Valid() || !AccessViewer.Valid() || AccessViewer.IsCapability() {
		t.Fatal("access levels")
	}
}
