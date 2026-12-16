package cloudflare

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"time"
)

// TokenStatus is the result of a token verification.
type TokenStatus struct {
	ID        string     `json:"id"`
	Status    string     `json:"status"`
	ExpiresOn *time.Time `json:"expires_on,omitempty"`
	NotBefore *time.Time `json:"not_before,omitempty"`
}

// VerifyUserToken verifies a token that a user owns.
func (c *Client) VerifyUserToken(ctx context.Context) (TokenStatus, error) {
	var status TokenStatus
	_, err := c.do(ctx, http.MethodGet, "/user/tokens/verify", nil, nil, &status)
	return status, err
}

// VerifyAccountToken verifies a token that an account owns.
func (c *Client) VerifyAccountToken(ctx context.Context, accountID string) (TokenStatus, error) {
	if err := checkHex(accountID); err != nil {
		return TokenStatus{}, err
	}
	var status TokenStatus
	_, err := c.do(ctx, http.MethodGet, "/accounts/"+accountID+"/tokens/verify", nil, nil, &status)
	return status, err
}

// Account names the account of a zone.
type Account struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// Zone is a domain in Cloudflare.
type Zone struct {
	ID      string  `json:"id"`
	Name    string  `json:"name"`
	Status  string  `json:"status"`
	Type    string  `json:"type"`
	Paused  bool    `json:"paused"`
	Account Account `json:"account"`
}

// MaxZones bounds the zones that Zones returns.
const MaxZones = 1000

// Zones lists the active zones the credential can read, at most MaxZones.
// The second result is true when more exist.
func (c *Client) Zones(ctx context.Context) ([]Zone, bool, error) {
	const perPage = 50
	var zones []Zone
	for page := 1; ; page++ {
		query := url.Values{"status": {"active"}, "per_page": {strconv.Itoa(perPage)}, "page": {strconv.Itoa(page)}, "order": {"name"}}
		var batch []Zone
		info, err := c.do(ctx, http.MethodGet, "/zones", query, nil, &batch)
		if err != nil {
			return nil, false, err
		}
		for _, zone := range batch {
			if checkHex(zone.ID) == nil && checkHex(zone.Account.ID) == nil {
				zones = append(zones, zone)
			}
		}
		last := len(batch) < perPage || info == nil || info.TotalPages <= page
		if last {
			return zones, false, nil
		}
		if len(zones) >= MaxZones {
			return zones[:MaxZones], true, nil
		}
	}
}

// DNSRecord is one record in a zone. Comment and Tags carry Tilecast's
// ownership marker; they do not affect DNS answers.
type DNSRecord struct {
	ID      string   `json:"id,omitempty"`
	Name    string   `json:"name"`
	Type    string   `json:"type"`
	Content string   `json:"content"`
	Proxied bool     `json:"proxied"`
	TTL     int      `json:"ttl,omitempty"`
	Comment string   `json:"comment,omitempty"`
	Tags    []string `json:"tags,omitempty"`
}

// DNSRecords lists the records of any type with exactly this name.
func (c *Client) DNSRecords(ctx context.Context, zoneID, name string) ([]DNSRecord, error) {
	if err := checkHex(zoneID); err != nil {
		return nil, err
	}
	var records []DNSRecord
	query := url.Values{"name.exact": {name}, "per_page": {"100"}}
	_, err := c.do(ctx, http.MethodGet, "/zones/"+zoneID+"/dns_records", query, nil, &records)
	return records, err
}

// DNSRecord reads one record.
func (c *Client) DNSRecord(ctx context.Context, zoneID, recordID string) (DNSRecord, error) {
	if err := checkHex(zoneID, recordID); err != nil {
		return DNSRecord{}, err
	}
	var record DNSRecord
	_, err := c.do(ctx, http.MethodGet, "/zones/"+zoneID+"/dns_records/"+recordID, nil, nil, &record)
	return record, err
}

// CreateDNSRecord creates a record and returns it with its ID.
func (c *Client) CreateDNSRecord(ctx context.Context, zoneID string, record DNSRecord) (DNSRecord, error) {
	if err := checkHex(zoneID); err != nil {
		return DNSRecord{}, err
	}
	record.ID = ""
	var created DNSRecord
	_, err := c.do(ctx, http.MethodPost, "/zones/"+zoneID+"/dns_records", nil, record, &created)
	if err == nil && checkHex(created.ID) != nil {
		return created, errors.New("cloudflare returned a DNS record without an ID")
	}
	return created, err
}

