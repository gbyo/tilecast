package managed

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Network is the typed network configuration of a Managed installation.
// The Supervisor is the authority for it; these types mirror protocol 1.
type Network struct {
	RecoveryPort int          `json:"recoveryPort"`
	Local        LocalAccess  `json:"local"`
	Remote       RemoteAccess `json:"remote"`
	Discovery    Discovery    `json:"discovery"`
}

// LocalAccess is the direct local address of the Server.
type LocalAccess struct {
	Enabled  bool   `json:"enabled"`
	Address  string `json:"address,omitempty"`
	Port     int    `json:"port,omitempty"`
	Hostname string `json:"hostname,omitempty"`
}

// RemoteAccess is the public HTTPS origin.
type RemoteAccess struct {
	Mode            string   `json:"mode"`
	Hostname        string   `json:"hostname,omitempty"`
	Port            int      `json:"port,omitempty"`
	ProxyAddresses  []string `json:"proxyAddresses,omitempty"`
	ACMEEmail       string   `json:"acmeEmail,omitempty"`
	UpstreamAddress string   `json:"upstreamAddress,omitempty"`
	TunnelID        string   `json:"tunnelId,omitempty"`
	TokenSet        bool     `json:"tokenSet,omitempty"`
}

// Discovery is the local network advertisement.
type Discovery struct {
	Enabled   bool   `json:"enabled"`
	Interface string `json:"interface,omitempty"`
}

// PlayerOrigin is one address Players may use.
type PlayerOrigin struct {
	Kind string `json:"kind"`
	URL  string `json:"url"`
}

// DiscoveryHealth is the advertisement status.
type DiscoveryHealth struct {
	State     string    `json:"state"`
	Name      string    `json:"name,omitempty"`
	Interface string    `json:"interface,omitempty"`
	BaseURL   string    `json:"baseUrl,omitempty"`
	Detail    string    `json:"detail,omitempty"`
	Renamed   bool      `json:"renamed,omitempty"`
	Since     time.Time `json:"since"`
}

// Certificate is the certificate measured at the Studio origin.
type Certificate struct {
	Hostname  string     `json:"hostname"`
	State     string     `json:"state"`
	NotAfter  *time.Time `json:"notAfter,omitempty"`
	Issuer    string     `json:"issuer,omitempty"`
	Detail    string     `json:"detail,omitempty"`
	CheckedAt time.Time  `json:"checkedAt"`
}

// NetworkCheck is one preflight or route check.
type NetworkCheck struct {
	ID     string `json:"id"`
	Status string `json:"status"`
	Code   string `json:"code"`
	Detail string `json:"detail,omitempty"`
	Value  string `json:"value,omitempty"`
}

// NetworkTransaction is a pending or finished network change.
type NetworkTransaction struct {
	ID                   string         `json:"id"`
	JobID                string         `json:"jobId"`
	Phase                string         `json:"phase"`
	PreviousGeneration   uint64         `json:"previousGeneration"`
	CandidateGeneration  uint64         `json:"candidateGeneration,omitempty"`
	PreviousOrigin       string         `json:"previousOrigin"`
	CandidateOrigin      string         `json:"candidateOrigin"`
	RequiresConfirmation bool           `json:"requiresConfirmation"`
	Deadline             *time.Time     `json:"deadline,omitempty"`
	Checks               []NetworkCheck `json:"checks"`
	Code                 string         `json:"code,omitempty"`
	Message              string         `json:"message,omitempty"`
	Actor                *Actor         `json:"actor,omitempty"`
	CreatedAt            time.Time      `json:"createdAt"`
	UpdatedAt            time.Time      `json:"updatedAt"`
}

// ModeAvailability says which optional modes the release can run.
type ModeAvailability struct {
	ManagedHTTPS     bool `json:"managedHttps"`
	CloudflareTunnel bool `json:"cloudflareTunnel"`
}

// NetworkView is the network configuration and its health.
type NetworkView struct {
	Revision      uint64              `json:"revision"`
	SchemaVersion int                 `json:"schemaVersion"`
	Legacy        bool                `json:"legacy"`
	Network       Network             `json:"network"`
	TLSMode       string              `json:"tlsMode"`
	StudioOrigin  string              `json:"studioOrigin"`
	PlayerOrigins []PlayerOrigin      `json:"playerOrigins"`
	RecoveryURL   string              `json:"recoveryUrl"`
	Upstream      string              `json:"upstream,omitempty"`
	Available     ModeAvailability    `json:"available"`
	Discovery     DiscoveryHealth     `json:"discovery"`
	Certificate   *Certificate        `json:"certificate,omitempty"`
	Transaction   *NetworkTransaction `json:"transaction,omitempty"`
	LastResult    *NetworkTransaction `json:"lastResult,omitempty"`
	Cloudflare    *CloudflareStatus   `json:"cloudflare,omitempty"`
}

