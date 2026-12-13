package supervisor

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/discovery"
	"github.com/tilecast/tilecast/apps/supervisor/internal/netinfo"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
)

// Job kinds of network operations.
const (
	JobNetworkChange  = "network-change"
	JobNetworkResume  = "network-confirm"
	JobNetworkRestore = "network-reset"
)

// Checkpoints of a network change.
const (
	CheckpointNetworkPrepared   = "network-prepared"
	CheckpointNetworkApplied    = "network-applied"
	CheckpointNetworkVerified   = "network-verified"
	CheckpointNetworkConfirmed  = "network-confirmed"
	CheckpointNetworkRolledBack = "network-rolled-back"
)

// DefaultConfirmationWindow is how long a change that moves Studio waits
// for an Owner to confirm it from the new address.
const DefaultConfirmationWindow = 10 * time.Minute

// Errors of network operations.
var (
	// ErrNetworkPending answers a change while another one waits for
	// confirmation or recovery.
	ErrNetworkPending = errors.New("a network change is in progress")
	// ErrNoNetworkChange answers a confirm or cancel without a pending
	// change.
	ErrNoNetworkChange = errors.New("no network change is waiting")
	// ErrWrongOrigin answers a confirmation that did not arrive through the
	// new Studio address.
	ErrWrongOrigin = errors.New("the confirmation did not come from the new address")
	// ErrNotReady answers a confirmation before the change can accept it.
	ErrNotReady = errors.New("the network change is not waiting for confirmation yet")
	// ErrModeUnavailable answers a mode whose image the release does not
	// provide.
	ErrModeUnavailable = errors.New("this release does not provide the remote access mode")
)

// Token actions for the tunnel connector token.
const (
	TokenKeep    = "keep"
	TokenReplace = "replace"
	TokenRemove  = "remove"
)

// NetworkChange is a proposed network configuration.
type NetworkChange struct {
	Revision uint64
	Network  deployment.Network
	// TokenAction says what happens to the Cloudflare Tunnel token.
	TokenAction string
	// Token is used only with TokenReplace. It is written to the secret
	// file and never stored, logged, or returned anywhere else.
	Token string
	// provision plans a tunnel that automatic Cloudflare setup creates
	// later. Only the Supervisor sets it, and only to plan: the tunnel ID
	// is a placeholder until the tunnel exists.
	provision bool
}

// placeholderTunnelID stands for a tunnel that is not created yet. It is
// never part of a stored generation.
const placeholderTunnelID = "00000000-0000-4000-8000-000000000000"

// TunnelToken is the content of a Cloudflare Tunnel connector token. Only
// the tunnel ID leaves this package.
type tunnelToken struct {
	AccountTag   string `json:"a"`
	TunnelID     string `json:"t"`
	TunnelSecret string `json:"s"`
}

var (
	accountTagPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)
	tunnelUUIDPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
)

// ErrInvalidToken answers a value that is not a connector token. The
// message never repeats the value.
var ErrInvalidToken = fmt.Errorf("%w: the value is not a Cloudflare Tunnel connector token. Copy the token from the tunnel's install command in Cloudflare", deployment.ErrInvalid)

// ParseTunnelToken checks a connector token and returns its tunnel ID. A
// connector token lets cloudflared run the tunnel. It does not let
// Tilecast change DNS or any other Cloudflare setting.
func ParseTunnelToken(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if len(raw) < 64 || len(raw) > 4096 || strings.ContainsAny(raw, " \t\r\n") {
		return "", ErrInvalidToken
	}
	var decoded []byte
	var err error
	for _, encoding := range []*base64.Encoding{base64.StdEncoding, base64.RawStdEncoding, base64.URLEncoding, base64.RawURLEncoding} {
		if decoded, err = encoding.DecodeString(raw); err == nil {
			break
		}
	}
	if err != nil {
		return "", ErrInvalidToken
	}
	var token tunnelToken
	decoder := json.NewDecoder(strings.NewReader(string(decoded)))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&token); err != nil {
		return "", ErrInvalidToken
	}
	secret, err := base64.StdEncoding.DecodeString(token.TunnelSecret)
	if !accountTagPattern.MatchString(token.AccountTag) || !tunnelUUIDPattern.MatchString(token.TunnelID) || err != nil || len(secret) < 32 {
		return "", ErrInvalidToken
	}
	return token.TunnelID, nil
}

// PlayerOrigin is one address a Player may be given.
type PlayerOrigin struct {
	// Kind is local (direct over the local network) or remote (through
	// the public HTTPS origin).
	Kind string `json:"kind"`
	URL  string `json:"url"`
}

