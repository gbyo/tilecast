package packages

import (
	"testing"

	"github.com/tilecast/tilecast/apps/server/internal/version"
)

func TestAllowsTilecastRange(t *testing.T) {
	for _, tc := range []struct {
		versionRange, serverVersion string
		allowed                     bool
	}{
		{">=1.6.0 <2.0.0", version.DevelopmentVersion, true},
		{"", version.DevelopmentVersion, false},
		{">=1.6.0 || <2.0.0", version.DevelopmentVersion, false},
		{">=1.6.0 <2.0.0", "1.6.0", true},
		{">=1.6.0 <2.0.0", "1.5.9", false},
		{">=1.6.0 <2.0.0", "2.0.0", false},
		{">=1.6.0 <2.0.0", "1.6.0-beta.1", true},
		{">=1.6.0 <2.0.0", "1.5.9-beta.1", false},
		{">=1.6.0 <2.0.0", "2.0.0-beta.1", false},
		{">=1.6.0 <2.0.0", "unknown", false},
		{">=1.6.0 <2.0.0", "1.6.0-dev", false},
	} {
		if got := AllowsTilecastRange(tc.versionRange, tc.serverVersion); got != tc.allowed {
			t.Errorf("AllowsTilecastRange(%q, %q) = %v, want %v", tc.versionRange, tc.serverVersion, got, tc.allowed)
		}
	}
}