// NetworkPlan is a validated proposal with host checks.
type NetworkPlan struct {
	Revision             uint64         `json:"revision"`
	Network              Network        `json:"network"`
	StudioOrigin         string         `json:"studioOrigin"`
	PreviousOrigin       string         `json:"previousOrigin"`
	PlayerOrigins        []PlayerOrigin `json:"playerOrigins"`
	RequiresConfirmation bool           `json:"requiresConfirmation"`
	Checks               []NetworkCheck `json:"checks"`
	Ready                bool           `json:"ready"`
}

// InterfaceAddress is one host address.
type InterfaceAddress struct {
	Address      string `json:"address"`
	Prefix       int    `json:"prefix"`
	Family       string `json:"family"`
	Scope        string `json:"scope"`
	Dynamic      bool   `json:"dynamic"`
	DynamicKnown bool   `json:"dynamicKnown"`
	Usable       bool   `json:"usable"`
	Reason       string `json:"reason,omitempty"`
}

// HostInterface is one host interface.
type HostInterface struct {
	Name             string             `json:"name"`
	Kind             string             `json:"kind"`
	Up               bool               `json:"up"`
	DefaultRoute     bool               `json:"defaultRoute"`
	Addresses        []InterfaceAddress `json:"addresses"`
	Excluded         bool               `json:"excluded"`
	RequiresExplicit bool               `json:"requiresExplicit"`
}

// InterfaceReport lists host interfaces and the recommended address.
type InterfaceReport struct {
	Interfaces     []HostInterface `json:"interfaces"`
	Recommendation *struct {
		Interface string `json:"interface"`
		Address   string `json:"address"`
		Dynamic   bool   `json:"dynamic"`
	} `json:"recommendation,omitempty"`
}

// NetworkChange is a proposal sent to the Supervisor.
type NetworkChange struct {
	Revision uint64        `json:"revision"`
	Network  Network       `json:"network"`
	Token    TokenChange   `json:"token"`
	Actor    *ActorRequest `json:"actor,omitempty"`
}

// TokenChange says what happens to the tunnel connector token. The value
// is sent only to replace the token and is never returned.
type TokenChange struct {
	Action string `json:"action"`
	Value  string `json:"value,omitempty"`
}

// Remote access modes.
const (
	RemoteNone             = "none"
	RemoteManagedHTTPS     = "managed-https"
	RemoteCloudflareTunnel = "cloudflare-tunnel"
	RemoteExternalProxy    = "external-proxy"
)