// NetworkView is the network configuration and its health.
type NetworkView struct {
	Revision      uint64 `json:"revision"`
	SchemaVersion int    `json:"schemaVersion"`
	// Legacy is true when the generation predates typed network settings.
	// The settings are derived from its address and bindings; saving a
	// change writes them as a schema 2 generation.
	Legacy        bool                `json:"legacy"`
	Network       deployment.Network  `json:"network"`
	TLSMode       string              `json:"tlsMode"`
	StudioOrigin  string              `json:"studioOrigin"`
	PlayerOrigins []PlayerOrigin      `json:"playerOrigins"`
	RecoveryURL   string              `json:"recoveryUrl"`
	Upstream      string              `json:"upstream,omitempty"`
	Available     ModeAvailability    `json:"available"`
	Discovery     discovery.Health    `json:"discovery"`
	Certificate   *CertificateStatus  `json:"certificate,omitempty"`
	Transaction   *NetworkTransaction `json:"transaction,omitempty"`
	LastResult    *NetworkTransaction `json:"lastResult,omitempty"`
	Cloudflare    *CloudflareStatus   `json:"cloudflare,omitempty"`
}

// ModeAvailability says which optional modes the installed release can
// run.
type ModeAvailability struct {
	ManagedHTTPS     bool `json:"managedHttps"`
	CloudflareTunnel bool `json:"cloudflareTunnel"`
}

// CertificateStatus is the certificate a browser receives at the Studio
// origin, measured by the Supervisor.
type CertificateStatus struct {
	Hostname  string    `json:"hostname"`
	State     string    `json:"state"` // valid, expiring, invalid, unreachable
	NotAfter  time.Time `json:"notAfter,omitzero"`
	Issuer    string    `json:"issuer,omitempty"`
	Detail    string    `json:"detail,omitempty"`
	CheckedAt time.Time `json:"checkedAt"`
}

// Network returns the network configuration and its health.
func (s *Supervisor) Network(ctx context.Context) (NetworkView, error) {
	generation, err := s.store.Desired()
	if errors.Is(err, state.ErrNotFound) {
		return NetworkView{}, ErrNoDeployment
	}
	if err != nil {
		return NetworkView{}, err
	}
	desired := generation.Desired
	network, legacy := desired.EffectiveNetwork()
	view := NetworkView{
		Revision: generation.Number, SchemaVersion: desired.SchemaVersion, Legacy: legacy,
		Network: network, TLSMode: network.TLSMode(), StudioOrigin: desired.PublicURL,
		RecoveryURL: "http://127.0.0.1:" + fmt.Sprint(network.RecoveryPort),
		Available:   ModeAvailability{ManagedHTTPS: desired.Images.Proxy != "", CloudflareTunnel: desired.Images.Tunnel != ""},
		Discovery:   s.advertiser.Health(),
	}
	if legacy {
		// A schema 1 generation publishes exactly its bindings.
		for _, binding := range desired.Bindings {
			if binding.Loopback() {
				view.RecoveryURL = "http://" + netip.AddrPortFrom(netip.MustParseAddr(binding.Address), uint16(binding.Port)).String()
				break
			}
		}
	}
	for _, origin := range network.PlayerOrigins() {
		kind := "remote"
		if origin == network.LocalPlayerOrigin() {
			kind = "local"
		}
		view.PlayerOrigins = append(view.PlayerOrigins, PlayerOrigin{Kind: kind, URL: origin})
	}
	if network.Remote.Mode == deployment.RemoteExternalProxy {
		upstream := network.ExternalUpstream()
		view.Upstream = "http://" + netip.AddrPortFrom(netip.MustParseAddr(upstream.Address), uint16(upstream.Port)).String()
	}
	if network.RemoteEnabled() {
		view.Certificate = s.certificate(ctx, network, generation.Number)
	}
	if record, err := s.readTransaction(); err == nil && record != nil {
		public := record.View
		view.Transaction = &public
	}
	var last NetworkTransaction
	if err := s.store.NetworkResult(&last); err == nil {
		view.LastResult = &last
	}
	view.Cloudflare = s.CloudflareStatus()
	return view, nil
}

// Interfaces reports the host interfaces and the recommended local
// address.
func (s *Supervisor) Interfaces() (netinfo.Report, error) { return s.inspectInterfaces() }

