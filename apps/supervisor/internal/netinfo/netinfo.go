// Package netinfo reads the network interfaces of the host and explains
// which addresses can serve Tilecast on the local network. It only reads:
// it never changes an interface, an address, a route, DHCP, or a firewall.
package netinfo

import (
	"net"
	"net/netip"
	"slices"
	"sort"
	"strings"
)

// Interface kinds.
const (
	KindLoopback  = "loopback"
	KindEthernet  = "ethernet"
	KindWireless  = "wireless"
	KindContainer = "container"
	KindVPN       = "vpn"
	KindVirtual   = "virtual"
)

// Address scopes.
const (
	ScopeLoopback    = "loopback"
	ScopePrivate     = "private"
	ScopeShared      = "shared"
	ScopeUniqueLocal = "unique-local"
	ScopeLinkLocal   = "link-local"
	ScopePublic      = "public"
)

// Address is one address of an interface.
type Address struct {
	Address string `json:"address"`
	Prefix  int    `json:"prefix"`
	Family  string `json:"family"`
	Scope   string `json:"scope"`
	// Dynamic is true when the address has a finite lifetime, which means
	// DHCP or stateless autoconfiguration assigned it and it can change.
	// DynamicKnown is false when the host did not report lifetimes.
	Dynamic      bool `json:"dynamic"`
	DynamicKnown bool `json:"dynamicKnown"`
	// Usable says whether Tilecast may publish plain HTTP on the address.
	Usable bool `json:"usable"`
	// Reason explains an address that is not usable.
	Reason string `json:"reason,omitempty"`
}

// Interface is one host interface.
type Interface struct {
	Name         string    `json:"name"`
	Kind         string    `json:"kind"`
	Up           bool      `json:"up"`
	DefaultRoute bool      `json:"defaultRoute"`
	Addresses    []Address `json:"addresses"`
	// Excluded interfaces are never offered: loopback, container bridges,
	// and other virtual devices.
	Excluded bool `json:"excluded"`
	// RequiresExplicit is true for a VPN interface, which is offered only
	// when an administrator selects it.
	RequiresExplicit bool `json:"requiresExplicit"`
}

// Recommendation is the suggested local address.
type Recommendation struct {
	Interface string `json:"interface"`
	Address   string `json:"address"`
	// Dynamic warns that the address can change after a DHCP renewal.
	Dynamic bool `json:"dynamic"`
}

// Report is the result of one inspection.
type Report struct {
	Interfaces     []Interface     `json:"interfaces"`
	Recommendation *Recommendation `json:"recommendation,omitempty"`
}

// Raw is what the operating system reports for one interface.
type Raw struct {
	Name      string
	Up        bool
	Running   bool
	Loopback  bool
	Wireless  bool
	Physical  bool
	Addresses []netip.Prefix
}

// Facts are the host details beyond the interface list.
type Facts struct {
	// DefaultRoutes are the interfaces that carry a default route.
	DefaultRoutes []string
	// Dynamic maps an address to whether its lifetime is finite. A
	// missing entry means unknown.
	Dynamic map[netip.Addr]bool
}

var (
	containerPrefixes = []string{"docker", "br-", "veth", "cni", "flannel", "cali", "virbr", "vxlan", "podman", "cilium", "kube", "lxc", "lxd", "vnet", "weave", "tunl", "dummy", "ip6tnl", "sit", "gre"}
	vpnPrefixes       = []string{"tun", "tap", "wg", "tailscale", "zt", "ppp", "ipsec", "utun", "nebula", "vpn"}
	sharedSpace       = netip.MustParsePrefix("100.64.0.0/10")
)

// Classify turns raw interfaces into a report. It is pure, so tests can
// describe any host.
func Classify(raw []Raw, facts Facts) Report {
	report := Report{Interfaces: []Interface{}}
	for _, item := range raw {
		iface := Interface{
			Name:         item.Name,
			Kind:         kind(item),
			Up:           item.Up && item.Running,
			DefaultRoute: slices.Contains(facts.DefaultRoutes, item.Name),
			Addresses:    []Address{},
		}
		switch iface.Kind {
		case KindLoopback, KindContainer, KindVirtual:
			iface.Excluded = true
		case KindVPN:
			iface.RequiresExplicit = true
		}
		for _, prefix := range item.Addresses {
			address := prefix.Addr().Unmap()
			entry := Address{Address: address.String(), Prefix: prefix.Bits(), Family: "ipv4", Scope: scope(address)}
			if address.Is6() {
				entry.Family = "ipv6"
			}
			if dynamic, ok := facts.Dynamic[address]; ok {
				entry.Dynamic, entry.DynamicKnown = dynamic, true
			}
			entry.Usable, entry.Reason = usable(iface, entry)
			iface.Addresses = append(iface.Addresses, entry)
		}
		sort.SliceStable(iface.Addresses, func(i, j int) bool {
			return iface.Addresses[i].Family < iface.Addresses[j].Family
		})
		report.Interfaces = append(report.Interfaces, iface)
	}
	report.Recommendation = recommend(report.Interfaces)
	return report
}