// DeleteDNSRecord deletes one record. A record that is already gone is
// not an error.
func (c *Client) DeleteDNSRecord(ctx context.Context, zoneID, recordID string) error {
	if err := checkHex(zoneID, recordID); err != nil {
		return err
	}
	_, err := c.do(ctx, http.MethodDelete, "/zones/"+zoneID+"/dns_records/"+recordID, nil, nil, nil)
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	return err
}

// Tunnel is a Cloudflare Tunnel.
type Tunnel struct {
	ID           string             `json:"id"`
	Name         string             `json:"name"`
	Status       string             `json:"status"`
	RemoteConfig bool               `json:"remote_config"`
	Connections  []TunnelConnection `json:"connections"`
	CreatedAt    *time.Time         `json:"created_at,omitempty"`
	DeletedAt    *time.Time         `json:"deleted_at,omitempty"`
}

// TunnelConnection is one connection of a connector to the edge.
type TunnelConnection struct {
	ColoName string `json:"colo_name"`
	OpenedAt string `json:"opened_at"`
}

// Tunnel status values.
const (
	TunnelInactive = "inactive"
	TunnelDegraded = "degraded"
	TunnelHealthy  = "healthy"
	TunnelDown     = "down"
)

// TunnelsNamed lists the tunnels of an account with exactly this name
// that are not deleted.
func (c *Client) TunnelsNamed(ctx context.Context, accountID, name string) ([]Tunnel, error) {
	if err := checkHex(accountID); err != nil {
		return nil, err
	}
	var tunnels []Tunnel
	query := url.Values{"name": {name}, "is_deleted": {"false"}, "per_page": {"50"}}
	_, err := c.do(ctx, http.MethodGet, "/accounts/"+accountID+"/cfd_tunnel", query, nil, &tunnels)
	var matching []Tunnel
	for _, tunnel := range tunnels {
		if tunnel.Name == name && tunnel.DeletedAt == nil && checkUUID(tunnel.ID) == nil {
			matching = append(matching, tunnel)
		}
	}
	return matching, err
}

// CreateTunnel creates a remotely managed tunnel. Cloudflare generates its
// secret; the connector token is read with TunnelToken.
func (c *Client) CreateTunnel(ctx context.Context, accountID, name string) (Tunnel, error) {
	if err := checkHex(accountID); err != nil {
		return Tunnel{}, err
	}
	var tunnel Tunnel
	body := map[string]string{"name": name, "config_src": "cloudflare"}
	_, err := c.do(ctx, http.MethodPost, "/accounts/"+accountID+"/cfd_tunnel", nil, body, &tunnel)
	if err == nil && checkUUID(tunnel.ID) != nil {
		return tunnel, errors.New("cloudflare returned a tunnel without an ID")
	}
	return tunnel, err
}

// Tunnel reads one tunnel.
func (c *Client) Tunnel(ctx context.Context, accountID, tunnelID string) (Tunnel, error) {
	if err := checkHex(accountID); err != nil {
		return Tunnel{}, err
	}
	if err := checkUUID(tunnelID); err != nil {
		return Tunnel{}, err
	}
	var tunnel Tunnel
	_, err := c.do(ctx, http.MethodGet, "/accounts/"+accountID+"/cfd_tunnel/"+tunnelID, nil, nil, &tunnel)
	return tunnel, err
}

// IngressRule is one rule of a remotely managed tunnel configuration.
type IngressRule struct {
	Hostname      string         `json:"hostname,omitempty"`
	Service       string         `json:"service"`
	OriginRequest map[string]any `json:"originRequest,omitempty"`
}

// PutTunnelConfiguration replaces the configuration of a tunnel that
// Tilecast created.
func (c *Client) PutTunnelConfiguration(ctx context.Context, accountID, tunnelID string, ingress []IngressRule) error {
	if err := checkHex(accountID); err != nil {
		return err
	}
	if err := checkUUID(tunnelID); err != nil {
		return err
	}
	body := map[string]any{"config": map[string]any{"ingress": ingress}}
	_, err := c.do(ctx, http.MethodPut, "/accounts/"+accountID+"/cfd_tunnel/"+tunnelID+"/configurations", nil, body, nil)
	return err
}

