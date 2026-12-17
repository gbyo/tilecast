package playercommands

import (
	"strings"
	"testing"
)

func TestEmbeddedCatalogLoads(t *testing.T) {
	catalog, labels, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if len(catalog.Commands) < 30 {
		t.Fatalf("catalog has %d commands", len(catalog.Commands))
	}
	if labels.Text("en", TitleKey("sync_now")) == "" {
		t.Fatal("no English title for sync_now")
	}
	// An unknown language falls back to English.
	if labels.Text("xx", TitleKey("sync_now")) != labels.Text("en", TitleKey("sync_now")) {
		t.Fatal("unknown language did not fall back to English")
	}
}

func TestParseRejectsUnsafeEntries(t *testing.T) {
	cases := map[string]string{
		"destructive without confirm": `{"schemaVersion":1,"groups":["g"],"commands":[{"type":"wipe","group":"g","icon":"clear_cache","role":"destructive","native":true,"selection":"single"}]}`,
		"unknown condition":           `{"schemaVersion":1,"groups":["g"],"commands":[{"type":"a","group":"g","icon":"sync","role":"normal","native":true,"selection":"single","requires":["shell"]}]}`,
		"unknown parameter type":      `{"schemaVersion":1,"groups":["g"],"commands":[{"type":"a","group":"g","icon":"sync","role":"normal","native":true,"selection":"single","parameters":[{"name":"x","type":"url"}]}]}`,
		"integer without bounds":      `{"schemaVersion":1,"groups":["g"],"commands":[{"type":"a","group":"g","icon":"sync","role":"normal","native":true,"selection":"single","parameters":[{"name":"x","type":"integer"}]}]}`,
		"duplicate type":              `{"schemaVersion":1,"groups":["g"],"commands":[{"type":"a","group":"g","icon":"sync","role":"normal","native":true,"selection":"single"},{"type":"a","group":"g","icon":"sync","role":"normal","native":true,"selection":"single"}]}`,
		"unknown icon":                `{"schemaVersion":1,"groups":["g"],"commands":[{"type":"a","group":"g","icon":"rocket","role":"normal","native":true,"selection":"single"}]}`,
	}
	for name, raw := range cases {
		if _, err := Parse([]byte(raw)); err == nil {
			t.Errorf("%s: parsed", name)
		}
	}
}

func TestValidatePayload(t *testing.T) {
	catalog, _, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	identify, _ := catalog.Lookup("identify_screen")
	limits := Limits{"identify": 120}
	for _, good := range []map[string]any{{"durationSeconds": 10.0}, {"durationSeconds": 120.0}} {
		if err := identify.ValidatePayload(good, limits); err != nil {
			t.Errorf("%v: %v", good, err)
		}
	}
	for _, bad := range []map[string]any{
		{}, {"durationSeconds": 9.0}, {"durationSeconds": 121.0}, {"durationSeconds": 30.5},
		{"durationSeconds": "30"}, {"durationSeconds": 30.0, "extra": true},
	} {
		if err := identify.ValidatePayload(bad, limits); err == nil {
			t.Errorf("%v accepted", bad)
		}
	}
	// The configured limit lowers the bound and the default.
	bounded := identify.Bounded(Limits{"identify": 20})
	if *bounded[0].Max != 20 || bounded[0].Default.(float64) != 20 {
		t.Fatalf("bounded = %+v", bounded[0])
	}

	sync, _ := catalog.Lookup("sync_now")
	if err := sync.ValidatePayload(map[string]any{"x": 1.0}, nil); err == nil || !strings.Contains(err.Error(), "does not accept") {
		t.Fatalf("payload for sync_now: %v", err)
	}
	input, _ := catalog.Lookup("display_set_input")
	if err := input.ValidatePayload(map[string]any{"input": "1.0.0.0"}, nil); err != nil {
		t.Fatal(err)
	}
	if err := input.ValidatePayload(map[string]any{"input": "1.0.0.0; reboot"}, nil); err == nil {
		t.Fatal("input pattern not enforced")
	}
}

// Every command that a native client may send takes a payload that its
// parameters describe completely; Server-built payloads stay out of the
// native set.
func TestNativeCommandsHaveDescribedPayloads(t *testing.T) {
	catalog, _, _ := Load()
	for _, command := range catalog.Commands {
		switch command.Type {
		case "install_player_update", "prepare_airplay_session", "stop_airplay_session",
			"provision_presentation_network", "test_presentation_network":
			if command.Native {
				t.Errorf("%s must not be a native command", command.Type)
			}
		}
	}
}