// Check is also the result type of a preflight or route check. Status is
// pass, warn, or fail. Code is stable for Studio; Detail is English text
// for logs and tilecast-admin.
type NetworkCheck struct {
	ID     string `json:"id"`
	Status string `json:"status"`
	Code   string `json:"code"`
	Detail string `json:"detail,omitempty"`
	// Value carries a non-secret detail Studio may show, for example the
	// addresses a host name resolves to.
	Value string `json:"value,omitempty"`
}

// NetworkPlan is a validated proposal.
type NetworkPlan struct {
	Revision             uint64             `json:"revision"`
	Network              deployment.Network `json:"network"`
	StudioOrigin         string             `json:"studioOrigin"`
	PreviousOrigin       string             `json:"previousOrigin"`
	PlayerOrigins        []PlayerOrigin     `json:"playerOrigins"`
	RequiresConfirmation bool               `json:"requiresConfirmation"`
	Checks               []NetworkCheck     `json:"checks"`
	// Ready is false when a check failed.
	Ready bool `json:"ready"`
}

// prepareNetwork turns a change into the next desired state. It does not
// touch the host or the secret store.
func (s *Supervisor) prepareNetwork(current state.Generation, change NetworkChange) (deployment.DesiredState, error) {
	proposed := change.Network
	currentNetwork, _ := current.Desired.EffectiveNetwork()
	switch change.TokenAction {
	case TokenKeep, TokenRemove, "":
		if change.Token != "" {
			return deployment.DesiredState{}, fmt.Errorf("%w: a token is sent only to replace the stored one", deployment.ErrInvalid)
		}
	case TokenReplace:
		if proposed.Remote.Mode != deployment.RemoteCloudflareTunnel {
			return deployment.DesiredState{}, fmt.Errorf("%w: a connector token needs Cloudflare Tunnel", deployment.ErrInvalid)
		}
	default:
		return deployment.DesiredState{}, fmt.Errorf("%w: token action must be keep, replace, or remove", deployment.ErrInvalid)
	}
	// The Supervisor derives the token facts. A caller never asserts them.
	if proposed.Remote.TunnelID != "" || proposed.Remote.TokenSet {
		return deployment.DesiredState{}, fmt.Errorf("%w: tunnelId and tokenSet are derived from the token action", deployment.ErrInvalid)
	}
	if change.provision {
		if proposed.Remote.Mode != deployment.RemoteCloudflareTunnel || (change.TokenAction != "" && change.TokenAction != TokenKeep) || change.Token != "" {
			return deployment.DesiredState{}, fmt.Errorf("%w: automatic setup plans a Cloudflare tunnel without a token", deployment.ErrInvalid)
		}
		proposed.Remote.TunnelID, proposed.Remote.TokenSet = placeholderTunnelID, true
	} else if proposed.Remote.Mode == deployment.RemoteCloudflareTunnel {
		switch change.TokenAction {
		case TokenReplace:
			id, err := ParseTunnelToken(change.Token)
			if err != nil {
				return deployment.DesiredState{}, err
			}
			proposed.Remote.TunnelID, proposed.Remote.TokenSet = id, true
		case TokenKeep, "":
			if currentNetwork.Remote.Mode != deployment.RemoteCloudflareTunnel || !currentNetwork.Remote.TokenSet {
				return deployment.DesiredState{}, fmt.Errorf("%w: paste the connector token of the tunnel", deployment.ErrInvalid)
			}
			proposed.Remote.TunnelID, proposed.Remote.TokenSet = currentNetwork.Remote.TunnelID, true
		case TokenRemove:
			return deployment.DesiredState{}, fmt.Errorf("%w: Cloudflare Tunnel needs a connector token", deployment.ErrInvalid)
		}
	}
	if err := proposed.Validate(); err != nil {
		return deployment.DesiredState{}, err
	}
	next := current.Desired.WithNetwork(proposed)
	switch proposed.Remote.Mode {
	case deployment.RemoteManagedHTTPS:
		if next.Images.Proxy == "" {
			return deployment.DesiredState{}, fmt.Errorf("%w: managed HTTPS", ErrModeUnavailable)
		}
	case deployment.RemoteCloudflareTunnel:
		if next.Images.Tunnel == "" {
			return deployment.DesiredState{}, fmt.Errorf("%w: Cloudflare Tunnel", ErrModeUnavailable)
		}
	}
	if err := next.Validate(); err != nil {
		return deployment.DesiredState{}, err
	}
	return next, nil
}

