// Package proxy generates the configuration of the managed HTTPS proxy
// (Caddy) from typed network settings and loads it through the Caddy admin
// API on a Unix socket.
//
// Caddy owns the certificate life cycle (CertMagic): issuance, renewal,
// OCSP, and storage in its data volume. The Supervisor never runs ACME
// itself. The configuration names exactly one host, so Caddy obtains a
// certificate only for that name; on-demand issuance is never enabled.
package proxy

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
)

// Upstream is the Server as the proxy reaches it on the internal proxy
// network.
const Upstream = "server:8080"

// Issuer selects the certificate authority.
type Issuer string

const (
	// IssuerPublic uses Caddy's default public ACME issuers.
	IssuerPublic Issuer = "public"
	// IssuerInternal uses Caddy's local test CA. Only integration tests
	// select it; a deployment cannot.
	IssuerInternal Issuer = "internal"
)

// Config returns the Caddy JSON configuration for managed HTTPS.
func Config(network deployment.Network, issuer Issuer) ([]byte, error) {
	if network.Remote.Mode != deployment.RemoteManagedHTTPS {
		return nil, errors.New("the network settings do not use managed HTTPS")
	}
	if err := network.Validate(); err != nil {
		return nil, err
	}
	host := network.Remote.Hostname
	policy := map[string]any{"subjects": []string{host}}
	switch issuer {
	case IssuerPublic:
		if network.Remote.ACMEEmail != "" {
			policy["issuers"] = []any{
				map[string]any{"module": "acme", "email": network.Remote.ACMEEmail},
			}
		}
	case IssuerInternal:
		policy["issuers"] = []any{map[string]any{"module": "internal"}}
	default:
		return nil, fmt.Errorf("unknown issuer %q", issuer)
	}
	config := map[string]any{
		"admin": map[string]any{
			"listen": "unix/" + deployment.ProxyAdminSocket,
			"config": map[string]any{"persist": true},
		},
		"apps": map[string]any{
			"http": map[string]any{
				"http_port":  deployment.ProxyHTTPPort,
				"https_port": deployment.ProxyHTTPSPort,
				"servers": map[string]any{
					"tilecast": map[string]any{
						"listen": []string{":" + strconv.Itoa(deployment.ProxyHTTPSPort)},
						// The published ports are TCP only.
						"protocols": []string{"h1", "h2"},
						"routes": []any{
							map[string]any{
								"match": []any{map[string]any{"host": []string{host}}},
								"handle": []any{map[string]any{
									"handler":   "reverse_proxy",
									"upstreams": []any{map[string]any{"dial": Upstream}},
									// Stream responses such as logs and
									// downloads without buffering.
									"flush_interval": -1,
								}},
								"terminal": true,
							},
						},
					},
				},
			},
			"tls": map[string]any{
				"automation": map[string]any{
					"policies": []any{policy},
				},
			},
		},
	}
	return json.Marshal(config)
}

// Client talks to the Caddy admin API on its Unix socket.
type Client struct {
	http *http.Client
}

// NewClient returns a client for the admin socket at path.
func NewClient(path string) *Client {
	transport := &http.Transport{
		Proxy: nil,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var dialer net.Dialer
			return dialer.DialContext(ctx, "unix", path)
		},
		DisableKeepAlives: true,
	}
	return &Client{http: &http.Client{Transport: transport, Timeout: 60 * time.Second}}
}

// ErrRejected wraps a configuration that Caddy validated and refused. The
// configuration that was running stays in place.
var ErrRejected = errors.New("the proxy refused the configuration")

// Load validates and applies a configuration atomically. When Caddy
// refuses it, the previous configuration keeps running.
func (c *Client) Load(ctx context.Context, config []byte) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://caddy/load", bytes.NewReader(config))
	if err != nil {
		return err
	}
	request.Header.Set("Content-Type", "application/json")
	response, err := c.http.Do(request)
	if err != nil {
		return fmt.Errorf("reach the proxy admin socket: %w", err)
	}
	defer response.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(response.Body, 16<<10))
	if response.StatusCode == http.StatusOK {
		return nil
	}
	var reply struct {
		Error string `json:"error"`
	}
	_ = json.Unmarshal(body, &reply)
	message := strings.TrimSpace(reply.Error)
	if message == "" {
		message = "HTTP " + strconv.Itoa(response.StatusCode)
	}
	if response.StatusCode == http.StatusBadRequest {
		return fmt.Errorf("%w: %s", ErrRejected, message)
	}
	return fmt.Errorf("the proxy did not load the configuration: %s", message)
}

// Ready reports whether the admin API answers.
func (c *Client) Ready(ctx context.Context) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://caddy/config/admin", nil)
	if err != nil {
		return err
	}
	response, err := c.http.Do(request)
	if err != nil {
		return fmt.Errorf("reach the proxy admin socket: %w", err)
	}
	defer response.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 16<<10))
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("the proxy admin API answered HTTP %d", response.StatusCode)
	}
	return nil
}
