package regional

import "testing"

func TestNormalizeTimezone(t *testing.T) {
	for _, tc := range []struct{ input, want string }{
		{" UTC ", "UTC"},
		{"America/Chicago", "America/Chicago"},
	} {
		if got, err := NormalizeTimezone(tc.input); err != nil || got != tc.want {
			t.Errorf("NormalizeTimezone(%q) = %q, %v; want %q", tc.input, got, err, tc.want)
		}
	}
	for _, input := range []string{"", "  ", "Local", "EST", "Not/AZone"} {
		if got, err := NormalizeTimezone(input); err == nil {
			t.Errorf("NormalizeTimezone(%q) accepted %q", input, got)
		}
	}
}
