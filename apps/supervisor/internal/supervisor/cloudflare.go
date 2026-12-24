package supervisor

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/tilecast/tilecast/apps/supervisor/internal/cloudflare"
	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
)

// Automatic Cloudflare setup creates a remotely managed tunnel, its route,
// a proxied DNS record, and optionally one Configuration Rule, then runs
// the ordinary network change transaction with the tunnel's connector
// token. The Cloudflare credential is held only in memory: by the
// authorization until provisioning starts, then by the operation until its
// network change commits or its resources are removed. The durable
// operation record holds resource identities and never a credential.

// Job kinds of automatic Cloudflare setup.
const (
	JobCloudflareProvision = "cloudflare-provision"
	JobCloudflareCleanup   = "cloudflare-cleanup"
)

// Phases of an automatic Cloudflare setup.
const (
	CloudflareProvisioning    = "provisioning"
	CloudflareApplying        = "applying"
	CloudflareCleaning        = "cleaning"
	CloudflareCleanupRequired = "cleanup-required"
	CloudflareCommitted       = "committed"
	CloudflareRolledBack      = "rolled-back"
	CloudflareFailed          = "failed"
	CloudflareDismissed       = "dismissed"
)

// States of one Cloudflare resource.
const (
	ResourcePlanned = "planned"
	// ResourceUnknown: a request to create it was sent, and its result is
	// not known. Cleanup looks for it by its Tilecast marker.
	ResourceUnknown = "unknown"
	ResourceCreated = "created"
	ResourceRemoved = "removed"
	// ResourceGone: it no longer exists, and Tilecast did not remove it.
	ResourceGone = "gone"
	// ResourceKept: it was changed after Tilecast created it, so cleanup
	// left it in place.
	ResourceKept = "kept"
)

// Kinds of Cloudflare resources.
const (
	ResourceTunnel = "tunnel"
	ResourceRoute  = "tunnel-route"
	ResourceDNS    = "dns-record"
	ResourceRule   = "configuration-rule"
)

// TunnelService is where the connector forwards requests: the Server on
// the private network between the two containers.
const TunnelService = "http://server:8080"

const (
	// cloudflareAuthorizationTTL bounds how long an unused authorization
	// keeps a credential in memory.
	cloudflareAuthorizationTTL = 30 * time.Minute
	// cloudflareCleanupTimeout bounds the removal of resources after a
	// failed change.
	cloudflareCleanupTimeout = 2 * time.Minute
)

// Errors of automatic Cloudflare setup.
var (
	ErrCloudflareAuthorization = errors.New("authorize Cloudflare again: the authorization expired or does not exist")
	ErrCloudflarePending       = errors.New("an automatic Cloudflare setup is in progress or needs cleanup")
	ErrNoCloudflareOperation   = errors.New("no automatic Cloudflare setup matches")
)

// CloudflareError is a refusal that Studio explains with its code. The
// message never contains a credential.
type CloudflareError struct {
	Code    string
	Message string
	Err     error
}

func (e *CloudflareError) Error() string { return e.Message }
func (e *CloudflareError) Unwrap() error { return e.Err }

// CloudflareAPI is the part of the Cloudflare client provisioning uses.
type CloudflareAPI interface {
	VerifyUserToken(ctx context.Context) (cloudflare.TokenStatus, error)
	VerifyAccountToken(ctx context.Context, accountID string) (cloudflare.TokenStatus, error)
	Zones(ctx context.Context) ([]cloudflare.Zone, bool, error)
	DNSRecords(ctx context.Context, zoneID, name string) ([]cloudflare.DNSRecord, error)
	DNSRecord(ctx context.Context, zoneID, recordID string) (cloudflare.DNSRecord, error)
	CreateDNSRecord(ctx context.Context, zoneID string, record cloudflare.DNSRecord) (cloudflare.DNSRecord, error)
	DeleteDNSRecord(ctx context.Context, zoneID, recordID string) error
	TunnelsNamed(ctx context.Context, accountID, name string) ([]cloudflare.Tunnel, error)
	CreateTunnel(ctx context.Context, accountID, name string) (cloudflare.Tunnel, error)
	Tunnel(ctx context.Context, accountID, tunnelID string) (cloudflare.Tunnel, error)
	PutTunnelConfiguration(ctx context.Context, accountID, tunnelID string, ingress []cloudflare.IngressRule) error
	TunnelToken(ctx context.Context, accountID, tunnelID string) (string, error)
	DeleteTunnel(ctx context.Context, accountID, tunnelID string) error
	EntrypointRuleset(ctx context.Context, zoneID, phase string) (*cloudflare.Ruleset, error)
	CreateEntrypointRuleset(ctx context.Context, zoneID, phase, name string, rule cloudflare.Rule) (cloudflare.Ruleset, error)
	AddRule(ctx context.Context, zoneID, rulesetID string, rule cloudflare.Rule, dryRun bool) (cloudflare.Ruleset, error)
	DeleteRule(ctx context.Context, zoneID, rulesetID, ruleID string) error
}

func defaultCloudflareClient(credential cloudflare.Credential) CloudflareAPI {
	return cloudflare.New(credential)
}

// SetCloudflareClient replaces the Cloudflare client. Tests use it.
func (s *Supervisor) SetCloudflareClient(client func(cloudflare.Credential) CloudflareAPI) {
	s.cloudflareClient = client
}

// Sources of an authorization.
const (
	AuthorizedInStudio = "studio"
	AuthorizedOnHost   = "host"
)

// CloudflareZone is a domain an authorization can use.
type CloudflareZone struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	AccountID   string `json:"accountId"`
	AccountName string `json:"accountName"`
	// Usable is false when the credential cannot manage tunnels in the
	// zone's account. Reason says why.
	Usable bool   `json:"usable"`
	Reason string `json:"reason,omitempty"`
}

// CloudflareAuthorization is a verified credential held in memory. The
// view never contains the credential.
type CloudflareAuthorization struct {
	ID             string           `json:"id"`
	Kind           string           `json:"kind"` // user or account
	Source         string           `json:"source"`
	CreatedAt      time.Time        `json:"createdAt"`
	ExpiresAt      time.Time        `json:"expiresAt"`
	TokenExpiresAt *time.Time       `json:"tokenExpiresAt,omitempty"`
	Zones          []CloudflareZone `json:"zones"`
	// Truncated is true when the credential can read more zones than
	// Tilecast lists.
	Truncated bool `json:"truncated"`

	credential cloudflare.Credential
}

