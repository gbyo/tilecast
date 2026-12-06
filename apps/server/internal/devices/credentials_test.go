package devices

import "testing"

func TestReportedMacOSArchitecture(t *testing.T) {
	for _, test := range []struct {
		reported string
		want     string
	}{
		{"aarch64", "aarch64"},
		{"x86_64", "x86_64"},
		{"unknown", ""},
		{"", ""},
	} {
		family, architecture := reportedPlayerFamily("macos", test.reported)
		if family != "macos" || architecture != test.want {
			t.Errorf("macOS architecture %q: got %q/%q, want macos/%q", test.reported, family, architecture, test.want)
		}
	}
}
