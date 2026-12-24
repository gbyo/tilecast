package server

import (
	"strings"
	"testing"
)

func TestDeriveTitle(t *testing.T) {
	schema := FormSchema{Fields: []FormField{
		{Key: "kind", Control: ControlSelect, Options: []SelectOption{{Value: "option_1", Label: "Sports"}}},
		{Key: "details", Control: ControlLongText},
		{Key: "count", Control: ControlInteger},
		{Key: "heading", Control: ControlShortText},
		{Key: "place", Control: ControlShortText},
	}}
	cases := []struct {
		name   string
		values map[string]any
		want   string
	}{
		{"first short text wins over earlier fields", map[string]any{"kind": "option_1", "details": "Long", "heading": "Winter concert", "place": "Gym"}, "Winter concert"},
		{"a skipped short text falls to the next one", map[string]any{"details": "Long", "place": "Gym"}, "Gym"},
		{"long text", map[string]any{"kind": "option_1", "details": "Doors open\n at  6"}, "Doors open at 6"},
		{"a choice shows its label", map[string]any{"kind": "option_1"}, "Sports"},
		{"no usable answer", map[string]any{"count": float64(3)}, ""},
		{"cut by characters", map[string]any{"heading": strings.Repeat("é", 200)}, strings.Repeat("é", maxDerivedTitle)},
	}
	for _, tc := range cases {
		if got := deriveTitle(schema, tc.values); got != tc.want {
			t.Errorf("%s: got %q, want %q", tc.name, got, tc.want)
		}
	}
}
