package deployment

import (
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Remote access modes. The set is closed.
const (
	// RemoteNone serves Studio and Players only on the local network.
	RemoteNone = "none"
	// RemoteManagedHTTPS publishes a Supervisor-managed Caddy instance
	// that obtains a public certificate for an administrator's domain.
	RemoteManagedHTTPS = "managed-https"
	// RemoteCloudflareTunnel runs the official cloudflared connector with
	// a connector token that the administrator created in Cloudflare.
	RemoteCloudflareTunnel = "cloudflare-tunnel"
	// RemoteExternalProxy is a reverse proxy, tunnel, or ingress that the
	// administrator runs and configures. The Supervisor only publishes the
	// upstream and checks the public origin.
	RemoteExternalProxy = "external-proxy"
)

// RemoteModes lists the remote access modes.
var RemoteModes = []string{RemoteNone, RemoteManagedHTTPS, RemoteCloudflareTunnel, RemoteExternalProxy}

// TLS modes, derived from the remote access mode.
const (
	// TLSNone: browsers and Players use plain HTTP on the local network.
	TLSNone = "none"
	// TLSManaged: the managed Caddy proxy obtains and renews a publicly
	// trusted certificate with ACME.
	TLSManaged = "managed"
	// TLSCloudflare: the Cloudflare edge terminates TLS.
	TLSCloudflare = "cloudflare"
	// TLSExternal: a proxy the administrator runs terminates TLS.
	TLSExternal = "external"
)

// Ports of the managed HTTPS proxy. ACME HTTP validation needs port 80,
// so the ports are fixed.
const (
	ProxyHTTPPort  = 80
	ProxyHTTPSPort = 443
)

// DefaultRecoveryPort is the loopback port of the recovery binding.
const DefaultRecoveryPort = 8080

// Network is how staff and Players reach the installation. It is part of
// the desired state from schema 2. Every address in the project is derived
// from it: the Studio origin, the published bindings, the local Player
// address, and the managed proxy or tunnel.
type Network struct {
	// RecoveryPort is the loopback port that is always published. The
	// Supervisor checks readiness through it, and an administrator can
	// reach Studio through an SSH tunnel to it when every other path fails.
	RecoveryPort int          `json:"recoveryPort"`
	Local        LocalAccess  `json:"local"`
	Remote       RemoteAccess `json:"remote"`
	Discovery    Discovery    `json:"discovery"`
}

// LocalAccess publishes the Server directly on one trusted local address.
// In local-only mode, staff also open Studio there. With remote access,
// it is the address of local Players, which keep working when the
// Internet connection of the site is down.
type LocalAccess struct {
	Enabled bool `json:"enabled"`
	// Address is the host address the Server port is published on. It
	// must be a private, unique local, or shared address: plain HTTP is
	// never published on a public address.
	Address string `json:"address,omitempty"`
	Port    int    `json:"port,omitempty"`
	// Hostname is an optional DNS name that resolves to Address on the
	// local network, for example a DHCP reservation with a DNS entry. When
	// empty, Players use the address.
	Hostname string `json:"hostname,omitempty"`
}

// RemoteAccess is the public HTTPS origin of Studio and remote Players.
type RemoteAccess struct {
	Mode string `json:"mode"`
	// Hostname is the public DNS name staff open Studio at.
	Hostname string `json:"hostname,omitempty"`
	// Port is the public HTTPS port of an external proxy. Empty means 443.
	// Managed HTTPS and Cloudflare Tunnel always use 443.
	Port int `json:"port,omitempty"`
	// ProxyAddresses are the host addresses where the managed proxy
	// publishes ports 80 and 443. They are chosen explicitly: the proxy
	// never listens on every interface.
	ProxyAddresses []string `json:"proxyAddresses,omitempty"`
	// ACMEEmail is an optional contact for the certificate authority.
	ACMEEmail string `json:"acmeEmail,omitempty"`
	// UpstreamAddress is the host address an external proxy forwards to:
	// loopback when it runs on this host, or a private address. It is
	// published on the recovery port, or on the local port when it is the
	// local address.
	UpstreamAddress string `json:"upstreamAddress,omitempty"`
	// TunnelID is the public identifier of the Cloudflare tunnel, read
	// from the connector token. It is not a secret.
	TunnelID string `json:"tunnelId,omitempty"`
	// TokenSet records that the tunnel_token secret is in use. The token
	// itself is never part of the desired state.
	TokenSet bool `json:"tokenSet,omitempty"`
}

// Discovery advertises the local Player address with DNS-SD on the host.
type Discovery struct {
	Enabled bool `json:"enabled"`
	// Interface restricts the advertisement to one host interface. Empty
	// selects the interface that holds the local address.
	Interface string `json:"interface,omitempty"`
}

var (
	interfacePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.@-]{0,14}$`)
	dnsLabel         = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)
	emailPattern     = regexp.MustCompile(`^[A-Za-z0-9.!#$%&'*+/=?^_{|}~-]{1,64}@[A-Za-z0-9.-]{1,253}$`)
	tunnelIDPattern  = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
)

// TLSMode is the TLS configuration that the remote mode implies.
func (n Network) TLSMode() string {
	switch n.Remote.Mode {
	case RemoteManagedHTTPS:
		return TLSManaged
	case RemoteCloudflareTunnel:
		return TLSCloudflare
	case RemoteExternalProxy:
		return TLSExternal
	default:
		return TLSNone
	}
}

// Remote reports whether staff open Studio at a public HTTPS origin.
func (n Network) RemoteEnabled() bool { return n.Remote.Mode != "" && n.Remote.Mode != RemoteNone }

// Validate checks the network settings on their own. It does not touch the
// host: interface presence, ports in use, and DNS are preflight checks.
func (n Network) Validate() error {
	var problems []string
	add := func(format string, args ...any) { problems = append(problems, fmt.Sprintf(format, args...)) }

	if n.RecoveryPort < 1 || n.RecoveryPort > 65535 {
		add("network.recoveryPort must be between 1 and 65535")
	}
	local := n.Local
	if local.Enabled {
		address, err := netip.ParseAddr(local.Address)
		switch {
		case err != nil || address.Zone() != "":
			add("network.local.address must be an IP address without a zone")
		default:
			if problem := plaintextAddressProblem(address); problem != "" {
				add("network.local.address: %s", problem)
			}
		}
		if local.Hostname == "" && err == nil && (!address.Is4() || !address.IsPrivate()) {
			add("network.local.address: Players need a private IPv4 address or a .local hostname for HTTP")
		}
		if local.Port < 1 || local.Port > 65535 {
			add("network.local.port must be between 1 and 65535")
		}
		if local.Hostname != "" {
			if err := ValidateHostname(local.Hostname, true); err != nil {
				add("network.local.hostname: %v", err)
			} else if !strings.HasSuffix(local.Hostname, ".local") {
				add("network.local.hostname: Players need a .local hostname for HTTP")
			}
		}
	} else if local.Address != "" || local.Port != 0 || local.Hostname != "" {
		add("network.local must be empty when local access is off")
	}

	remote := n.Remote
	if !slices.Contains(RemoteModes, remote.Mode) {
		add("network.remote.mode must be one of %s", strings.Join(RemoteModes, ", "))
	}
	if remote.Mode == RemoteNone {
		if remote.Hostname != "" || remote.Port != 0 || len(remote.ProxyAddresses) > 0 || remote.ACMEEmail != "" ||
			remote.UpstreamAddress != "" || remote.TunnelID != "" || remote.TokenSet {
			add("network.remote must be empty when remote access is off")
		}
	} else if remote.Mode != "" {
		if err := ValidateHostname(remote.Hostname, false); err != nil {
			add("network.remote.hostname: %v", err)
		}
	}
	if remote.Mode != RemoteManagedHTTPS && (len(remote.ProxyAddresses) > 0 || remote.ACMEEmail != "") {
		add("network.remote.proxyAddresses and acmeEmail apply only to managed HTTPS")
	}
	if remote.Mode != RemoteCloudflareTunnel && (remote.TunnelID != "" || remote.TokenSet) {
		add("network.remote.tunnelId and tokenSet apply only to Cloudflare Tunnel")
	}
	if remote.Mode != RemoteExternalProxy && (remote.UpstreamAddress != "" || remote.Port != 0) {
		add("network.remote.upstreamAddress and port apply only to an external proxy")
	}
	switch remote.Mode {
	case RemoteManagedHTTPS:
		if len(remote.ProxyAddresses) == 0 || len(remote.ProxyAddresses) > 4 {
			add("managed HTTPS needs 1 to 4 proxy addresses")
		}
		seen := map[netip.Addr]bool{}
		for i, raw := range remote.ProxyAddresses {
			address, err := netip.ParseAddr(raw)
			if err != nil || address.Zone() != "" || address.String() != raw {
				add("network.remote.proxyAddresses[%d] must be an IP address in canonical form", i)
				continue
			}
			if address.Unmap().IsUnspecified() || address.IsMulticast() || address.IsLinkLocalUnicast() {
				add("network.remote.proxyAddresses[%d] must be one host address", i)
			}
			if seen[address] {
				add("network.remote.proxyAddresses[%d] repeats %s", i, raw)
			}
			seen[address] = true
			if local.Enabled && local.Address == raw && (local.Port == ProxyHTTPPort || local.Port == ProxyHTTPSPort) {
				add("the local port %d is used by the HTTPS proxy on %s", local.Port, raw)
			}
			if address.Unmap().IsLoopback() && n.RecoveryPort == ProxyHTTPPort || address.Unmap().IsLoopback() && n.RecoveryPort == ProxyHTTPSPort {
				add("the recovery port %d is used by the HTTPS proxy on loopback", n.RecoveryPort)
			}
		}
		if remote.ACMEEmail != "" && (!emailPattern.MatchString(remote.ACMEEmail) || strings.Contains(remote.ACMEEmail, "..")) {
			add("network.remote.acmeEmail must be an email address")
		}
	case RemoteCloudflareTunnel:
		if !remote.TokenSet {
			add("Cloudflare Tunnel needs a connector token")
		}
		if !tunnelIDPattern.MatchString(remote.TunnelID) {
			add("network.remote.tunnelId must be the tunnel UUID")
		}
	case RemoteExternalProxy:
		if remote.Port != 0 && (remote.Port < 1 || remote.Port > 65535) {
			add("network.remote.port must be between 1 and 65535")
		}
		address, err := netip.ParseAddr(remote.UpstreamAddress)
		switch {
		case err != nil || address.Zone() != "" || address.String() != remote.UpstreamAddress:
			add("network.remote.upstreamAddress must be an IP address in canonical form")
		case address.Unmap().IsLoopback():
		default:
			if problem := plaintextAddressProblem(address); problem != "" {
				add("network.remote.upstreamAddress: %s", problem)
			}
		}
	}

	if n.Discovery.Enabled && !local.Enabled {
		add("discovery advertises the local address, so it needs local access")
	}
	if n.Discovery.Interface != "" && !interfacePattern.MatchString(n.Discovery.Interface) {
		add("network.discovery.interface must be an interface name")
	}
	if !n.Discovery.Enabled && n.Discovery.Interface != "" {
		add("network.discovery.interface applies only when discovery is on")
	}
	if len(problems) > 0 {
		return fmt.Errorf("%w: %s", ErrInvalid, strings.Join(problems, "; "))
	}
	return nil
}

// plaintextAddressProblem explains why plain HTTP must not be published on
// address, or returns "". Loopback, private, unique local, and shared
// (100.64.0.0/10) addresses are allowed. A public address would publish
// Studio sign-in without TLS to the Internet.
func plaintextAddressProblem(address netip.Addr) string {
	address = address.Unmap()
	switch {
	case address.IsUnspecified():
		return "an unspecified address publishes on every interface; choose one host address"
	case address.IsLoopback():
		return "use the recovery binding for loopback"
	case address.IsMulticast() || address.IsLinkLocalUnicast() || address.IsLinkLocalMulticast():
		return "a link-local or multicast address is not reachable by Players"
	case address.IsPrivate() || sharedAddressSpace.Contains(address):
		return ""
	default:
		return "plain HTTP is not published on a public address; use HTTPS for remote access"
	}
}

var sharedAddressSpace = netip.MustParsePrefix("100.64.0.0/10")

// ValidateHostname checks a DNS name an administrator typed. A public
// name needs at least two labels and cannot be a .local name, an IP
// address, or a single label. A local name may be a .local or a single
// label name.
func ValidateHostname(name string, local bool) error {
	if name == "" || len(name) > 253 {
		return errors.New("enter a host name of 1 to 253 characters")
	}
	if name != strings.ToLower(name) || strings.HasSuffix(name, ".") {
		return errors.New("write the host name in lowercase without a trailing dot")
	}
	if _, err := netip.ParseAddr(name); err == nil {
		return errors.New("enter a host name, not an IP address")
	}
	labels := strings.Split(name, ".")
	for _, label := range labels {
		if !dnsLabel.MatchString(label) {
			return errors.New("a host name has letters, digits, and hyphens separated by dots; convert international names to xn-- form")
		}
	}
	if local {
		return nil
	}
	if len(labels) < 2 {
		return errors.New("enter a fully qualified domain name such as signage.example.org")
	}
	switch labels[len(labels)-1] {
	case "local", "localhost", "internal", "invalid", "test", "example", "home", "lan", "arpa":
		return errors.New("a publicly trusted certificate needs a public domain name")
	}
	return nil
}

// Bindings are the Server bindings the network settings need: the
// loopback recovery binding first, then the local address.
func (n Network) Bindings() []Binding {
	bindings := []Binding{{Address: "127.0.0.1", Port: n.RecoveryPort}}
	if n.Local.Enabled {
		bindings = append(bindings, Binding{Address: n.Local.Address, Port: n.Local.Port})
	}
	if n.Remote.Mode == RemoteExternalProxy {
		upstream := n.ExternalUpstream()
		if !slices.Contains(bindings, upstream) {
			bindings = append(bindings, upstream)
		}
	}
	return bindings
}

// ExternalUpstream is the binding an external proxy forwards to.
func (n Network) ExternalUpstream() Binding {
	address, err := netip.ParseAddr(n.Remote.UpstreamAddress)
	if err == nil && address.Unmap().IsLoopback() {
		return Binding{Address: "127.0.0.1", Port: n.RecoveryPort}
	}
	if n.Local.Enabled && n.Local.Address == n.Remote.UpstreamAddress {
		return Binding{Address: n.Local.Address, Port: n.Local.Port}
	}
	return Binding{Address: n.Remote.UpstreamAddress, Port: n.RecoveryPort}
}

// StudioOrigin is the canonical origin staff use. It becomes
// TILECAST_PUBLIC_URL, the cookie, CSRF, and passkey origin.
func (n Network) StudioOrigin() string {
	if n.RemoteEnabled() {
		host := n.Remote.Hostname
		if n.Remote.Mode == RemoteExternalProxy && n.Remote.Port != 0 && n.Remote.Port != 443 {
			host += ":" + strconv.Itoa(n.Remote.Port)
		}
		return "https://" + host
	}
	if local := n.LocalPlayerOrigin(); local != "" {
		return local
	}
	return httpOrigin("127.0.0.1", n.RecoveryPort)
}

// LocalPlayerOrigin is the plain HTTP origin of local Players, or "".
func (n Network) LocalPlayerOrigin() string {
	if !n.Local.Enabled {
		return ""
	}
	host := n.Local.Hostname
	if host == "" {
		host = n.Local.Address
	}
	return httpOrigin(host, n.Local.Port)
}

// PlayerOrigins lists every origin a Player may be given: the local
// address first, then the public origin. Both reach the same Server.
func (n Network) PlayerOrigins() []string {
	var origins []string
	if local := n.LocalPlayerOrigin(); local != "" {
		origins = append(origins, local)
	}
	if n.RemoteEnabled() {
		origins = append(origins, n.StudioOrigin())
	}
	if len(origins) == 0 {
		origins = append(origins, n.StudioOrigin())
	}
	return origins
}

func httpOrigin(host string, port int) string {
	if address, err := netip.ParseAddr(host); err == nil && address.Is6() && !address.Is4In6() {
		host = "[" + address.String() + "]"
	}
	if port == 80 {
		return "http://" + host
	}
	return "http://" + host + ":" + strconv.Itoa(port)
}

// LegacyNetwork derives network settings from a schema 1 desired state,
// which had only a public URL and bindings. The result describes what the
// generation does; it may not be valid as a new configuration, for
// example when a binding is a public address. A schema 1 generation keeps
// rendering exactly as before. The derived settings become part of the
// desired state only when an Owner saves a network change.
func LegacyNetwork(desired DesiredState) Network {
	network := Network{RecoveryPort: DefaultRecoveryPort, Remote: RemoteAccess{Mode: RemoteNone}}
	for _, binding := range desired.Bindings {
		if binding.Loopback() {
			network.RecoveryPort = binding.Port
			break
		}
	}
	for _, binding := range desired.Bindings {
		if !binding.Loopback() {
			network.Local = LocalAccess{Enabled: true, Address: binding.Address, Port: binding.Port}
			break
		}
	}
	parsed, err := url.Parse(desired.PublicURL)
	if err != nil {
		return network
	}
	host := parsed.Hostname()
	if parsed.Scheme == "https" {
		network.Remote = RemoteAccess{Mode: RemoteExternalProxy, Hostname: host, UpstreamAddress: "127.0.0.1"}
		if port, err := strconv.Atoi(parsed.Port()); err == nil && port != 443 {
			network.Remote.Port = port
		}
		if network.Local.Enabled {
			network.Remote.UpstreamAddress = network.Local.Address
		}
		return network
	}
	if network.Local.Enabled {
		if _, err := netip.ParseAddr(host); err != nil {
			network.Local.Hostname = host
		}
	}
	return network
}

// EffectiveNetwork returns the network settings of a desired state of any
// schema, and whether they were derived from a schema 1 state.
func (d DesiredState) EffectiveNetwork() (Network, bool) {
	if d.Network != nil {
		return *d.Network, false
	}
	return LegacyNetwork(d), true
}

// WithNetwork returns the schema 2 desired state for network settings.
// The public URL and bindings are derived from them, so the two
// representations cannot disagree.
func (d DesiredState) WithNetwork(network Network) DesiredState {
	next := d
	next.SchemaVersion = SchemaVersion
	next.Network = &network
	next.PublicURL = network.StudioOrigin()
	next.Bindings = network.Bindings()
	return next
}

// validateNetwork checks that a schema 2 state agrees with its network
// settings.
func (d DesiredState) validateNetwork(add func(string, ...any)) {
	if d.SchemaVersion < 2 {
		if d.Network != nil {
			add("schema 1 has no network settings")
		}
		if d.Images.Proxy != "" || d.Images.Tunnel != "" {
			add("schema 1 has no proxy or tunnel image")
		}
		return
	}
	if d.Network == nil {
		add("network settings are required")
		return
	}
	network := *d.Network
	if err := network.Validate(); err != nil {
		add("%v", strings.TrimPrefix(err.Error(), ErrInvalid.Error()+": "))
		return
	}
	if d.PublicURL != network.StudioOrigin() {
		add("publicUrl must be the Studio origin of the network settings, %s", network.StudioOrigin())
	}
	if !slices.Equal(d.Bindings, network.Bindings()) {
		add("bindings must be the bindings of the network settings")
	}
	// The release pins the optional images whether or not they are in
	// use, so an Owner can change the mode without a new release.
	if network.Remote.Mode == RemoteManagedHTTPS && d.Images.Proxy == "" {
		add("managed HTTPS needs the approved proxy image of the release")
	}
	if network.Remote.Mode == RemoteCloudflareTunnel && d.Images.Tunnel == "" {
		add("Cloudflare Tunnel needs the approved connector image of the release")
	}
	if d.Images.Proxy != "" {
		if err := pinnedReference(d.Images.Proxy); err != nil {
			add("images.proxy: %v", err)
		}
	}
	if d.Images.Tunnel != "" {
		if err := pinnedReference(d.Images.Tunnel); err != nil {
			add("images.tunnel: %v", err)
		}
	}
}