// requiresConfirmation reports whether the change moves the address staff
// use. Such a change commits only after an Owner confirms it through the
// new address.
func requiresConfirmation(previous, next deployment.DesiredState) bool {
	before, _ := previous.EffectiveNetwork()
	after, _ := next.EffectiveNetwork()
	return previous.PublicURL != next.PublicURL || before.Remote.Mode != after.Remote.Mode
}

// PlanNetwork validates a proposal and runs the host checks without
// changing anything.
func (s *Supervisor) PlanNetwork(ctx context.Context, change NetworkChange) (NetworkPlan, error) {
	current, err := s.store.Desired()
	if errors.Is(err, state.ErrNotFound) {
		return NetworkPlan{}, ErrNoDeployment
	}
	if err != nil {
		return NetworkPlan{}, err
	}
	if current.Number != change.Revision {
		return NetworkPlan{}, fmt.Errorf("%w: the request was based on generation %d, the current one is %d", ErrRevisionConflict, change.Revision, current.Number)
	}
	next, err := s.prepareNetwork(current, change)
	if err != nil {
		return NetworkPlan{}, err
	}
	network := *next.Network
	plan := NetworkPlan{
		Revision: current.Number, Network: network, StudioOrigin: next.PublicURL, PreviousOrigin: current.Desired.PublicURL,
		RequiresConfirmation: requiresConfirmation(current.Desired, next),
	}
	for _, origin := range network.PlayerOrigins() {
		kind := "remote"
		if origin == network.LocalPlayerOrigin() {
			kind = "local"
		}
		plan.PlayerOrigins = append(plan.PlayerOrigins, PlayerOrigin{Kind: kind, URL: origin})
	}
	// A plan for a tunnel that automatic setup creates does not look up
	// the host name: a lookup before the record exists would put a
	// negative answer in the host resolver's cache.
	plan.Checks = s.preflightWith(ctx, current.Desired, next, !change.provision)
	if change.provision {
		plan.Network.Remote.TunnelID, plan.Network.Remote.TokenSet = "", false
	}
	plan.Ready = !slices.ContainsFunc(plan.Checks, func(check NetworkCheck) bool { return check.Status == "fail" })
	return plan, nil
}

// preflight checks the host for a proposal: addresses, interfaces, free
// ports, and DNS. It never sends a request to an address the settings do
// not name.
func (s *Supervisor) preflight(ctx context.Context, current, next deployment.DesiredState) []NetworkCheck {
	return s.preflightWith(ctx, current, next, true)
}

