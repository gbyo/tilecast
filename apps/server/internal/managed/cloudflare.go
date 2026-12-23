package managed

import (
	"context"
	"errors"
	"net/http"
	"net/netip"
	"regexp"
	"strings"
	"time"
)

// Automatic Cloudflare setup. The Supervisor talks to Cloudflare, records
// what it creates, and installs the connector through a network change.
// The Server accepts an API token once, forwards it, and then names the
// authorization only by its ID. These types mirror protocol 1.

// CloudflareZone is one active domain the authorization can read.
type CloudflareZone struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	AccountID   string `json:"accountId"`
	AccountName string `json:"accountName"`
	Usable      bool   `json:"usable"`
	Reason      string `json:"reason,omitempty"`
}

// CloudflareAuthorization is a verified API token held in Supervisor
// memory. It never includes the token.
type CloudflareAuthorization struct {
	ID             string           `json:"id"`
	Kind           string           `json:"kind"`
	Source         string           `json:"source"`
	CreatedAt      time.Time        `json:"createdAt"`
	ExpiresAt      time.Time        `json:"expiresAt"`
	TokenExpiresAt *time.Time       `json:"tokenExpiresAt,omitempty"`
	Zones          []CloudflareZone `json:"zones"`
	Truncated      bool             `json:"truncated"`
}

