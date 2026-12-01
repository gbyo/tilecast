package main

import "testing"

func TestDefaultPublicURL(t *testing.T) {
	for _, tc := range []struct {
		name     string
		bindings []string
		explicit string
		want     string
	}{
		{"default LAN", []string{"127.0.0.1:8080", "192.168.1.42:8080"}, "", "http://192.168.1.42:8080"},
		{"explicit binding", []string{"192.168.1.42:9090"}, "", "http://192.168.1.42:9090"},
		{"IPv6", []string{"[::1]:8080", "[fd00::42]:9090"}, "", "http://[fd00::42]:9090"},
		{"loopback only", []string{"[::1]:9090", "127.0.0.1:8080"}, "", "http://[::1]:9090"},
		{"explicit URL", []string{"127.0.0.1:8080", "192.168.1.42:8080"}, "https://tilecast.example.org", "https://tilecast.example.org"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			bindings, err := parseBindings(tc.bindings)
			if err != nil {
				t.Fatal(err)
			}
			if got := defaultPublicURL(tc.explicit, bindings); got != tc.want {
				t.Fatalf("public URL = %q, want %q", got, tc.want)
			}
		})
	}
}