func kind(item Raw) string {
	name := strings.ToLower(item.Name)
	switch {
	case item.Loopback || name == "lo":
		return KindLoopback
	case hasPrefix(name, containerPrefixes):
		return KindContainer
	case hasPrefix(name, vpnPrefixes):
		return KindVPN
	case item.Wireless || strings.HasPrefix(name, "wl"):
		return KindWireless
	case item.Physical || strings.HasPrefix(name, "en") || strings.HasPrefix(name, "eth"):
		return KindEthernet
	default:
		return KindVirtual
	}
}

func hasPrefix(name string, prefixes []string) bool {
	for _, prefix := range prefixes {
		if strings.HasPrefix(name, prefix) {
			return true
		}
	}
	return false
}

func scope(address netip.Addr) string {
	switch {
	case address.IsLoopback():
		return ScopeLoopback
	case address.IsLinkLocalUnicast():
		return ScopeLinkLocal
	case address.Is4() && address.IsPrivate():
		return ScopePrivate
	case address.Is6() && address.IsPrivate():
		return ScopeUniqueLocal
	case sharedSpace.Contains(address):
		return ScopeShared
	default:
		return ScopePublic
	}
}

func usable(iface Interface, address Address) (bool, string) {
	switch {
	case iface.Excluded:
		return false, "internal"
	case !iface.Up:
		return false, "disconnected"
	case address.Scope == ScopeLinkLocal:
		return false, "link-local"
	case address.Scope == ScopePublic:
		return false, "public"
	case address.Scope == ScopeLoopback:
		return false, "internal"
	}
	return true, ""
}

// recommend picks a usable IPv4 address on an interface with the default
// route, then any usable IPv4 address, then any usable address. A VPN
// interface is never recommended. With two equally good candidates on
// different interfaces, it recommends nothing, so an administrator
// chooses instead of a guess.
func recommend(interfaces []Interface) *Recommendation {
	type candidate struct {
		iface   Interface
		address Address
		score   int
	}
	var candidates []candidate
	for _, iface := range interfaces {
		if iface.Excluded || iface.RequiresExplicit {
			continue
		}
		for _, address := range iface.Addresses {
			if !address.Usable {
				continue
			}
			score := 0
			if iface.DefaultRoute {
				score += 4
			}
			if address.Family == "ipv4" {
				score += 2
			}
			if !address.Dynamic {
				score++
			}
			candidates = append(candidates, candidate{iface, address, score})
		}
	}
	if len(candidates) == 0 {
		return nil
	}
	sort.SliceStable(candidates, func(i, j int) bool { return candidates[i].score > candidates[j].score })
	best := candidates[0]
	for _, other := range candidates[1:] {
		if other.score == best.score && other.iface.Name != best.iface.Name {
			return nil
		}
	}
	return &Recommendation{Interface: best.iface.Name, Address: best.address.Address, Dynamic: best.address.Dynamic}
}

// Lookup returns the interface that holds address in the report.
func (r Report) Lookup(address string) (Interface, Address, bool) {
	for _, iface := range r.Interfaces {
		for _, entry := range iface.Addresses {
			if entry.Address == address {
				return iface, entry, true
			}
		}
	}
	return Interface{}, Address{}, false
}

// Inspect reads the host.
func Inspect() (Report, error) {
	interfaces, err := net.Interfaces()
	if err != nil {
		return Report{}, err
	}
	raw := make([]Raw, 0, len(interfaces))
	for _, iface := range interfaces {
		item := Raw{
			Name:     iface.Name,
			Up:       iface.Flags&net.FlagUp != 0,
			Running:  iface.Flags&net.FlagRunning != 0,
			Loopback: iface.Flags&net.FlagLoopback != 0,
		}
		item.Wireless, item.Physical = deviceFacts(iface.Name)
		addresses, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, address := range addresses {
			network, ok := address.(*net.IPNet)
			if !ok {
				continue
			}
			ip, ok := netip.AddrFromSlice(network.IP)
			if !ok {
				continue
			}
			bits, _ := network.Mask.Size()
			item.Addresses = append(item.Addresses, netip.PrefixFrom(ip.Unmap(), bits))
		}
		raw = append(raw, item)
	}
	return Classify(raw, hostFacts()), nil
}