// preflightWith runs the preflight, with the DNS lookup of the public
// host name only when lookupDNS is true.
func (s *Supervisor) preflightWith(ctx context.Context, current, next deployment.DesiredState, lookupDNS bool) []NetworkCheck {
	network := *next.Network
	var checks []NetworkCheck
	add := func(id, status, code, detail, value string) {
		checks = append(checks, NetworkCheck{ID: id, Status: status, Code: code, Detail: detail, Value: value})
	}
	report, err := s.inspectInterfaces()
	if err != nil {
		add("interfaces", "warn", "interfaces_unreadable", "The host interfaces could not be read: "+err.Error(), "")
	}
	hostAddress := func(id, address string) {
		if err != nil {
			return
		}
		iface, entry, ok := report.Lookup(address)
		switch {
		case !ok:
			add(id, "fail", "address_missing", fmt.Sprintf("%s is not an address of this host.", address), address)
		case !iface.Up:
			add(id, "fail", "interface_down", fmt.Sprintf("The interface %s of %s is not connected.", iface.Name, address), iface.Name)
		case iface.Excluded:
			add(id, "fail", "interface_internal", fmt.Sprintf("%s belongs to %s, an internal interface.", address, iface.Name), iface.Name)
		case entry.Dynamic:
			add(id, "warn", "address_dynamic", fmt.Sprintf("%s was assigned by DHCP and can change. Reserve it for this host in your router.", address), iface.Name)
		default:
			add(id, "pass", "address_present", "", iface.Name)
		}
	}
	if network.Local.Enabled {
		hostAddress("local-address", network.Local.Address)
	}
	if network.Remote.Mode == deployment.RemoteManagedHTTPS {
		for _, address := range network.Remote.ProxyAddresses {
			if parsed := netip.MustParseAddr(address); parsed.Unmap().IsLoopback() {
				continue
			}
			hostAddress("proxy-address:"+address, address)
		}
	}
	if network.Remote.Mode == deployment.RemoteExternalProxy && !netip.MustParseAddr(network.Remote.UpstreamAddress).Unmap().IsLoopback() &&
		!(network.Local.Enabled && network.Local.Address == network.Remote.UpstreamAddress) {
		hostAddress("upstream-address", network.Remote.UpstreamAddress)
	}
	if network.Discovery.Enabled && err == nil {
		name := network.Discovery.Interface
		if name == "" {
			if iface, _, ok := report.Lookup(network.Local.Address); ok {
				name = iface.Name
			}
		}
		found := slices.ContainsFunc(report.Interfaces, func(iface netinfo.Interface) bool { return iface.Name == name && !iface.Excluded })
		if found {
			add("discovery-interface", "pass", "discovery_interface", "", name)
		} else {
			add("discovery-interface", "fail", "discovery_interface_missing", fmt.Sprintf("The interface %q does not exist or cannot advertise.", name), name)
		}
	}

	// Ports that the current generation already publishes belong to
	// Tilecast. Any other listener is another program, which Tilecast never
	// stops or replaces.
	owned := map[string]bool{}
	for _, binding := range current.Bindings {
		owned[netip.AddrPortFrom(netip.MustParseAddr(binding.Address), uint16(binding.Port)).String()] = true
	}
	if currentNetwork, _ := current.EffectiveNetwork(); currentNetwork.Remote.Mode == deployment.RemoteManagedHTTPS {
		for _, address := range currentNetwork.Remote.ProxyAddresses {
			httpPort, httpsPort := s.policy.ProxyPorts()
			for _, port := range []int{httpPort, httpsPort} {
				owned[netip.AddrPortFrom(netip.MustParseAddr(address), uint16(port)).String()] = true
			}
		}
	}
	type wanted struct {
		address string
		port    int
	}
	var ports []wanted
	for _, binding := range next.Bindings {
		ports = append(ports, wanted{binding.Address, binding.Port})
	}
	if network.Remote.Mode == deployment.RemoteManagedHTTPS {
		httpPort, httpsPort := s.policy.ProxyPorts()
		for _, address := range network.Remote.ProxyAddresses {
			ports = append(ports, wanted{address, httpPort}, wanted{address, httpsPort})
		}
	}
	published, publishedErr := s.engine.PublishedPorts(ctx, current.ProjectName)
	if publishedErr != nil {
		add("port", "warn", "ports_unknown", "The container runtime did not list published ports.", "")
	}
	for _, port := range ports {
		key := netip.AddrPortFrom(netip.MustParseAddr(port.address), uint16(port.port)).String()
		if owned[key] {
			continue
		}
		if err := s.prober.PortFree(port.address, port.port); err != nil || portTaken(published, netip.MustParseAddr(port.address), port.port) {
			add("port:"+key, "fail", "port_in_use", fmt.Sprintf("Another program uses %s. Tilecast does not stop or replace it. Choose another port or address, or use the existing service as an external proxy.", key), key)
		} else {
			add("port:"+key, "pass", "port_free", "", key)
		}
	}

	if network.RemoteEnabled() && lookupDNS {
		lookupCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		addresses, lookupErr := s.prober.Lookup(lookupCtx, network.Remote.Hostname)
		cancel()
		var listed []string
		for _, address := range addresses {
			listed = append(listed, address.String())
		}
		switch {
		case lookupErr != nil || len(addresses) == 0:
			status := "warn"
			if network.Remote.Mode == deployment.RemoteManagedHTTPS {
				status = "fail"
			}
			add("dns", status, "dns_unresolved", fmt.Sprintf("%s does not resolve yet. Create its DNS record first; a new record can take some minutes to appear.", network.Remote.Hostname), "")
		case network.Remote.Mode == deployment.RemoteManagedHTTPS && slices.ContainsFunc(addresses, func(a netip.Addr) bool { return a.Unmap().IsLoopback() || a.IsLinkLocalUnicast() }):
			add("dns", "fail", "dns_local", fmt.Sprintf("%s resolves to %s, which a certificate authority cannot reach.", network.Remote.Hostname, strings.Join(listed, ", ")), strings.Join(listed, ", "))
		default:
			add("dns", "pass", "dns_resolved", "", strings.Join(listed, ", "))
		}
	}
	return checks
}

// tunnelTokenValue reads the stored connector token.
func (s *Supervisor) tunnelTokenValue(desired deployment.DesiredState) (string, error) {
	if desired.Network == nil || desired.Network.Remote.Mode != deployment.RemoteCloudflareTunnel {
		return "", nil
	}
	token, err := s.secrets.Read(secrets.TunnelToken)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(token)), nil
}
