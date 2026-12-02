package supervisor

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os/exec"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/discovery"
)

// IdentityRequest is one check of a route. The URL is always the identity
// path of an origin that the validated network settings produce. Dial,
// when set, is the host address and port to connect to instead of the
// result of DNS, for example a managed proxy address.
type IdentityRequest struct {
	Origin string
	Dial   string
	// AllowLoopback permits a DNS answer on loopback. Only checks of an
	// address on this host set it.
	AllowLoopback bool
}

// IdentityResult is what the route answered. It never contains response
// bodies other than the parsed identity fields.
type IdentityResult struct {
	Status int
	// Product is "tilecast" for a Tilecast Server.
	Product          string
	InstallationID   string
	OrganizationName string
	// Location is the redirect target of a 3xx answer. Redirects are
	// never followed.
	Location string
	// Mitigated is the cf-mitigated header Cloudflare sets on a challenge.
	Mitigated string
	// Server is the Server header, to recognize a Cloudflare answer.
	Server string
	// Certificate is the leaf certificate of an HTTPS route.
	Certificate *x509.Certificate
}

// Prober performs the host and route checks of a network change. Tests
// replace it; the production prober uses the host network.
type Prober interface {
	Identity(ctx context.Context, request IdentityRequest) (IdentityResult, error)
	Lookup(ctx context.Context, host string) ([]netip.Addr, error)
	PortFree(address string, port int) error
}

// SetProber replaces the network prober. Tests use it.
func (s *Supervisor) SetProber(prober Prober) { s.prober = prober }

func (s *Supervisor) proxyHTTPSPort() int {
	_, port := s.policy.ProxyPorts()
	return port
}

// HostProber returns the production prober. roots, when not nil, returns
// the certificate authorities that verify HTTPS routes; integration tests
// use it for a test certificate authority. Without it the system roots
// apply. Certificate verification is never disabled.
func HostProber(roots func() *x509.CertPool) Prober { return &hostProber{roots: roots} }

// hostProber is the production prober.
type hostProber struct {
	roots       func() *x509.CertPool
	lookupLocal func(context.Context, string) ([]netip.Addr, error)
}

const (
	probeTimeout  = 10 * time.Second
	probeMaxBytes = 64 << 10
)

// blockedProbeTarget refuses connections that a route check must never
// make: unspecified, multicast, link-local (including cloud metadata
// services), and loopback unless the check targets this host on purpose.
func blockedProbeTarget(address netip.Addr, allowLoopback bool) bool {
	address = address.Unmap()
	switch {
	case address.IsUnspecified(), address.IsMulticast(), address.IsLinkLocalUnicast(), address.IsLinkLocalMulticast():
		return true
	case address.IsLoopback():
		return !allowLoopback
	}
	return false
}

