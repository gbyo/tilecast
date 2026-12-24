package media

import "testing"

func TestSourceImageAddressShape(t *testing.T) {
	for address, allowed := range map[string]bool{
		"https://example.com/a.png":           true,
		"https://cdn.example.com/a.png?w=640": true,
		"https://127.0.0.1:8443/a.png":        true,
		"https://[2606:4700::1111]/a.png":     true,
		"https://example.com":                 true,
		"http://example.com/a.png":            false,
		"https://user@example.com/a.png":      false,
		"https://example.com/a.png#top":       false,
		"https://example.com/a b.png":         false,
		"https://-example.com/a.png":          false,
		"ftp://example.com/a.png":             false,
		" https://example.com/a.png":          false,
	} {
		if got := sourceImageAddress.MatchString(address); got != allowed {
			t.Errorf("%q: allowed %v, want %v", address, got, allowed)
		}
	}
}