var (
	networkHostLabel = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)
	networkInterface = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.@-]{0,14}$`)
)

// ValidateNetworkChange is the Server check of a proposal. It refuses what
// is malformed before the request reaches the host; the Supervisor
// validates the complete settings again and is the authority.
func ValidateNetworkChange(change NetworkChange) error {
	network := change.Network
	switch network.Remote.Mode {
	case RemoteNone, RemoteManagedHTTPS, RemoteCloudflareTunnel, RemoteExternalProxy:
	default:
		return errors.New("choose local only, managed HTTPS, Cloudflare Tunnel, or an external proxy")
	}
	if network.RecoveryPort < 1 || network.RecoveryPort > 65535 {
		return errors.New("the recovery port must be between 1 and 65535")
	}
	addresses := []string{}
	if network.Local.Enabled {
		addresses = append(addresses, network.Local.Address)
		if network.Local.Port < 1 || network.Local.Port > 65535 {
			return errors.New("the local port must be between 1 and 65535")
		}
	}
	addresses = append(addresses, network.Remote.ProxyAddresses...)
	if network.Remote.UpstreamAddress != "" {
		addresses = append(addresses, network.Remote.UpstreamAddress)
	}
	if len(network.Remote.ProxyAddresses) > 4 {
		return errors.New("choose at most four proxy addresses")
	}
	for _, address := range addresses {
		parsed, err := netip.ParseAddr(address)
		if err != nil || parsed.Zone() != "" {
			return fmt.Errorf("%q is not an IP address", address)
		}
		if parsed.Unmap().IsUnspecified() {
			return errors.New("choose one host address; Tilecast never listens on every interface")
		}
	}
	for _, name := range []string{network.Remote.Hostname, network.Local.Hostname} {
		if name == "" {
			continue
		}
		if len(name) > 253 {
			return errors.New("the host name is too long")
		}
		for _, label := range strings.Split(name, ".") {
			if !networkHostLabel.MatchString(label) {
				return errors.New("a host name has lowercase letters, digits, and hyphens separated by dots")
			}
		}
	}
	if network.Remote.Mode != RemoteNone && network.Remote.Hostname == "" {
		return errors.New("enter the public host name")
	}
	if network.Discovery.Interface != "" && !networkInterface.MatchString(network.Discovery.Interface) {
		return errors.New("the discovery interface is not an interface name")
	}
	if len(network.Remote.ACMEEmail) > 254 || strings.ContainsAny(network.Remote.ACMEEmail, " \r\n\t") {
		return errors.New("the certificate contact must be one email address")
	}
	if network.Remote.TunnelID != "" || network.Remote.TokenSet {
		return errors.New("the tunnel ID and token state are derived from the token")
	}
	switch change.Token.Action {
	case "keep", "remove":
		if change.Token.Value != "" {
			return errors.New("send a connector token only to replace the stored one")
		}
	case "replace":
		value := change.Token.Value
		if value == "" || len(value) > 4096 || strings.ContainsAny(value, " \r\n\t\x00") {
			return errors.New("paste the connector token as one line")
		}
	default:
		return errors.New("token action must be keep, replace, or remove")
	}
	return nil
}

// StudioOrigin is the Studio origin that network settings produce. The
// Supervisor derives the same value and is the authority; the Server uses
// it to explain passkey consequences before it sends a change.
func StudioOrigin(network Network) string {
	if network.Remote.Mode != RemoteNone && network.Remote.Mode != "" {
		host := network.Remote.Hostname
		if network.Remote.Mode == RemoteExternalProxy && network.Remote.Port != 0 && network.Remote.Port != 443 {
			host += ":" + strconv.Itoa(network.Remote.Port)
		}
		return "https://" + host
	}
	if network.Local.Enabled {
		host := network.Local.Hostname
		if host == "" {
			host = network.Local.Address
		}
		if address, err := netip.ParseAddr(host); err == nil && address.Is6() && !address.Is4In6() {
			host = "[" + address.String() + "]"
		}
		if network.Local.Port == 80 {
			return "http://" + host
		}
		return "http://" + host + ":" + strconv.Itoa(network.Local.Port)
	}
	return "http://127.0.0.1:" + strconv.Itoa(network.RecoveryPort)
}

// Network returns the network configuration and its health.
func (c *Client) Network(ctx context.Context) (NetworkView, error) {
	var view NetworkView
	err := c.do(ctx, http.MethodGet, "/v1/network", nil, &view, true)
	return view, err
}

// Interfaces returns the host interfaces.
func (c *Client) Interfaces(ctx context.Context) (InterfaceReport, error) {
	var report InterfaceReport
	err := c.do(ctx, http.MethodGet, "/v1/network/interfaces", nil, &report, true)
	return report, err
}

// PlanNetwork validates a proposal and runs the host checks.
func (c *Client) PlanNetwork(ctx context.Context, change NetworkChange) (NetworkPlan, error) {
	var plan NetworkPlan
	err := c.do(ctx, http.MethodPost, "/v1/network/plan", change, &plan, true)
	return plan, err
}

// ChangeNetwork starts a network change.
func (c *Client) ChangeNetwork(ctx context.Context, change NetworkChange) (Job, error) {
	var job Job
	err := c.do(ctx, http.MethodPost, "/v1/network/changes", change, &job, true)
	return job, err
}

// ConfirmNetwork confirms a change from the origin of the browser request.
func (c *Client) ConfirmNetwork(ctx context.Context, id, origin string, actor *ActorRequest) error {
	return c.do(ctx, http.MethodPost, "/v1/network/transaction/confirm", map[string]any{"id": id, "origin": origin, "actor": actor}, nil, true)
}

// CancelNetwork restores the previous settings of a pending change.
func (c *Client) CancelNetwork(ctx context.Context, id string, actor *ActorRequest) error {
	return c.do(ctx, http.MethodPost, "/v1/network/transaction/cancel", map[string]any{"id": id, "actor": actor}, nil, true)
}

// Network returns the network configuration and its health.
func (l *Link) Network(ctx context.Context) (NetworkView, error) {
	return call(ctx, l, func(c *Client) (NetworkView, error) { return c.Network(ctx) })
}

// Interfaces returns the host interfaces.
func (l *Link) Interfaces(ctx context.Context) (InterfaceReport, error) {
	return call(ctx, l, func(c *Client) (InterfaceReport, error) { return c.Interfaces(ctx) })
}

// PlanNetwork validates a proposal on the host.
func (l *Link) PlanNetwork(ctx context.Context, change NetworkChange) (NetworkPlan, error) {
	return call(ctx, l, func(c *Client) (NetworkPlan, error) { return c.PlanNetwork(ctx, change) })
}

// ChangeNetwork starts a network change.
func (l *Link) ChangeNetwork(ctx context.Context, change NetworkChange) (Job, error) {
	defer l.ForgetStatus()
	return call(ctx, l, func(c *Client) (Job, error) { return c.ChangeNetwork(ctx, change) })
}

// ConfirmNetwork confirms a pending change.
func (l *Link) ConfirmNetwork(ctx context.Context, id, origin string, actor *ActorRequest) error {
	defer l.ForgetStatus()
	_, err := call(ctx, l, func(c *Client) (struct{}, error) { return struct{}{}, c.ConfirmNetwork(ctx, id, origin, actor) })
	return err
}

// CancelNetwork cancels a pending change.
func (l *Link) CancelNetwork(ctx context.Context, id string, actor *ActorRequest) error {
	defer l.ForgetStatus()
	_, err := call(ctx, l, func(c *Client) (struct{}, error) { return struct{}{}, c.CancelNetwork(ctx, id, actor) })
	return err
}