func (p *hostProber) Identity(ctx context.Context, request IdentityRequest) (IdentityResult, error) {
	origin, err := url.Parse(request.Origin)
	if err != nil || (origin.Scheme != "http" && origin.Scheme != "https") || origin.Host == "" || origin.Path != "" || origin.User != nil || origin.RawQuery != "" {
		return IdentityResult{}, errors.New("the probe origin is not a plain origin")
	}
	dialer := &net.Dialer{
		Timeout: 5 * time.Second,
		Control: func(_, address string, _ syscall.RawConn) error {
			addrPort, err := netip.ParseAddrPort(address)
			if err != nil {
				return err
			}
			if blockedProbeTarget(addrPort.Addr(), request.AllowLoopback || request.Dial != "") {
				return fmt.Errorf("the route check does not connect to %s", addrPort.Addr())
			}
			return nil
		},
	}
	transport := &http.Transport{
		Proxy:               nil,
		DisableKeepAlives:   true,
		TLSHandshakeTimeout: 5 * time.Second,
		TLSClientConfig:     &tls.Config{RootCAs: p.rootPool(), MinVersion: tls.VersionTLS12},
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			if request.Dial != "" {
				return dialer.DialContext(ctx, network, request.Dial)
			}
			host, port, err := net.SplitHostPort(address)
			if err != nil {
				return nil, err
			}
			if isLocalName(host) {
				// The packaged binary has cgo disabled. Resolve through the
				// host name service, then dial only those answers. The
				// original HTTP Host, TLS verification and dialer's address
				// restrictions remain unchanged.
				ctx, cancel := context.WithTimeout(ctx, dialer.Timeout)
				defer cancel()
				addresses, err := p.Lookup(ctx, host)
				if err != nil {
					return nil, err
				}
				var dialErr error
				for _, resolved := range addresses {
					conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(resolved.String(), port))
					if err == nil {
						return conn, nil
					}
					dialErr = err
				}
				if dialErr == nil {
					dialErr = &net.DNSError{Err: "no addresses", Name: host, IsNotFound: true}
				}
				return nil, dialErr
			}
			return dialer.DialContext(ctx, network, address)
		},
		MaxResponseHeaderBytes: 32 << 10,
	}
	client := &http.Client{
		Transport: transport,
		Timeout:   probeTimeout,
		// A route check reports a redirect instead of following it.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	target := strings.TrimRight(request.Origin, "/") + discovery.IdentityPath
	httpRequest, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return IdentityResult{}, err
	}
	httpRequest.Header.Set("Accept", "application/json")
	httpRequest.Header.Set("User-Agent", "tilecast-supervisor/"+Version)
	response, err := client.Do(httpRequest)
	if err != nil {
		return IdentityResult{}, err
	}
	defer response.Body.Close()
	result := IdentityResult{
		Status: response.StatusCode, Location: response.Header.Get("Location"),
		Mitigated: response.Header.Get("cf-mitigated"), Server: response.Header.Get("Server"),
	}
	if response.TLS != nil && len(response.TLS.PeerCertificates) > 0 {
		result.Certificate = response.TLS.PeerCertificates[0]
	}
	if response.StatusCode == http.StatusOK {
		var envelope struct {
			Data struct {
				Product          string `json:"product"`
				InstallationID   string `json:"installationId"`
				OrganizationName string `json:"organizationName"`
			} `json:"data"`
		}
		if json.NewDecoder(io.LimitReader(response.Body, probeMaxBytes)).Decode(&envelope) == nil {
			result.Product = envelope.Data.Product
			result.InstallationID = envelope.Data.InstallationID
			result.OrganizationName = envelope.Data.OrganizationName
		}
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, probeMaxBytes))
	return result, nil
}

func (p *hostProber) rootPool() *x509.CertPool {
	if p.roots == nil {
		return nil
	}
	return p.roots()
}

func (p *hostProber) Lookup(ctx context.Context, host string) ([]netip.Addr, error) {
	if isLocalName(host) {
		if p.lookupLocal != nil {
			return p.lookupLocal(ctx, host)
		}
		if runtime.GOOS == "linux" {
			return lookupNSS(ctx, host)
		}
	}
	return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
}

func isLocalName(host string) bool {
	return strings.HasSuffix(strings.ToLower(strings.TrimSuffix(host, ".")), ".local")
}

// lookupNSS uses the host's libc resolver, including libnss-mdns where
// configured. getent is part of libc-bin on supported Debian/Ubuntu
// systems; no shell, new dependency, or additional privilege is needed.
func lookupNSS(ctx context.Context, host string) ([]netip.Addr, error) {
	output, err := exec.CommandContext(ctx, "/usr/bin/getent", "--", "ahosts", host).Output()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err != nil {
		return nil, &net.DNSError{Err: err.Error(), Name: host}
	}
	addresses := parseNSSAddresses(string(output))
	if len(addresses) == 0 {
		return nil, &net.DNSError{Err: "no addresses", Name: host, IsNotFound: true}
	}
	return addresses, nil
}

func parseNSSAddresses(output string) []netip.Addr {
	var addresses []netip.Addr
	for _, line := range strings.Split(output, "\n") {
		fields := strings.Fields(line)
		if len(fields) == 0 {
			continue
		}
		address, err := netip.ParseAddr(fields[0])
		if err == nil && !slices.Contains(addresses, address.Unmap()) {
			addresses = append(addresses, address.Unmap())
		}
	}
	return addresses
}

// PortFree reports a listener on the address and port, including a
// listener on every address. The Supervisor has no capability to bind
// ports below 1024, so it reads the listening sockets of the host instead
// of trying to bind.
func (p *hostProber) PortFree(address string, port int) error {
	target, err := netip.ParseAddr(address)
	if err != nil {
		return err
	}
	listeners, err := hostListeners()
	if err != nil {
		listener, listenErr := net.Listen("tcp", net.JoinHostPort(address, strconv.Itoa(port)))
		if listenErr != nil {
			return listenErr
		}
		return listener.Close()
	}
	if portTaken(listeners, target, port) {
		return fmt.Errorf("%s is in use", netip.AddrPortFrom(target, uint16(port)))
	}
	return nil
}

