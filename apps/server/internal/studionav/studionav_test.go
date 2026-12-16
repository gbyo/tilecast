package studionav

import (
	"slices"
	"testing"
)

func capabilitySet(values ...string) func(string) bool {
	return func(capability string) bool { return slices.Contains(values, capability) }
}

func ids(catalog Catalog) []string {
	var out []string
	for _, group := range catalog.Groups {
		for _, destination := range group.Destinations {
			out = append(out, destination.ID)
		}
	}
	return out
}

func TestEmbeddedManifestIsValid(t *testing.T) {
	manifest, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if len(manifest.Destinations) == 0 {
		t.Fatal("the manifest has no destinations")
	}
	for _, destination := range manifest.Destinations {
		if len(destination.Requirement) == 0 {
			t.Errorf("%s has no capability requirement; every Studio destination declares one", destination.ID)
		}
	}
}

func TestResolveAppliesStudioRequirementRule(t *testing.T) {
	manifest, err := Parse([]byte(`{
	  "schemaVersion": 1,
	  "languages": ["en", "es"],
	  "groups": [
	    {"id": "home", "placement": "main"},
	    {"id": "screens", "placement": "main", "labels": {"en": "Screens", "es": "Pantallas"}},
	    {"id": "secondary", "placement": "secondary"}
	  ],
	  "destinations": [
	    {"id": "overview", "group": "home", "path": "/", "icon": "home", "order": 0, "placement": "primary", "requirement": [["screen.read"]], "labels": {"en": "Overview", "es": "Resumen"}},
	    {"id": "groups", "group": "screens", "path": "/groups", "icon": "groups", "order": 20, "placement": "more", "requirement": [["screen.read"]], "labels": {"en": "Display Groups"}},
	    {"id": "screens", "group": "screens", "path": "/screens", "icon": "screens", "order": 10, "placement": "primary", "requirement": [["screen.read"], []], "labels": {"en": "Fleet"}},
	    {"id": "settings", "group": "secondary", "path": "/settings", "icon": "settings", "order": 900, "placement": "more", "requirement": [["settings.manage", "users.manage"]], "labels": {"en": "Settings"}}
	  ],
	  "pluginItems": [
	    {"id": "plugin:forms:approvals", "pluginId": "forms", "path": "/approvals", "icon": "plugin", "order": 500, "studioVisibility": true, "labels": {"en": "Approvals"}},
	    {"id": "plugin:notes:inbox", "pluginId": "notes", "path": "/notes", "icon": "plugin", "order": 500, "studioVisibility": false, "labels": {"en": "Notes"}}
	  ]
	}`))
	if err != nil {
		t.Fatal(err)
	}
	installed := func(id string) bool { return id == "notes" || id == "forms" }

	viewer := manifest.Resolve(Caller{Can: capabilitySet("screen.read"), InstalledPlugins: installed}, "es", []string{"operations"})
	if got, want := ids(viewer), []string{"overview", "screens", "groups"}; !slices.Equal(got, want) {
		t.Fatalf("viewer destinations = %v, want %v (sorted by order, settings hidden)", got, want)
	}
	if viewer.Groups[0].Destinations[0].Title != "Resumen" || viewer.Groups[1].Title != "Pantallas" {
		t.Fatalf("Spanish labels not used: %+v", viewer.Groups)
	}
	if viewer.Groups[1].Destinations[1].Title != "Display Groups" {
		t.Fatalf("a missing translation must fall back to English: %+v", viewer.Groups[1])
	}
	if !slices.Equal(viewer.Features, []string{"operations"}) {
		t.Fatalf("features = %v", viewer.Features)
	}

	admin := manifest.Resolve(Caller{Can: capabilitySet("screen.read", "users.manage", "plugins.use"), InstalledPlugins: installed}, "en", nil)
	if got, want := ids(admin), []string{"overview", "screens", "groups", "plugin:notes:inbox", "settings"}; !slices.Equal(got, want) {
		t.Fatalf("admin destinations = %v, want %v (Studio-decided plugin items are left out)", got, want)
	}

	notInstalled := manifest.Resolve(Caller{Can: capabilitySet("screen.read", "plugins.use"), InstalledPlugins: func(string) bool { return false }}, "en", nil)
	if slices.Contains(ids(notInstalled), "plugin:notes:inbox") {
		t.Fatal("a plugin that is not installed contributes no destination")
	}

	nobody := manifest.Resolve(Caller{Can: capabilitySet()}, "en", nil)
	if len(nobody.Groups) != 0 {
		t.Fatalf("an account without capabilities gets an empty catalog, got %+v", nobody.Groups)
	}
}

func TestLanguagePrefersStoredPreference(t *testing.T) {
	manifest := Manifest{Languages: []string{"en", "es", "ru", "pt", "zh"}}
	cases := []struct{ preference, accept, want string }{
		{"ru", "es-MX,es;q=0.9", "ru"},
		{"system", "es-MX,es;q=0.9", "es"},
		{"", "pt-BR", "pt"},
		{"", "zh-Hans-CN", "zh"},
		{"", "de-DE", "en"},
		{"", "", "en"},
		{"", "not a header", "en"},
	}
	for _, test := range cases {
		if got := manifest.Language(test.preference, test.accept); got != test.want {
			t.Errorf("Language(%q, %q) = %q, want %q", test.preference, test.accept, got, test.want)
		}
	}
}

func TestParseRefusesUnsafeManifests(t *testing.T) {
	cases := map[string]string{
		"native path":  `{"schemaVersion":1,"languages":["en"],"groups":[{"id":"secondary","placement":"secondary"}],"destinations":[{"id":"x","group":"secondary","path":"/__native/modal","icon":"home","order":0,"placement":"more","requirement":[],"labels":{"en":"X"}}],"pluginItems":[]}`,
		"relative":     `{"schemaVersion":1,"languages":["en"],"groups":[{"id":"secondary","placement":"secondary"}],"destinations":[{"id":"x","group":"secondary","path":"screens","icon":"home","order":0,"placement":"more","requirement":[],"labels":{"en":"X"}}],"pluginItems":[]}`,
		"duplicate":    `{"schemaVersion":1,"languages":["en"],"groups":[{"id":"secondary","placement":"secondary"}],"destinations":[{"id":"x","group":"secondary","path":"/a","icon":"home","order":0,"placement":"more","requirement":[],"labels":{"en":"X"}},{"id":"x","group":"secondary","path":"/b","icon":"home","order":0,"placement":"more","requirement":[],"labels":{"en":"X"}}],"pluginItems":[]}`,
		"no English":   `{"schemaVersion":1,"languages":["en"],"groups":[{"id":"secondary","placement":"secondary"}],"destinations":[{"id":"x","group":"secondary","path":"/a","icon":"home","order":0,"placement":"more","requirement":[],"labels":{"es":"X"}}],"pluginItems":[]}`,
		"plugin id":    `{"schemaVersion":1,"languages":["en"],"groups":[{"id":"secondary","placement":"secondary"}],"destinations":[],"pluginItems":[{"id":"plugin:other:x","pluginId":"forms","path":"/a","icon":"plugin","order":500,"studioVisibility":false,"labels":{"en":"X"}}]}`,
		"newer schema": `{"schemaVersion":2,"languages":["en"],"groups":[],"destinations":[],"pluginItems":[]}`,
	}
	for name, raw := range cases {
		if _, err := Parse([]byte(raw)); err == nil {
			t.Errorf("%s: Parse accepted the manifest", name)
		}
	}
}
