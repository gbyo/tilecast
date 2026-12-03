package netinfo

import (
	"net/netip"
	"testing"
)

func prefixes(values ...string) []netip.Prefix {
	var out []netip.Prefix
	for _, value := range values {
		out = append(out, netip.MustParsePrefix(value))
	}
	return out
}

func TestClassifyExcludesInternalInterfacesAndExplainsAddresses(t *testing.T) {
	report := Classify([]Raw{
		{Name: "lo", Up: true, Running: true, Loopback: true, Addresses: prefixes("127.0.0.1/8", "::1/128")},
		{Name: "eth0", Up: true, Running: true, Physical: true, Addresses: prefixes("192.168.1.10/24", "fe80::1/64", "fd12:3456::10/64", "2001:db8::10/64")},
		{Name: "docker0", Up: true, Running: true, Addresses: prefixes("172.17.0.1/16")},
		{Name: "br-1a2b3c", Up: true, Running: true, Addresses: prefixes("172.18.0.1/16")},
		{Name: "veth12ab", Up: true, Running: true},
		{Name: "wg0", Up: true, Running: true, Addresses: prefixes("10.8.0.2/24")},
		{Name: "wlan0", Up: true, Running: false, Wireless: true, Addresses: prefixes("192.168.50.20/24")},
		{Name: "eth1", Up: true, Running: true, Physical: true, Addresses: prefixes("203.0.113.5/24")},
	}, Facts{DefaultRoutes: []string{"eth0"}, Dynamic: map[netip.Addr]bool{netip.MustParseAddr("192.168.1.10"): true}})

	byName := map[string]Interface{}
	for _, iface := range report.Interfaces {
		byName[iface.Name] = iface
	}
	for _, name := range []string{"lo", "docker0", "br-1a2b3c", "veth12ab"} {
		if !byName[name].Excluded {
			t.Errorf("%s is offered", name)
		}
	}
	if !byName["wg0"].RequiresExplicit || byName["wg0"].Kind != KindVPN {
		t.Error("a VPN interface does not require an explicit choice")
	}
	if byName["wlan0"].Up || byName["wlan0"].Addresses[0].Reason != "disconnected" {
		t.Error("a disconnected interface is offered")
	}
	want := map[string]string{"192.168.1.10": "", "fe80::1": "link-local", "fd12:3456::10": "", "2001:db8::10": "public"}
	for _, address := range byName["eth0"].Addresses {
		if reason, ok := want[address.Address]; ok && reason != address.Reason {
			t.Errorf("%s reason = %q, want %q", address.Address, address.Reason, reason)
		}
	}
	if _, address, _ := report.Lookup("203.0.113.5"); address.Usable || address.Scope != ScopePublic {
		t.Error("a public address may carry plain HTTP")
	}
	if report.Recommendation == nil || report.Recommendation.Address != "192.168.1.10" || !report.Recommendation.Dynamic {
		t.Fatalf("recommendation = %+v", report.Recommendation)
	}
}

func TestClassifyDoesNotGuessBetweenEqualInterfaces(t *testing.T) {
	report := Classify([]Raw{
		{Name: "eth0", Up: true, Running: true, Physical: true, Addresses: prefixes("192.168.1.10/24")},
		{Name: "eth1", Up: true, Running: true, Physical: true, Addresses: prefixes("10.0.0.10/24")},
	}, Facts{})
	if report.Recommendation != nil {
		t.Fatalf("recommended %+v between two equal interfaces", report.Recommendation)
	}
	report = Classify([]Raw{
		{Name: "eth0", Up: true, Running: true, Physical: true, Addresses: prefixes("192.168.1.10/24")},
		{Name: "eth1", Up: true, Running: true, Physical: true, Addresses: prefixes("10.0.0.10/24")},
	}, Facts{DefaultRoutes: []string{"eth1"}})
	if report.Recommendation == nil || report.Recommendation.Interface != "eth1" {
		t.Fatalf("recommendation = %+v, want the default route", report.Recommendation)
	}
}

func TestClassifyLoopbackOnlyHostHasNoRecommendation(t *testing.T) {
	report := Classify([]Raw{{Name: "lo", Up: true, Running: true, Loopback: true, Addresses: prefixes("127.0.0.1/8")}}, Facts{})
	if report.Recommendation != nil {
		t.Fatal("recommended a loopback address")
	}
}

func TestClassifyPrefersIPv4ButAcceptsIPv6Only(t *testing.T) {
	report := Classify([]Raw{{Name: "eth0", Up: true, Running: true, Physical: true, Addresses: prefixes("fd00::20/64")}}, Facts{DefaultRoutes: []string{"eth0"}})
	if report.Recommendation == nil || report.Recommendation.Address != "fd00::20" {
		t.Fatalf("recommendation = %+v", report.Recommendation)
	}
	report = Classify([]Raw{{Name: "eth0", Up: true, Running: true, Physical: true, Addresses: prefixes("fd00::20/64", "192.168.7.4/24")}}, Facts{})
	if report.Recommendation == nil || report.Recommendation.Address != "192.168.7.4" {
		t.Fatalf("recommendation = %+v", report.Recommendation)
	}
	report = Classify([]Raw{{Name: "eth0", Up: true, Running: true, Physical: true, Addresses: prefixes("100.72.1.9/10")}}, Facts{})
	if _, address, _ := report.Lookup("100.72.1.9"); !address.Usable || address.Scope != ScopeShared {
		t.Fatal("a shared (CGNAT) address is not offered")
	}
}

func TestInspectReadsThisHost(t *testing.T) {
	report, err := Inspect()
	if err != nil {
		t.Fatal(err)
	}
	if len(report.Interfaces) == 0 {
		t.Fatal("no interfaces")
	}
}
