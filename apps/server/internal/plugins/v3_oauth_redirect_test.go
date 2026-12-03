package plugins

import "testing"

func TestLocalStudioPathRefusesOtherOrigins(t *testing.T) {
	for route, want := range map[string]bool{
		"/plugins/sample":        true,
		"/":                      true,
		"":                       false,
		"plugins/sample":         false,
		"//evil.example":         false,
		"/\\evil.example":        false,
		"/plugins\\..\\evil":     false,
		"/plugins/\nset-cookie":  false,
		"/plugins/\x7fsample":    false,
		"https://evil.example/x": false,
	} {
		if got := localStudioPath(route); got != want {
			t.Errorf("localStudioPath(%q) = %v, want %v", route, got, want)
		}
	}
}