// CloudflareAuthorizationSummary is the authorization in the network view.
type CloudflareAuthorizationSummary struct {
	ID        string    `json:"id"`
	Kind      string    `json:"kind"`
	Source    string    `json:"source"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// CloudflareHostname is the availability of a host name.
type CloudflareHostname struct {
	Hostname  string `json:"hostname"`
	Available bool   `json:"available"`
	// Code explains an unavailable name: dns_record_exists or
	// current_hostname.
	Code string `json:"code,omitempty"`
	// RecordTypes are the types of the records that already use the name.
	RecordTypes []string `json:"recordTypes,omitempty"`
}

// Display connectivity of automatic setup.
const (
	DisplaysLocal  = "local"
	DisplaysRemote = "remote"
)

// CloudflareRequest is an Owner's choice for automatic setup.
type CloudflareRequest struct {
	AuthorizationID string `json:"authorizationId"`
	ZoneID          string `json:"zoneId"`
	// Label is the name under the zone, for example "signage".
	Label    string `json:"label"`
	Revision uint64 `json:"revision"`
	// Displays is local (screens on the site use the local address) or
	// remote (every screen uses the public address).
	Displays  string                 `json:"displays"`
	Local     deployment.LocalAccess `json:"local"`
	Discovery deployment.Discovery   `json:"discovery"`
	// Compatibility adds a Configuration Rule for package frames.
	Compatibility bool `json:"compatibility"`
}

// CloudflareResource is one resource that automatic setup creates.
type CloudflareResource struct {
	Kind   string `json:"kind"`
	Name   string `json:"name"`
	ID     string `json:"id,omitempty"`
	Target string `json:"target,omitempty"`
	State  string `json:"state"`
}

// CloudflarePlan is a validated automatic setup with its checks and the
// exact resources it creates.
type CloudflarePlan struct {
	Hostname  string               `json:"hostname"`
	Zone      CloudflareZone       `json:"zone"`
	Network   NetworkPlan          `json:"network"`
	Resources []CloudflareResource `json:"resources"`
	Checks    []NetworkCheck       `json:"checks"`
	Ready     bool                 `json:"ready"`
}

// CloudflareOperation is the durable record of one automatic setup.
type CloudflareOperation struct {
	ID            string `json:"id"`
	JobID         string `json:"jobId"`
	Phase         string `json:"phase"`
	AccountID     string `json:"accountId"`
	ZoneID        string `json:"zoneId"`
	ZoneName      string `json:"zoneName"`
	Hostname      string `json:"hostname"`
	Displays      string `json:"displays"`
	Compatibility bool   `json:"compatibility"`
	// TransactionID is the network change that installs the connector.
	TransactionID string              `json:"transactionId,omitempty"`
	Tunnel        CloudflareResource  `json:"tunnel"`
	Route         CloudflareResource  `json:"route"`
	DNS           CloudflareResource  `json:"dns"`
	Rule          *CloudflareResource `json:"rule,omitempty"`
	// Code and Message explain why setup did not complete.
	Code    string `json:"code,omitempty"`
	Message string `json:"message,omitempty"`
	// CleanupCode explains why resources remain: authorization_needed or
	// cleanup_failed.
	CleanupCode string         `json:"cleanupCode,omitempty"`
	Warnings    []NetworkCheck `json:"warnings,omitempty"`
	Actor       *state.Actor   `json:"actor,omitempty"`
	CreatedAt   time.Time      `json:"createdAt"`
	UpdatedAt   time.Time      `json:"updatedAt"`
}

// Resources lists the operation's resources in creation order.
func (op CloudflareOperation) Resources() []CloudflareResource {
	resources := []CloudflareResource{op.Tunnel, op.Route, op.DNS}
	if op.Rule != nil {
		resources = append(resources, *op.Rule)
	}
	return resources
}

// CloudflareStatus is the automatic setup part of the network view.
type CloudflareStatus struct {
	Authorization *CloudflareAuthorizationSummary `json:"authorization,omitempty"`
	Operation     *CloudflareOperation            `json:"operation,omitempty"`
	Result        *CloudflareOperation            `json:"result,omitempty"`
}

var cloudflareLabel = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)

// cloudflareFailure classifies an API error for Studio.
func cloudflareFailure(err error, forbiddenCode string) *CloudflareError {
	var known *CloudflareError
	switch {
	case errors.As(err, &known):
		return known
	case errors.Is(err, cloudflare.ErrUnauthorized):
		return &CloudflareError{Code: "token_invalid", Message: "Cloudflare did not accept the API token. Check that it was copied completely and has not expired or been revoked.", Err: err}
	case errors.Is(err, cloudflare.ErrForbidden):
		return &CloudflareError{Code: forbiddenCode, Message: "The API token does not have a permission this step needs.", Err: err}
	case errors.Is(err, cloudflare.ErrRateLimited):
		return &CloudflareError{Code: "rate_limited", Message: "Cloudflare asked Tilecast to slow down. Wait a minute and try again.", Err: err}
	case errors.Is(err, cloudflare.ErrQuota):
		return &CloudflareError{Code: "quota", Message: "The Cloudflare plan or a quota does not allow this resource.", Err: err}
	case errors.Is(err, cloudflare.ErrConflict):
		return &CloudflareError{Code: "conflict", Message: "A Cloudflare resource with the same name exists.", Err: err}
	case errors.Is(err, context.Canceled):
		return &CloudflareError{Code: "cancelled", Message: "Automatic setup was cancelled.", Err: err}
	default:
		return &CloudflareError{Code: "cloudflare_unavailable", Message: "The Cloudflare API could not be reached or did not answer. Check the host's Internet connection and try again.", Err: err}
	}
}

// AuthorizeCloudflare verifies an API token, lists the domains it can
// use, and keeps it in memory as the one current authorization. It
// replaces an earlier authorization that has not been used.
func (s *Supervisor) AuthorizeCloudflare(ctx context.Context, token, source string) (CloudflareAuthorization, error) {
	token = strings.TrimSpace(token)
	if !cloudflare.ValidAPIToken(token) {
		return CloudflareAuthorization{}, &CloudflareError{Code: "token_format", Message: "This is not a Cloudflare API token. Create a token from the link and copy it completely."}
	}
	if source != AuthorizedOnHost {
		source = AuthorizedInStudio
	}
	credential := cloudflare.APIToken(token)
	api := s.cloudflareClient(credential)
	zones, truncated, err := api.Zones(ctx)
	if err != nil {
		return CloudflareAuthorization{}, cloudflareFailure(err, "permission_zone")
	}
	if len(zones) == 0 {
		return CloudflareAuthorization{}, &CloudflareError{Code: "no_zones", Message: "The token cannot read any active domain. Include your domain in the token's zone resources."}
	}
	var accounts []string
	for _, zone := range zones {
		if !slices.Contains(accounts, zone.Account.ID) {
			accounts = append(accounts, zone.Account.ID)
		}
	}
	// A user token verifies at the user endpoint, an account token at its
	// account. Both are accepted.
	kind := "user"
	status, err := api.VerifyUserToken(ctx)
	if err != nil {
		if !errors.Is(err, cloudflare.ErrUnauthorized) && !errors.Is(err, cloudflare.ErrForbidden) {
			return CloudflareAuthorization{}, cloudflareFailure(err, "token_invalid")
		}
		kind = "account"
		verified := false
		for _, account := range accounts {
			if status, err = api.VerifyAccountToken(ctx, account); err == nil {
				verified = true
				break
			}
		}
		if !verified {
			return CloudflareAuthorization{}, cloudflareFailure(err, "token_invalid")
		}
	}
	if status.Status != "active" {
		return CloudflareAuthorization{}, &CloudflareError{Code: "token_inactive", Message: "The API token is not active. Check its start date and expiry in Cloudflare."}
	}
	// Reading tunnels shows whether the token can manage them in each
	// account. Creating one is the only complete test, and provisioning
	// cleans up if it fails.
	tunnelAccess := map[string]string{}
	for _, account := range accounts {
		_, err := api.TunnelsNamed(ctx, account, "tilecast-permission-check")
		switch {
		case err == nil:
		case errors.Is(err, cloudflare.ErrForbidden), errors.Is(err, cloudflare.ErrUnauthorized):
			tunnelAccess[account] = "tunnel_permission"
		default:
			return CloudflareAuthorization{}, cloudflareFailure(err, "permission_tunnel")
		}
	}
	now := time.Now().UTC()
	authorization := CloudflareAuthorization{
		ID: uuid.NewString(), Kind: kind, Source: source, CreatedAt: now,
		ExpiresAt: now.Add(cloudflareAuthorizationTTL), Truncated: truncated, credential: credential,
	}
	if status.ExpiresOn != nil {
		expires := status.ExpiresOn.UTC()
		authorization.TokenExpiresAt = &expires
		if expires.Before(authorization.ExpiresAt) {
			authorization.ExpiresAt = expires
		}
	}
	for _, zone := range zones {
		reason := tunnelAccess[zone.Account.ID]
		authorization.Zones = append(authorization.Zones, CloudflareZone{
			ID: zone.ID, Name: zone.Name, AccountID: zone.Account.ID, AccountName: zone.Account.Name,
			Usable: reason == "", Reason: reason,
		})
	}
	s.cloudflareMu.Lock()
	s.cfAuthorization = &authorization
	s.cloudflareMu.Unlock()
	return authorization, nil
}

// CurrentCloudflareAuthorization returns the authorization that has not
// expired or been used.
func (s *Supervisor) CurrentCloudflareAuthorization() (CloudflareAuthorization, error) {
	s.cloudflareMu.Lock()
	defer s.cloudflareMu.Unlock()
	current := s.cfAuthorization
	if current == nil || time.Now().After(current.ExpiresAt) {
		s.cfAuthorization = nil
		return CloudflareAuthorization{}, ErrCloudflareAuthorization
	}
	return *current, nil
}

// ForgetCloudflareAuthorization discards the current authorization.
func (s *Supervisor) ForgetCloudflareAuthorization() {
	s.cloudflareMu.Lock()
	s.cfAuthorization = nil
	s.cloudflareMu.Unlock()
}

func (s *Supervisor) authorization(id string) (CloudflareAuthorization, error) {
	current, err := s.CurrentCloudflareAuthorization()
	if err != nil || current.ID != id {
		return CloudflareAuthorization{}, ErrCloudflareAuthorization
	}
	return current, nil
}

// takeAuthorization removes the authorization so that one credential
// serves exactly one operation. A duplicate request finds none.
func (s *Supervisor) takeAuthorization(id string) (CloudflareAuthorization, error) {
	s.cloudflareMu.Lock()
	defer s.cloudflareMu.Unlock()
	current := s.cfAuthorization
	if current == nil || current.ID != id || time.Now().After(current.ExpiresAt) {
		return CloudflareAuthorization{}, ErrCloudflareAuthorization
	}
	s.cfAuthorization = nil
	return *current, nil
}

func (s *Supervisor) restoreAuthorization(authorization CloudflareAuthorization) {
	s.cloudflareMu.Lock()
	if s.cfAuthorization == nil {
		s.cfAuthorization = &authorization
	}
	s.cloudflareMu.Unlock()
}

func findZone(authorization CloudflareAuthorization, zoneID string) (CloudflareZone, error) {
	for _, zone := range authorization.Zones {
		if zone.ID == zoneID {
			if !zone.Usable {
				return zone, &CloudflareError{Code: "permission_tunnel", Message: "The API token cannot manage Cloudflare Tunnels in the account of " + zone.Name + "."}
			}
			return zone, nil
		}
	}
	return CloudflareZone{}, &CloudflareError{Code: "zone_unavailable", Message: "The API token does not include this domain."}
}

func cloudflareHostname(zone CloudflareZone, label string) (string, error) {
	label = strings.ToLower(strings.TrimSpace(label))
	if !cloudflareLabel.MatchString(label) {
		return "", &CloudflareError{Code: "hostname_invalid", Message: "Use one name of letters, digits and hyphens, for example signage."}
	}
	hostname := label + "." + zone.Name
	if err := deployment.ValidateHostname(hostname, false); err != nil {
		return "", &CloudflareError{Code: "hostname_invalid", Message: err.Error()}
	}
	return hostname, nil
}

// CheckCloudflareHostname reports whether a name under a zone is free.
// Tilecast never replaces or adopts an existing DNS record.
func (s *Supervisor) CheckCloudflareHostname(ctx context.Context, authorizationID, zoneID, label string) (CloudflareHostname, error) {
	authorization, err := s.authorization(authorizationID)
	if err != nil {
		return CloudflareHostname{}, err
	}
	zone, err := findZone(authorization, zoneID)
	if err != nil {
		return CloudflareHostname{}, err
	}
	hostname, err := cloudflareHostname(zone, label)
	if err != nil {
		return CloudflareHostname{}, err
	}
	return s.hostnameAvailability(ctx, s.cloudflareClient(authorization.credential), zone, hostname)
}

func (s *Supervisor) hostnameAvailability(ctx context.Context, api CloudflareAPI, zone CloudflareZone, hostname string) (CloudflareHostname, error) {
	records, err := api.DNSRecords(ctx, zone.ID, hostname)
	if err != nil {
		return CloudflareHostname{}, cloudflareFailure(err, "permission_dns")
	}
	result := CloudflareHostname{Hostname: hostname, Available: len(records) == 0}
	for _, record := range records {
		if !slices.Contains(result.RecordTypes, record.Type) {
			result.RecordTypes = append(result.RecordTypes, record.Type)
		}
	}
	if !result.Available {
		result.Code = "dns_record_exists"
	}
	return result, nil
}

// cloudflareChange is the network change of a request. Without a tunnel
// yet, it is a plan; provisioning replaces the token action.
func (s *Supervisor) cloudflareChange(current state.Generation, request CloudflareRequest, hostname string) (NetworkChange, error) {
	network, _ := current.Desired.EffectiveNetwork()
	next := deployment.Network{
		RecoveryPort: network.RecoveryPort,
		Remote:       deployment.RemoteAccess{Mode: deployment.RemoteCloudflareTunnel, Hostname: hostname},
	}
	switch request.Displays {
	case DisplaysLocal:
		if !request.Local.Enabled {
			return NetworkChange{}, fmt.Errorf("%w: local displays need a local address", deployment.ErrInvalid)
		}
		next.Local, next.Discovery = request.Local, request.Discovery
	case DisplaysRemote:
		if request.Local.Enabled || request.Discovery.Enabled {
			return NetworkChange{}, fmt.Errorf("%w: remote displays use only the public address", deployment.ErrInvalid)
		}
	default:
		return NetworkChange{}, fmt.Errorf("%w: displays must be local or remote", deployment.ErrInvalid)
	}
	return NetworkChange{Revision: request.Revision, Network: next, provision: true}, nil
}

func tunnelName(operationID, hostname string) string {
	name := "tilecast-" + strings.ReplaceAll(hostname, ".", "-")
	if len(name) > 54 {
		name = strings.TrimRight(name[:54], "-")
	}
	return name + "-" + operationID[:8]
}

func dnsMarker(operationID string) string { return "Tilecast remote access " + operationID }

func ruleRef(operationID string) string {
	return "tilecast_" + strings.ReplaceAll(operationID, "-", "")
}

// compatibilityExpression matches only the package frames of the host,
// whose bytes the Player verifies against a digest.
func compatibilityExpression(hostname string) string {
	return fmt.Sprintf(`(http.host eq %q and starts_with(http.request.uri.path, "/api/v1/player/packages/") and ends_with(http.request.uri.path, "/frame"))`, hostname)
}

// compatibilitySettings turn off the features that rewrite HTML or
// inject scripts. Security features are not changed.
func compatibilitySettings() map[string]any {
	return map[string]any{
		"rocket_loader":            false,
		"disable_rum":              true,
		"disable_zaraz":            true,
		"email_obfuscation":        false,
		"automatic_https_rewrites": false,
		"fonts":                    false,
	}
}

func compatibilityRule(operationID, hostname string) cloudflare.Rule {
	enabled := true
	return cloudflare.Rule{
		Ref: ruleRef(operationID), Action: "set_config", Enabled: &enabled,
		Expression:       compatibilityExpression(hostname),
		Description:      "Tilecast: keep package frames unchanged on " + hostname,
		ActionParameters: compatibilitySettings(),
	}
}

func plannedOperation(id string, zone CloudflareZone, hostname string, request CloudflareRequest) CloudflareOperation {
	op := CloudflareOperation{
		ID: id, Phase: CloudflareProvisioning, AccountID: zone.AccountID, ZoneID: zone.ID, ZoneName: zone.Name,
		Hostname: hostname, Displays: request.Displays, Compatibility: request.Compatibility,
		Tunnel: CloudflareResource{Kind: ResourceTunnel, Name: tunnelName(id, hostname), State: ResourcePlanned},
		Route:  CloudflareResource{Kind: ResourceRoute, Name: hostname, Target: TunnelService, State: ResourcePlanned},
		DNS:    CloudflareResource{Kind: ResourceDNS, Name: hostname, Target: "<tunnel ID>.cfargotunnel.com", State: ResourcePlanned},
	}
	if request.Compatibility {
		op.Rule = &CloudflareResource{Kind: ResourceRule, Name: compatibilityExpression(hostname), State: ResourcePlanned}
	}
	return op
}

// PlanCloudflare validates an automatic setup and lists what it creates.
// It changes nothing in Cloudflare or on the host.
func (s *Supervisor) PlanCloudflare(ctx context.Context, request CloudflareRequest) (CloudflarePlan, error) {
	authorization, err := s.authorization(request.AuthorizationID)
	if err != nil {
		return CloudflarePlan{}, err
	}
	zone, err := findZone(authorization, request.ZoneID)
	if err != nil {
		return CloudflarePlan{}, err
	}
	hostname, err := cloudflareHostname(zone, request.Label)
	if err != nil {
		return CloudflarePlan{}, err
	}
	current, err := s.store.Desired()
	if errors.Is(err, state.ErrNotFound) {
		return CloudflarePlan{}, ErrNoDeployment
	}
	if err != nil {
		return CloudflarePlan{}, err
	}
	change, err := s.cloudflareChange(current, request, hostname)
	if err != nil {
		return CloudflarePlan{}, err
	}
	network, err := s.PlanNetwork(ctx, change)
	if err != nil {
		return CloudflarePlan{}, err
	}
	api := s.cloudflareClient(authorization.credential)
	plan := CloudflarePlan{Hostname: hostname, Zone: zone, Network: network}
	availability, err := s.hostnameAvailability(ctx, api, zone, hostname)
	if err != nil {
		return CloudflarePlan{}, err
	}
	if availability.Available {
		plan.Checks = append(plan.Checks, NetworkCheck{ID: "cloudflare-hostname", Status: "pass", Code: "cloudflare_hostname_available", Value: hostname})
	} else {
		plan.Checks = append(plan.Checks, NetworkCheck{ID: "cloudflare-hostname", Status: "fail", Code: "dns_record_exists",
			Detail: hostname + " already has a DNS record. Tilecast does not replace it. Choose another name.", Value: strings.Join(availability.RecordTypes, ", ")})
	}
	plan.Checks = append(plan.Checks, NetworkCheck{ID: "cloudflare-tunnel", Status: "pass", Code: "cloudflare_tunnel_access", Value: zone.AccountName})
	if request.Compatibility {
		plan.Checks = append(plan.Checks, s.compatibilityCheck(ctx, api, zone, hostname))
	}
	op := plannedOperation("00000000-0000-4000-8000-000000000000", zone, hostname, request)
	op.Tunnel.Name = tunnelName("xxxxxxxx", hostname)
	plan.Resources = op.Resources()
	plan.Ready = network.Ready && availability.Available
	return plan, nil
}

// compatibilityCheck tests the Configuration Rule without saving it. It
// is a warning when it fails: the rule is optional.
func (s *Supervisor) compatibilityCheck(ctx context.Context, api CloudflareAPI, zone CloudflareZone, hostname string) NetworkCheck {
	check := NetworkCheck{ID: "cloudflare-compatibility", Status: "pass", Code: "compatibility_ready"}
	entry, err := api.EntrypointRuleset(ctx, zone.ID, cloudflare.PhaseConfigSettings)
	if err == nil && entry != nil {
		_, err = api.AddRule(ctx, zone.ID, entry.ID, compatibilityRule(uuid.NewString(), hostname), true)
	}
	if err != nil {
		failure := cloudflareFailure(err, "compatibility_permission")
		check.Status, check.Code = "warn", "compatibility_"+strings.TrimPrefix(failure.Code, "compatibility_")
		check.Detail = "Tilecast cannot add the Configuration Rule: " + failure.Message + " Setup continues without it."
	}
	return check
}

func (s *Supervisor) readCloudflareOperation() (*CloudflareOperation, error) {
	var op CloudflareOperation
	err := s.store.Record(state.RecordCloudflareOperation, &op)
	if errors.Is(err, state.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &op, nil
}

func (s *Supervisor) writeCloudflareOperation(op *CloudflareOperation) error {
	op.UpdatedAt = time.Now().UTC()
	return s.store.PutRecord(state.RecordCloudflareOperation, op)
}

// finishCloudflare stores the outcome and removes the operation record in
// one write.
func (s *Supervisor) finishCloudflare(op *CloudflareOperation, phase string) error {
	op.Phase = phase
	op.UpdatedAt = time.Now().UTC()
	s.dropCredential(op.ID)
	return s.store.PutRecordAndDelete(state.RecordCloudflareResult, op, state.RecordCloudflareOperation)
}

func (s *Supervisor) holdCredential(id string, credential cloudflare.Credential) {
	s.cloudflareMu.Lock()
	defer s.cloudflareMu.Unlock()
	if s.cfCredentials == nil {
		s.cfCredentials = map[string]cloudflare.Credential{}
	}
	s.cfCredentials[id] = credential
}

func (s *Supervisor) credentialOf(id string) cloudflare.Credential {
	s.cloudflareMu.Lock()
	defer s.cloudflareMu.Unlock()
	return s.cfCredentials[id]
}

func (s *Supervisor) dropCredential(id string) {
	s.cloudflareMu.Lock()
	defer s.cloudflareMu.Unlock()
	delete(s.cfCredentials, id)
}

// CloudflareStatus returns the automatic setup part of the network view.
func (s *Supervisor) CloudflareStatus() *CloudflareStatus {
	status := &CloudflareStatus{}
	if current, err := s.CurrentCloudflareAuthorization(); err == nil {
		status.Authorization = &CloudflareAuthorizationSummary{ID: current.ID, Kind: current.Kind, Source: current.Source, ExpiresAt: current.ExpiresAt}
	}
	if op, err := s.readCloudflareOperation(); err == nil && op != nil {
		status.Operation = op
	}
	var result CloudflareOperation
	if err := s.store.Record(state.RecordCloudflareResult, &result); err == nil {
		status.Result = &result
	}
	if status.Authorization == nil && status.Operation == nil && status.Result == nil {
		return nil
	}
	return status
}

// ProvisionCloudflare starts automatic setup. The job creates the
// Cloudflare resources, then runs the network change that installs the
// connector and waits for an Owner to confirm the new address. The
// authorization is used up: a duplicate request is refused.
func (s *Supervisor) ProvisionCloudflare(origin Origin, request CloudflareRequest) (state.Job, error) {
	authorization, err := s.authorization(request.AuthorizationID)
	if err != nil {
		return state.Job{}, err
	}
	zone, err := findZone(authorization, request.ZoneID)
	if err != nil {
		return state.Job{}, err
	}
	hostname, err := cloudflareHostname(zone, request.Label)
	if err != nil {
		return state.Job{}, err
	}
	current, err := s.store.Desired()
	if errors.Is(err, state.ErrNotFound) {
		return state.Job{}, ErrNoDeployment
	}
	if err != nil {
		return state.Job{}, err
	}
	if current.Number != request.Revision {
		return state.Job{}, fmt.Errorf("%w: the request was based on generation %d, the current one is %d", ErrRevisionConflict, request.Revision, current.Number)
	}
	change, err := s.cloudflareChange(current, request, hostname)
	if err != nil {
		return state.Job{}, err
	}
	if _, err := s.prepareNetwork(current, change); err != nil {
		return state.Job{}, err
	}
	if op, err := s.readCloudflareOperation(); err != nil || op != nil {
		return state.Job{}, ErrCloudflarePending
	}
	if record, err := s.readTransaction(); err != nil || record != nil {
		return state.Job{}, ErrNetworkPending
	}
	authorization, err = s.takeAuthorization(request.AuthorizationID)
	if err != nil {
		return state.Job{}, err
	}
	op := plannedOperation(uuid.NewString(), zone, hostname, request)
	op.Actor, op.CreatedAt = origin.Actor, time.Now().UTC()
	s.holdCredential(op.ID, authorization.credential)
	job, err := s.jobs.Start(jobs.Request{Kind: JobCloudflareProvision, Requester: origin.Requester, Actor: origin.Actor, Generation: current.Number}, func(ctx context.Context, report *jobs.Reporter) error {
		return s.provisionCloudflare(ctx, report, origin, &op, change)
	})
	if err != nil {
		s.dropCredential(op.ID)
		s.restoreAuthorization(authorization)
	}
	return job, err
}

func (s *Supervisor) setCloudflareCancel(id string, cancel context.CancelFunc) {
	s.cloudflareMu.Lock()
	defer s.cloudflareMu.Unlock()
	s.cfCancel, s.cfCancelID = cancel, id
}

func (s *Supervisor) provisionCloudflare(parent context.Context, report *jobs.Reporter, origin Origin, op *CloudflareOperation, change NetworkChange) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	s.setCloudflareCancel(op.ID, cancel)
	defer s.setCloudflareCancel("", nil)

	if err := s.pendingTransaction(); err != nil {
		s.dropCredential(op.ID)
		return err
	}
	credential := s.credentialOf(op.ID)
	if credential == nil {
		return &jobs.CodedError{Code: "cloudflare_authorization_required", Message: "Authorize Cloudflare again"}
	}
	api := s.cloudflareClient(credential)
	op.JobID = report.JobID()
	// The record exists before the first Cloudflare request.
	if err := s.writeCloudflareOperation(op); err != nil {
		s.dropCredential(op.ID)
		return &jobs.CodedError{Code: "state_write_failed", Message: "The setup record could not be stored", Err: err}
	}
	// fail removes what this attempt created. A stopping Supervisor leaves
	// the record for startup, which reports what needs cleanup.
	fail := func(err error) error {
		if parent.Err() != nil {
			return err
		}
		failure := cloudflareFailure(err, "permission_missing")
		cleanupCtx, done := context.WithTimeout(context.WithoutCancel(ctx), cloudflareCleanupTimeout)
		defer done()
		s.cleanupCloudflare(cleanupCtx, op, credential, failure.Code, failure.Message)
		return &jobs.CodedError{Code: "cloudflare_" + failure.Code, Message: failure.Message, Err: err}
	}
	zone := CloudflareZone{ID: op.ZoneID, Name: op.ZoneName, AccountID: op.AccountID}

	report.Phase("cloudflare-check", 5)
	availability, err := s.hostnameAvailability(ctx, api, zone, op.Hostname)
	if err != nil {
		return fail(err)
	}
	if !availability.Available {
		return fail(&CloudflareError{Code: "dns_record_exists", Message: op.Hostname + " already has a DNS record. Tilecast does not replace it."})
	}

	report.Phase("cloudflare-tunnel", 15)
	op.Tunnel.State = ResourceUnknown
	if err := s.writeCloudflareOperation(op); err != nil {
		return fail(err)
	}
	tunnel, err := api.CreateTunnel(ctx, op.AccountID, op.Tunnel.Name)
	if err != nil {
		if !errors.Is(err, cloudflare.ErrUnavailable) && !errors.Is(err, context.Canceled) {
			// Cloudflare answered with a refusal, so nothing was created.
			op.Tunnel.State = ResourcePlanned
		}
		return fail(err)
	}
	op.Tunnel.ID, op.Tunnel.State = tunnel.ID, ResourceCreated
	if err := s.writeCloudflareOperation(op); err != nil {
		return fail(err)
	}

	report.Phase("cloudflare-route", 25)
	ingress := []cloudflare.IngressRule{{Hostname: op.Hostname, Service: TunnelService, OriginRequest: map[string]any{}}, {Service: "http_status:404"}}
	if err := api.PutTunnelConfiguration(ctx, op.AccountID, tunnel.ID, ingress); err != nil {
		return fail(err)
	}
	op.Route.State = ResourceCreated

	report.Phase("cloudflare-dns", 35)
	op.DNS.Target = tunnel.ID + ".cfargotunnel.com"
	op.DNS.State = ResourceUnknown
	if err := s.writeCloudflareOperation(op); err != nil {
		return fail(err)
	}
	record, err := api.CreateDNSRecord(ctx, op.ZoneID, cloudflare.DNSRecord{
		Type: "CNAME", Name: op.Hostname, Content: op.DNS.Target, Proxied: true, TTL: 1, Comment: dnsMarker(op.ID),
	})
	if err != nil {
		if errors.Is(err, cloudflare.ErrConflict) {
			op.DNS.State = ResourcePlanned
			return fail(&CloudflareError{Code: "dns_record_exists", Message: op.Hostname + " got a DNS record while setup ran. Tilecast does not replace it.", Err: err})
		}
		if !errors.Is(err, cloudflare.ErrUnavailable) && !errors.Is(err, context.Canceled) {
			op.DNS.State = ResourcePlanned
		}
		return fail(err)
	}
	op.DNS.ID, op.DNS.State = record.ID, ResourceCreated
	if err := s.writeCloudflareOperation(op); err != nil {
		return fail(err)
	}

	if op.Rule != nil {
		report.Phase("cloudflare-rules", 40)
		if warning := s.addCompatibilityRule(ctx, api, op); warning != nil {
			if ctx.Err() != nil {
				return fail(ctx.Err())
			}
			op.Warnings = append(op.Warnings, *warning)
		}
		if err := s.writeCloudflareOperation(op); err != nil {
			return fail(err)
		}
	}

	report.Phase("cloudflare-connector", 45)
	token, err := api.TunnelToken(ctx, op.AccountID, tunnel.ID)
	if err != nil {
		return fail(err)
	}
	if id, err := ParseTunnelToken(token); err != nil || id != tunnel.ID {
		return fail(&CloudflareError{Code: "connector_token_invalid", Message: "Cloudflare returned a connector token for another tunnel."})
	}
	if err := ctx.Err(); err != nil {
		return fail(err)
	}

	// The network change is now the transaction. Its commit keeps the
	// resources, its rollback removes them.
	op.TransactionID, op.Phase = uuid.NewString(), CloudflareApplying
	if err := s.writeCloudflareOperation(op); err != nil {
		return fail(err)
	}
	change.provision = false
	change.TokenAction, change.Token = TokenReplace, token
	err = s.runNetworkChange(parent, report, origin, change, op.TransactionID)
	if parent.Err() == nil {
		// A change refused before its transaction record existed never
		// settles through the transaction.
		if latest, readErr := s.readCloudflareOperation(); readErr == nil && latest != nil && latest.ID == op.ID && latest.Phase == CloudflareApplying {
			if pending, _ := s.readTransaction(); pending == nil || pending.View.ID != op.TransactionID {
				code, message := failureOf(err)
				if err == nil {
					code, message = "network_change_failed", "The network change did not complete."
				}
				s.cloudflareNetworkSettled(op.TransactionID, false, code, message)
			}
		}
	}
	return err
}

func (s *Supervisor) addCompatibilityRule(ctx context.Context, api CloudflareAPI, op *CloudflareOperation) *NetworkCheck {
	rule := compatibilityRule(op.ID, op.Hostname)
	op.Rule.State = ResourceUnknown
	if err := s.writeCloudflareOperation(op); err != nil {
		op.Rule.State = ResourcePlanned
		return &NetworkCheck{ID: "cloudflare-compatibility", Status: "warn", Code: "compatibility_failed", Detail: "The setup record could not be stored."}
	}
	entry, err := api.EntrypointRuleset(ctx, op.ZoneID, cloudflare.PhaseConfigSettings)
	var ruleset cloudflare.Ruleset
	if err == nil && entry == nil {
		ruleset, err = api.CreateEntrypointRuleset(ctx, op.ZoneID, cloudflare.PhaseConfigSettings, "Configuration rules", rule)
	} else if err == nil {
		ruleset, err = api.AddRule(ctx, op.ZoneID, entry.ID, rule, false)
	}
	if err == nil {
		for _, saved := range ruleset.Rules {
			if saved.Ref == rule.Ref {
				op.Rule.ID, op.Rule.Target, op.Rule.State = saved.ID, ruleset.ID, ResourceCreated
				return nil
			}
		}
		err = errors.New("the saved ruleset does not contain the rule")
	}
	if !errors.Is(err, cloudflare.ErrUnavailable) {
		op.Rule.State = ResourcePlanned
	}
	failure := cloudflareFailure(err, "compatibility_permission")
	return &NetworkCheck{ID: "cloudflare-compatibility", Status: "warn", Code: "compatibility_" + strings.TrimPrefix(failure.Code, "compatibility_"),
		Detail: "Tilecast could not add the Configuration Rule: " + failure.Message}
}

// cloudflareNetworkSettled ends an operation whose network change
// committed or rolled back. A commit keeps the resources and discards the
// credential; a rollback removes what the operation created.
func (s *Supervisor) cloudflareNetworkSettled(transactionID string, committed bool, code, message string) {
	op, err := s.readCloudflareOperation()
	if err != nil || op == nil || op.TransactionID != transactionID || op.Phase != CloudflareApplying {
		return
	}
	if committed {
		if err := s.finishCloudflare(op, CloudflareCommitted); err != nil {
			s.logger.Error("record the committed Cloudflare setup", "operation", op.ID, "error", err)
		}
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), cloudflareCleanupTimeout)
	defer cancel()
	s.cleanupCloudflare(ctx, op, s.credentialOf(op.ID), code, message)
}

// cleanupCloudflare removes the resources the operation created and has
// not seen changed since. Without a credential, or when Cloudflare refuses
// a removal, the operation waits for a new authorization or for an Owner
// to remove the resources in Cloudflare.
func (s *Supervisor) cleanupCloudflare(ctx context.Context, op *CloudflareOperation, credential cloudflare.Credential, code, message string) {
	if code != "" && op.Code == "" {
		op.Code, op.Message = code, message
	}
	if credential == nil {
		op.Phase, op.CleanupCode = CloudflareCleanupRequired, "authorization_needed"
		if err := s.writeCloudflareOperation(op); err != nil {
			s.logger.Error("record the Cloudflare cleanup", "operation", op.ID, "error", err)
		}
		return
	}
	op.Phase = CloudflareCleaning
	_ = s.writeCloudflareOperation(op)
	api := s.cloudflareClient(credential)
	err := errors.Join(s.removeRule(ctx, api, op), s.removeDNS(ctx, api, op))
	if err == nil {
		err = s.removeTunnel(ctx, api, op)
	}
	if err != nil {
		op.Phase, op.CleanupCode = CloudflareCleanupRequired, "cleanup_failed"
		if errors.Is(err, cloudflare.ErrUnauthorized) || errors.Is(err, cloudflare.ErrForbidden) {
			op.CleanupCode = "authorization_needed"
		}
		s.logger.Warn("remove Cloudflare resources", "operation", op.ID, "error", err)
		if writeErr := s.writeCloudflareOperation(op); writeErr != nil {
			s.logger.Error("record the Cloudflare cleanup", "operation", op.ID, "error", writeErr)
		}
		return
	}
	phase := CloudflareRolledBack
	if !slices.ContainsFunc(op.Resources(), func(r CloudflareResource) bool { return r.State != ResourcePlanned }) {
		phase = CloudflareFailed
	}
	op.CleanupCode = ""
	if err := s.finishCloudflare(op, phase); err != nil {
		s.logger.Error("record the Cloudflare cleanup", "operation", op.ID, "error", err)
	}
}

func settled(resource *CloudflareResource) bool {
	switch resource.State {
	case ResourcePlanned, ResourceRemoved, ResourceGone, ResourceKept:
		return true
	}
	return false
}

func (s *Supervisor) removeRule(ctx context.Context, api CloudflareAPI, op *CloudflareOperation) error {
	if op.Rule == nil || settled(op.Rule) {
		return nil
	}
	entry, err := api.EntrypointRuleset(ctx, op.ZoneID, cloudflare.PhaseConfigSettings)
	if err != nil {
		return err
	}
	ref := ruleRef(op.ID)
	var found *cloudflare.Rule
	if entry != nil {
		for i, rule := range entry.Rules {
			if (op.Rule.ID != "" && rule.ID == op.Rule.ID) || (op.Rule.ID == "" && rule.Ref == ref) {
				found = &entry.Rules[i]
				break
			}
		}
	}
	switch {
	case found == nil:
		op.Rule.State = ResourceGone
	case found.Ref != ref || found.Expression != compatibilityExpression(op.Hostname):
		op.Rule.ID, op.Rule.State = found.ID, ResourceKept
	default:
		if err := api.DeleteRule(ctx, op.ZoneID, entry.ID, found.ID); err != nil {
			return err
		}
		op.Rule.ID, op.Rule.State = found.ID, ResourceRemoved
	}
	return s.writeCloudflareOperation(op)
}

func (s *Supervisor) removeDNS(ctx context.Context, api CloudflareAPI, op *CloudflareOperation) error {
	if settled(&op.DNS) {
		return nil
	}
	marker, target := dnsMarker(op.ID), op.Tunnel.ID+".cfargotunnel.com"
	ours := func(record cloudflare.DNSRecord) bool {
		return record.Type == "CNAME" && strings.EqualFold(record.Content, target) && record.Comment == marker
	}
	if op.DNS.ID == "" {
		records, err := api.DNSRecords(ctx, op.ZoneID, op.Hostname)
		if err != nil {
			return err
		}
		for _, record := range records {
			if record.Comment == marker {
				op.DNS.ID = record.ID
				break
			}
		}
		if op.DNS.ID == "" {
			op.DNS.State = ResourceGone
			return s.writeCloudflareOperation(op)
		}
	}
	record, err := api.DNSRecord(ctx, op.ZoneID, op.DNS.ID)
	switch {
	case errors.Is(err, cloudflare.ErrNotFound):
		op.DNS.State = ResourceGone
	case err != nil:
		return err
	case op.Tunnel.ID == "" || !ours(record):
		op.DNS.State = ResourceKept
	default:
		if err := api.DeleteDNSRecord(ctx, op.ZoneID, op.DNS.ID); err != nil {
			return err
		}
		op.DNS.State = ResourceRemoved
	}
	return s.writeCloudflareOperation(op)
}

func (s *Supervisor) removeTunnel(ctx context.Context, api CloudflareAPI, op *CloudflareOperation) error {
	if settled(&op.Tunnel) {
		if op.Tunnel.State != ResourceKept && op.Route.State == ResourceCreated {
			op.Route.State = ResourceRemoved
		}
		return nil
	}
	if op.Tunnel.ID == "" {
		tunnels, err := api.TunnelsNamed(ctx, op.AccountID, op.Tunnel.Name)
		if err != nil {
			return err
		}
		if len(tunnels) == 0 {
			op.Tunnel.State = ResourceGone
			return s.writeCloudflareOperation(op)
		}
		op.Tunnel.ID = tunnels[0].ID
	}
	tunnel, err := api.Tunnel(ctx, op.AccountID, op.Tunnel.ID)
	switch {
	case errors.Is(err, cloudflare.ErrNotFound) || (err == nil && tunnel.DeletedAt != nil):
		op.Tunnel.State = ResourceGone
	case err != nil:
		return err
	case tunnel.Name != op.Tunnel.Name:
		op.Tunnel.State = ResourceKept
	default:
		// The connector of a rolled-back change stops when the previous
		// configuration is applied. Removing connections first lets the
		// deletion succeed even if it has not stopped yet.
		for attempt := 0; ; attempt++ {
			err = api.DeleteTunnel(ctx, op.AccountID, op.Tunnel.ID)
			if err == nil || attempt == 2 || errors.Is(err, cloudflare.ErrUnauthorized) || errors.Is(err, cloudflare.ErrForbidden) {
				break
			}
			select {
			case <-ctx.Done():
				return errors.Join(err, ctx.Err())
			case <-time.After(5 * time.Second):
			}
		}
		if err != nil {
			return err
		}
		op.Tunnel.State = ResourceRemoved
	}
	if op.Route.State == ResourceCreated || op.Route.State == ResourceUnknown {
		op.Route.State = ResourceRemoved
		if op.Tunnel.State == ResourceKept {
			op.Route.State = ResourceKept
		}
	}
	return s.writeCloudflareOperation(op)
}

// CancelCloudflare stops automatic setup. Before the network change, it
// stops the job, which removes what it created. While the change waits
// for confirmation, it cancels the change, which rolls back.
func (s *Supervisor) CancelCloudflare(id string) error {
	op, err := s.readCloudflareOperation()
	if err != nil {
		return err
	}
	if op == nil || op.ID != id {
		return ErrNoCloudflareOperation
	}
	switch op.Phase {
	case CloudflareProvisioning:
		s.cloudflareMu.Lock()
		cancel, running := s.cfCancel, s.cfCancelID
		s.cloudflareMu.Unlock()
		if cancel == nil || running != id {
			return ErrNotReady
		}
		cancel()
		return nil
	case CloudflareApplying:
		record, err := s.readTransaction()
		if err != nil {
			return err
		}
		if record == nil || record.View.ID != op.TransactionID {
			return ErrNotReady
		}
		return s.CancelNetwork(record.View.ID)
	}
	return ErrNotReady
}

// CleanupCloudflare removes the resources of an operation that needs
// cleanup, with a new authorization that includes its domain.
func (s *Supervisor) CleanupCloudflare(origin Origin, id, authorizationID string) (state.Job, error) {
	op, err := s.readCloudflareOperation()
	if err != nil {
		return state.Job{}, err
	}
	if op == nil || op.ID != id {
		return state.Job{}, ErrNoCloudflareOperation
	}
	if op.Phase != CloudflareCleanupRequired {
		return state.Job{}, ErrNotReady
	}
	authorization, err := s.authorization(authorizationID)
	if err != nil {
		return state.Job{}, err
	}
	if !slices.ContainsFunc(authorization.Zones, func(zone CloudflareZone) bool { return zone.ID == op.ZoneID && zone.Usable }) {
		return state.Job{}, &CloudflareError{Code: "zone_unavailable", Message: "The API token must include " + op.ZoneName + " and Cloudflare Tunnel permission for its account."}
	}
	if authorization, err = s.takeAuthorization(authorizationID); err != nil {
		return state.Job{}, err
	}
	job, err := s.jobs.Start(jobs.Request{Kind: JobCloudflareCleanup, Requester: origin.Requester, Actor: origin.Actor}, func(ctx context.Context, report *jobs.Reporter) error {
		op, err := s.readCloudflareOperation()
		if err != nil || op == nil || op.ID != id || op.Phase != CloudflareCleanupRequired {
			return &jobs.CodedError{Code: "cloudflare_operation_changed", Message: "The setup changed while this request waited", Err: err}
		}
		report.Phase("cloudflare-cleanup", 10)
		cleanupCtx, cancel := context.WithTimeout(ctx, cloudflareCleanupTimeout)
		defer cancel()
		s.cleanupCloudflare(cleanupCtx, op, authorization.credential, "", "")
		if op.Phase == CloudflareCleanupRequired {
			return &jobs.CodedError{Code: "cloudflare_" + op.CleanupCode, Message: "Some Cloudflare resources could not be removed"}
		}
		return nil
	})
	if err != nil {
		s.restoreAuthorization(authorization)
	}
	return job, err
}

// DismissCloudflare ends an operation that needs cleanup after an Owner
// removed its resources in Cloudflare or chose to keep them.
func (s *Supervisor) DismissCloudflare(id string) error {
	op, err := s.readCloudflareOperation()
	if err != nil {
		return err
	}
	if op == nil || op.ID != id {
		return ErrNoCloudflareOperation
	}
	if op.Phase != CloudflareCleanupRequired {
		return ErrNotReady
	}
	return s.finishCloudflare(op, CloudflareDismissed)
}

// RecoverCloudflare resolves an operation that a Supervisor restart
// interrupted. It runs after RecoverNetwork. The credential did not
// survive, so resources that may exist wait for a new authorization.
func (s *Supervisor) RecoverCloudflare() error {
	op, err := s.readCloudflareOperation()
	if err != nil || op == nil {
		return err
	}
	switch op.Phase {
	case CloudflareProvisioning, CloudflareCleaning:
		s.cleanupCloudflare(context.Background(), op, nil, "interrupted", "The Supervisor stopped during automatic setup.")
	case CloudflareApplying:
		record, err := s.readTransaction()
		if err != nil {
			return err
		}
		if record != nil && record.View.ID == op.TransactionID {
			// The change resumes, or its recovery settles the operation.
			return nil
		}
		var last NetworkTransaction
		if err := s.store.NetworkResult(&last); err == nil && last.ID == op.TransactionID && last.Phase == PhaseCommitted {
			return s.finishCloudflare(op, CloudflareCommitted)
		}
		s.cleanupCloudflare(context.Background(), op, nil, "interrupted", "The Supervisor stopped during automatic setup.")
	}
	return nil
}
