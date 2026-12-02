package discovery

import (
	"context"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/libp2p/zeroconf/v2"
	"github.com/tilecast/tilecast/apps/server/internal/devices"
)

// Run on a multicast-capable test network. Ordinary unit-test environments
// (including some CI containers) cannot send or receive LAN multicast.
func TestAdvertiseDNSService(t *testing.T) {
	if os.Getenv("TILECAST_TEST_MDNS") != "1" {
		t.Skip("set TILECAST_TEST_MDNS=1 on a multicast-capable test network")
	}
	identity := devices.Identity{OrganizationName: "Discovery Test", InstallationID: "123e4567-e89b-12d3-a456-426614174000"}
	const publicURL = "https://tilecast-test.local:8443/"
	server, err := Advertise(identity, publicURL)
	if err != nil {
		t.Fatal(err)
	}
	defer server.Shutdown()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	entries := make(chan *zeroconf.ServiceEntry)
	done := make(chan error, 1)
	go func() { done <- zeroconf.Browse(ctx, "_tilecast._tcp", "local.", entries) }()
	var discovered *zeroconf.ServiceEntry
	for {
		select {
		case entry, ok := <-entries:
			if !ok {
				entries = nil
				continue
			}
			if !slices.Contains(entry.Text, "installation-id="+identity.InstallationID) {
				continue
			}
			discovered = entry
			// Keep draining until Browse returns; the library sends results on
			// the channel without selecting on context cancellation.
			cancel()
		case err := <-done:
			if err != nil {
				t.Fatal(err)
			}
			if discovered == nil {
				t.Fatal("Tilecast DNS-SD advertisement was not discovered")
			}
			// Names returned by the resolver use DNS presentation escaping.
			if discovered.Instance != `Tilecast\ -\ Discovery\ Test` || discovered.Port != 8443 ||
				!slices.Contains(discovered.Text, "base-url=https://tilecast-test.local:8443") ||
				!slices.Contains(discovered.Text, "path=/api/v1/system/identity") || !slices.Contains(discovered.Text, "api-version=v1") {
				t.Fatalf("unexpected DNS-SD advertisement: %+v", discovered)
			}
			return
		}
	}
}

func TestAdvertisedPort(t *testing.T) {
	tests := []struct {
		name      string
		publicURL string
		want      int
		wantErr   bool
	}{
		{name: "http default", publicURL: "http://tilecast.local", want: 80},
		{name: "https default", publicURL: "https://signage.example.org", want: 443},
		{name: "http explicit", publicURL: "http://tilecast.local:8080", want: 8080},
		{name: "https explicit", publicURL: "https://signage.example.org:8443", want: 8443},
		{name: "unsupported scheme", publicURL: "ftp://signage.example.org", wantErr: true},
		{name: "missing host", publicURL: "https:///tilecast", wantErr: true},
		{name: "zero port", publicURL: "http://tilecast.local:0", wantErr: true},
		{name: "overflow port", publicURL: "http://tilecast.local:65536", wantErr: true},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := advertisedPort(tt.publicURL)
			if tt.wantErr {
				if err == nil {
					t.Fatalf("advertisedPort(%q) returned %d; expected an error", tt.publicURL, got)
				}
				return
			}
			if err != nil {
				t.Fatalf("advertisedPort(%q): %v", tt.publicURL, err)
			}
			if got != tt.want {
				t.Fatalf("advertisedPort(%q) = %d; want %d", tt.publicURL, got, tt.want)
			}
		})
	}
}