// CloudflareAuthorizationSummary is the authorization in the network view.
type CloudflareAuthorizationSummary struct {
	ID        string    `json:"id"`
	Kind      string    `json:"kind"`
	Source    string    `json:"source"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// CloudflareHostname is the result of a name check.
type CloudflareHostname struct {
	Hostname    string   `json:"hostname"`
	Available   bool     `json:"available"`
	Code        string   `json:"code,omitempty"`
	RecordTypes []string `json:"recordTypes,omitempty"`
}

// CloudflareRequest plans or starts automatic setup.
type CloudflareRequest struct {
	AuthorizationID string        `json:"authorizationId"`
	ZoneID          string        `json:"zoneId"`
	Label           string        `json:"label"`
	Revision        uint64        `json:"revision"`
	Displays        string        `json:"displays"`
	Local           LocalAccess   `json:"local"`
	Discovery       Discovery     `json:"discovery"`
	Compatibility   bool          `json:"compatibility"`
	Actor           *ActorRequest `json:"actor,omitempty"`
}

// CloudflareResource is one Cloudflare object of an operation.
type CloudflareResource struct {
	Kind   string `json:"kind"`
	Name   string `json:"name"`
	ID     string `json:"id,omitempty"`
	Target string `json:"target,omitempty"`
	State  string `json:"state"`
}

// CloudflarePlan is the exact set of resources setup creates, with the
// network plan that installs the connector.
type CloudflarePlan struct {
	Hostname  string               `json:"hostname"`
	Zone      CloudflareZone       `json:"zone"`
	Network   NetworkPlan          `json:"network"`
	Resources []CloudflareResource `json:"resources"`
	Checks    []NetworkCheck       `json:"checks"`
	Ready     bool                 `json:"ready"`
}

// CloudflareOperation is an automatic setup in progress or finished.
type CloudflareOperation struct {
	ID            string              `json:"id"`
	JobID         string              `json:"jobId"`
	Phase         string              `json:"phase"`
	AccountID     string              `json:"accountId"`
	ZoneID        string              `json:"zoneId"`
	ZoneName      string              `json:"zoneName"`
	Hostname      string              `json:"hostname"`
	Displays      string              `json:"displays"`
	Compatibility bool                `json:"compatibility"`
	TransactionID string              `json:"transactionId,omitempty"`
	Tunnel        CloudflareResource  `json:"tunnel"`
	Route         CloudflareResource  `json:"route"`
	DNS           CloudflareResource  `json:"dns"`
	Rule          *CloudflareResource `json:"rule,omitempty"`
	Code          string              `json:"code,omitempty"`
	Message       string              `json:"message,omitempty"`
	CleanupCode   string              `json:"cleanupCode,omitempty"`
	Warnings      []NetworkCheck      `json:"warnings,omitempty"`
	Actor         *Actor              `json:"actor,omitempty"`
	CreatedAt     time.Time           `json:"createdAt"`
	UpdatedAt     time.Time           `json:"updatedAt"`
}

// CloudflareStatus is automatic setup in the network view.
type CloudflareStatus struct {
	Authorization *CloudflareAuthorizationSummary `json:"authorization,omitempty"`
	Operation     *CloudflareOperation            `json:"operation,omitempty"`
	Result        *CloudflareOperation            `json:"result,omitempty"`
}

var (
	cloudflareZoneID       = regexp.MustCompile(`^[0-9a-f]{32}$`)
	cloudflareOperationID  = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)
	cloudflareTokenPattern = regexp.MustCompile(`^[A-Za-z0-9_.~+/=-]{20,512}$`)
)

// ValidCloudflareToken reports whether a value has the shape of an API
// token. Cloudflare decides whether it is one.
func ValidCloudflareToken(token string) bool {
	return cloudflareTokenPattern.MatchString(token)
}

// ValidCloudflareID reports whether a value can name an authorization or
// an operation.
func ValidCloudflareID(id string) bool {
	return cloudflareOperationID.MatchString(id)
}

// ValidateCloudflareRequest is the Server check of a setup request. The
// Supervisor validates it again and is the authority.
func ValidateCloudflareRequest(request CloudflareRequest) error {
	if !ValidCloudflareID(request.AuthorizationID) {
		return errors.New("authorize Cloudflare first")
	}
	if !cloudflareZoneID.MatchString(request.ZoneID) {
		return errors.New("choose a domain")
	}
	label := strings.ToLower(request.Label)
	if !networkHostLabel.MatchString(label) {
		return errors.New("the name has lowercase letters, digits, and hyphens")
	}
	switch request.Displays {
	case "local":
		if !request.Local.Enabled {
			return errors.New("screens on this network need the local address")
		}
	case "remote":
	default:
		return errors.New("choose how screens connect")
	}
	if request.Local.Enabled {
		address, err := netip.ParseAddr(request.Local.Address)
		if err != nil || address.Zone() != "" || address.Unmap().IsUnspecified() {
			return errors.New("choose one host address for the local address")
		}
		if request.Local.Port < 1 || request.Local.Port > 65535 {
			return errors.New("the local port must be between 1 and 65535")
		}
	}
	if request.Discovery.Interface != "" && !networkInterface.MatchString(request.Discovery.Interface) {
		return errors.New("the discovery interface is not an interface name")
	}
	return nil
}

// AuthorizeCloudflare verifies an API token on the host.
func (c *Client) AuthorizeCloudflare(ctx context.Context, token string, actor *ActorRequest) (CloudflareAuthorization, error) {
	var authorization CloudflareAuthorization
	err := c.do(ctx, http.MethodPost, "/v1/network/cloudflare/authorization", map[string]any{"token": token, "actor": actor}, &authorization, true)
	return authorization, err
}

// CloudflareAuthorization returns the current authorization.
func (c *Client) CloudflareAuthorization(ctx context.Context) (CloudflareAuthorization, error) {
	var authorization CloudflareAuthorization
	err := c.do(ctx, http.MethodGet, "/v1/network/cloudflare/authorization", nil, &authorization, true)
	return authorization, err
}

// ForgetCloudflare discards the current authorization.
func (c *Client) ForgetCloudflare(ctx context.Context) error {
	return c.do(ctx, http.MethodDelete, "/v1/network/cloudflare/authorization", nil, nil, true)
}

// CheckCloudflareHostname checks that a name under a domain is free.
func (c *Client) CheckCloudflareHostname(ctx context.Context, authorizationID, zoneID, label string, actor *ActorRequest) (CloudflareHostname, error) {
	var result CloudflareHostname
	err := c.do(ctx, http.MethodPost, "/v1/network/cloudflare/hostname", map[string]any{
		"authorizationId": authorizationID, "zoneId": zoneID, "label": label, "actor": actor,
	}, &result, true)
	return result, err
}

// PlanCloudflare lists what setup creates and runs the network checks.
func (c *Client) PlanCloudflare(ctx context.Context, request CloudflareRequest) (CloudflarePlan, error) {
	var plan CloudflarePlan
	err := c.do(ctx, http.MethodPost, "/v1/network/cloudflare/plan", request, &plan, true)
	return plan, err
}

// ProvisionCloudflare starts automatic setup.
func (c *Client) ProvisionCloudflare(ctx context.Context, request CloudflareRequest) (Job, error) {
	var job Job
	err := c.do(ctx, http.MethodPost, "/v1/network/cloudflare/provision", request, &job, true)
	return job, err
}

func (c *Client) cloudflareOperation(ctx context.Context, path, id, authorizationID string, actor *ActorRequest, target any) error {
	body := map[string]any{"id": id, "actor": actor}
	if authorizationID != "" {
		body["authorizationId"] = authorizationID
	}
	return c.do(ctx, http.MethodPost, path, body, target, true)
}

// AuthorizeCloudflare verifies an API token on the host.
func (l *Link) AuthorizeCloudflare(ctx context.Context, token string, actor *ActorRequest) (CloudflareAuthorization, error) {
	return call(ctx, l, func(c *Client) (CloudflareAuthorization, error) { return c.AuthorizeCloudflare(ctx, token, actor) })
}

// CloudflareAuthorization returns the current authorization.
func (l *Link) CloudflareAuthorization(ctx context.Context) (CloudflareAuthorization, error) {
	return call(ctx, l, func(c *Client) (CloudflareAuthorization, error) { return c.CloudflareAuthorization(ctx) })
}

// ForgetCloudflare discards the current authorization.
func (l *Link) ForgetCloudflare(ctx context.Context) error {
	_, err := call(ctx, l, func(c *Client) (struct{}, error) { return struct{}{}, c.ForgetCloudflare(ctx) })
	return err
}

// CheckCloudflareHostname checks that a name is free.
func (l *Link) CheckCloudflareHostname(ctx context.Context, authorizationID, zoneID, label string, actor *ActorRequest) (CloudflareHostname, error) {
	return call(ctx, l, func(c *Client) (CloudflareHostname, error) {
		return c.CheckCloudflareHostname(ctx, authorizationID, zoneID, label, actor)
	})
}

// PlanCloudflare plans automatic setup.
func (l *Link) PlanCloudflare(ctx context.Context, request CloudflareRequest) (CloudflarePlan, error) {
	return call(ctx, l, func(c *Client) (CloudflarePlan, error) { return c.PlanCloudflare(ctx, request) })
}

// ProvisionCloudflare starts automatic setup.
func (l *Link) ProvisionCloudflare(ctx context.Context, request CloudflareRequest) (Job, error) {
	defer l.ForgetStatus()
	return call(ctx, l, func(c *Client) (Job, error) { return c.ProvisionCloudflare(ctx, request) })
}

// CancelCloudflare stops automatic setup and removes what it created.
func (l *Link) CancelCloudflare(ctx context.Context, id string, actor *ActorRequest) error {
	defer l.ForgetStatus()
	_, err := call(ctx, l, func(c *Client) (struct{}, error) {
		return struct{}{}, c.cloudflareOperation(ctx, "/v1/network/cloudflare/cancel", id, "", actor, nil)
	})
	return err
}

// CleanupCloudflare removes what an interrupted setup left, with a new
// authorization.
func (l *Link) CleanupCloudflare(ctx context.Context, id, authorizationID string, actor *ActorRequest) (Job, error) {
	defer l.ForgetStatus()
	return call(ctx, l, func(c *Client) (Job, error) {
		var job Job
		err := c.cloudflareOperation(ctx, "/v1/network/cloudflare/cleanup", id, authorizationID, actor, &job)
		return job, err
	})
}

// DismissCloudflare ends an operation whose resources the Owner removes
// in Cloudflare.
func (l *Link) DismissCloudflare(ctx context.Context, id string, actor *ActorRequest) error {
	defer l.ForgetStatus()
	_, err := call(ctx, l, func(c *Client) (struct{}, error) {
		return struct{}{}, c.cloudflareOperation(ctx, "/v1/network/cloudflare/dismiss", id, "", actor, nil)
	})
	return err
}