// portTaken reports whether a listener covers address and port. A
// wildcard listener of either family covers every address of that family,
// and an IPv6 wildcard also covers IPv4 on dual-stack hosts.
func portTaken(listeners []netip.AddrPort, address netip.Addr, port int) bool {
	address = address.Unmap()
	for _, listener := range listeners {
		if int(listener.Port()) != port {
			continue
		}
		bound := listener.Addr().Unmap()
		if bound == address || bound.IsUnspecified() && (bound.Is4() == address.Is4() || bound.Is6()) {
			return true
		}
	}
	return false
}

// RouteFailure is a classified route check failure.
type RouteFailure struct {
	Code   string
	Detail string
}

func (f *RouteFailure) Error() string { return f.Detail }

// classifyRoute turns a probe result into a failure with a stable code,
// or nil when the route reached this installation. installationID is the
// ID the Server reports through loopback. It is empty until first-run
// setup; a route then must lead to a Tilecast Server without an ID either.
func classifyRoute(name string, result IdentityResult, err error, installationID string) *RouteFailure {
	if err != nil {
		var certErr *tls.CertificateVerificationError
		var unknown x509.UnknownAuthorityError
		var hostname x509.HostnameError
		var invalid x509.CertificateInvalidError
		var dnsErr *net.DNSError
		switch {
		case errors.As(err, &certErr), errors.As(err, &unknown), errors.As(err, &hostname), errors.As(err, &invalid):
			return &RouteFailure{"tls_invalid", fmt.Sprintf("%s did not present a trusted certificate for its name. If the certificate is still being issued, wait a moment.", name)}
		case errors.As(err, &dnsErr):
			return &RouteFailure{"dns_unresolved", fmt.Sprintf("%s does not resolve.", name)}
		case errors.Is(err, context.DeadlineExceeded) || strings.Contains(err.Error(), "timeout"):
			return &RouteFailure{"timeout", fmt.Sprintf("%s did not answer in time.", name)}
		case strings.Contains(err.Error(), "does not connect to"):
			return &RouteFailure{"unsafe_target", fmt.Sprintf("%s resolves to an address a route check does not contact.", name)}
		default:
			return &RouteFailure{"unreachable", fmt.Sprintf("%s could not be reached.", name)}
		}
	}
	cloudflare := strings.EqualFold(result.Server, "cloudflare")
	switch {
	case result.Status >= 300 && result.Status < 400:
		if location, err := url.Parse(result.Location); err == nil && strings.HasSuffix(location.Hostname(), ".cloudflareaccess.com") {
			return &RouteFailure{"cloudflare_access", fmt.Sprintf("Cloudflare Access asks for a sign-in at %s. Players cannot sign in; add a bypass policy for Tilecast or remove the Access application.", name)}
		}
		return &RouteFailure{"redirected", fmt.Sprintf("%s redirects instead of answering. Point it directly at Tilecast.", name)}
	case result.Mitigated != "":
		return &RouteFailure{"cloudflare_challenge", fmt.Sprintf("Cloudflare shows a %s page at %s. Players cannot pass it; turn off the challenge for this hostname.", result.Mitigated, name)}
	case cloudflare && (result.Status == 530 || result.Status == 1033):
		return &RouteFailure{"tunnel_no_route", fmt.Sprintf("Cloudflare has no connected tunnel for %s. Check the token and the published application route.", name)}
	case cloudflare && (result.Status == 502 || result.Status == 503 || result.Status == 504):
		return &RouteFailure{"tunnel_bad_origin", fmt.Sprintf("Cloudflare reached the tunnel, but the route of %s does not lead to Tilecast. Set its service to http://server:8080.", name)}
	case cloudflare && result.Status == http.StatusForbidden:
		return &RouteFailure{"cloudflare_blocked", fmt.Sprintf("Cloudflare blocks requests to %s. Check WAF, bot, and Access rules for Tilecast.", name)}
	case result.Status != http.StatusOK:
		return &RouteFailure{"http_status", fmt.Sprintf("%s answered HTTP %d instead of Tilecast.", name, result.Status)}
	case result.Product != "tilecast":
		return &RouteFailure{"not_tilecast", fmt.Sprintf("%s answered, but not as Tilecast.", name)}
	case result.InstallationID != installationID:
		return &RouteFailure{"identity_mismatch", fmt.Sprintf("%s leads to a different Tilecast installation.", name)}
	}
	return nil
}

// certificateState classifies a leaf certificate.
func certificateState(certificate *x509.Certificate, now time.Time) string {
	switch {
	case certificate == nil:
		return "unreachable"
	case now.After(certificate.NotAfter):
		return "invalid"
	case certificate.NotAfter.Sub(now) < 14*24*time.Hour:
		return "expiring"
	default:
		return "valid"
	}
}
