//go:build linux

package supervisor

import "testing"

func TestParseProcAddress(t *testing.T) {
	for raw, want := range map[string]string{
		"0100007F:1F90":                         "127.0.0.1:8080",
		"0A01A8C0:0050":                         "192.168.1.10:80",
		"00000000000000000000000000000000:01BB": "[::]:443",
	} {
		got, ok := parseProcAddress(raw)
		if !ok || got.String() != want {
			t.Errorf("%s = %s, want %s", raw, got, want)
		}
	}
}