// TunnelToken reads the connector token of a tunnel.
func (c *Client) TunnelToken(ctx context.Context, accountID, tunnelID string) (string, error) {
	if err := checkHex(accountID); err != nil {
		return "", err
	}
	if err := checkUUID(tunnelID); err != nil {
		return "", err
	}
	var token string
	_, err := c.do(ctx, http.MethodGet, "/accounts/"+accountID+"/cfd_tunnel/"+tunnelID+"/token", nil, nil, &token)
	if err == nil && token == "" {
		return "", errors.New("cloudflare returned an empty connector token")
	}
	return token, err
}

// DeleteTunnel removes the connections of a tunnel, then the tunnel. A
// tunnel that is already gone is not an error.
func (c *Client) DeleteTunnel(ctx context.Context, accountID, tunnelID string) error {
	if err := checkHex(accountID); err != nil {
		return err
	}
	if err := checkUUID(tunnelID); err != nil {
		return err
	}
	path := "/accounts/" + accountID + "/cfd_tunnel/" + tunnelID
	if _, err := c.do(ctx, http.MethodDelete, path+"/connections", nil, nil, nil); err != nil && !errors.Is(err, ErrNotFound) {
		return err
	}
	_, err := c.do(ctx, http.MethodDelete, path, nil, nil, nil)
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	return err
}

// PhaseConfigSettings is the ruleset phase of Configuration Rules.
const PhaseConfigSettings = "http_config_settings"

// Ruleset is a zone entry point ruleset.
type Ruleset struct {
	ID      string `json:"id"`
	Name    string `json:"name,omitempty"`
	Kind    string `json:"kind,omitempty"`
	Phase   string `json:"phase,omitempty"`
	Version string `json:"version,omitempty"`
	Rules   []Rule `json:"rules"`
}

// Rule is one rule of a ruleset.
type Rule struct {
	ID               string         `json:"id,omitempty"`
	Ref              string         `json:"ref,omitempty"`
	Action           string         `json:"action"`
	Expression       string         `json:"expression"`
	Description      string         `json:"description,omitempty"`
	Enabled          *bool          `json:"enabled,omitempty"`
	ActionParameters map[string]any `json:"action_parameters,omitempty"`
}

// EntrypointRuleset reads the zone entry point ruleset of a phase. It
// returns nil when the zone has none.
func (c *Client) EntrypointRuleset(ctx context.Context, zoneID, phase string) (*Ruleset, error) {
	if err := checkHex(zoneID); err != nil {
		return nil, err
	}
	var ruleset Ruleset
	_, err := c.do(ctx, http.MethodGet, "/zones/"+zoneID+"/rulesets/phases/"+url.PathEscape(phase)+"/entrypoint", nil, nil, &ruleset)
	if errors.Is(err, ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &ruleset, nil
}

// CreateEntrypointRuleset creates the entry point ruleset of a phase with
// its first rule. It is used only when the zone has none.
func (c *Client) CreateEntrypointRuleset(ctx context.Context, zoneID, phase, name string, rule Rule) (Ruleset, error) {
	if err := checkHex(zoneID); err != nil {
		return Ruleset{}, err
	}
	var ruleset Ruleset
	body := map[string]any{"name": name, "kind": "zone", "phase": phase, "rules": []Rule{rule}}
	_, err := c.do(ctx, http.MethodPost, "/zones/"+zoneID+"/rulesets", nil, body, &ruleset)
	return ruleset, err
}

// AddRule appends one rule to a ruleset. Every other rule stays as it
// is. With dryRun, Cloudflare validates the rule, the permission, and the
// quota without saving.
func (c *Client) AddRule(ctx context.Context, zoneID, rulesetID string, rule Rule, dryRun bool) (Ruleset, error) {
	if err := checkHex(zoneID, rulesetID); err != nil {
		return Ruleset{}, err
	}
	var query url.Values
	if dryRun {
		query = url.Values{"dry_run": {"true"}}
	}
	var ruleset Ruleset
	_, err := c.do(ctx, http.MethodPost, "/zones/"+zoneID+"/rulesets/"+rulesetID+"/rules", query, rule, &ruleset)
	return ruleset, err
}

// DeleteRule deletes one rule. A rule that is already gone is not an
// error.
func (c *Client) DeleteRule(ctx context.Context, zoneID, rulesetID, ruleID string) error {
	if err := checkHex(zoneID, rulesetID, ruleID); err != nil {
		return err
	}
	_, err := c.do(ctx, http.MethodDelete, "/zones/"+zoneID+"/rulesets/"+rulesetID+"/rules/"+ruleID, nil, nil, nil)
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	return err
}
