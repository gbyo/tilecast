package supervisortest

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/tilecast/tilecast/apps/supervisor/internal/cloudflare"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

// CloudflareToken is what the fake API knows about one API token.
type CloudflareToken struct {
	// Account is set for an account-owned token, which verifies only at
	// its account.
	Account string
	// NoTunnel refuses tunnel requests; NoDNSWrite refuses record writes;
	// NoRules refuses ruleset requests.
	NoTunnel, NoDNSWrite, NoRules bool
	// Revoked refuses every request, as a deleted or expired token.
	Revoked bool
	Expires *time.Time
}

// CloudflareFailure is an answer the fake gives instead of the real one.
type CloudflareFailure struct {
	Status int
	Code   int
	// Times limits how often it is given; 0 means always.
	Times int
	// Apply makes the request take effect before the failure is returned,
	// as a response lost after the API processed it.
	Apply bool
}

// Cloudflare is an in-memory Cloudflare API on a loopback server.
type Cloudflare struct {
	mu      sync.Mutex
	server  *httptest.Server
	Tokens  map[string]*CloudflareToken
	Zones   []cloudflare.Zone
	Records map[string][]cloudflare.DNSRecord // by zone ID
	Tunnels map[string]*FakeTunnel            // by account ID
	// Entrypoints are the http_config_settings rulesets by zone ID.
	Entrypoints map[string]*cloudflare.Ruleset
	// Failures by operation: zones, verify-user, verify-account,
	// list-tunnels, create-tunnel, put-config, token, delete-tunnel,
	// delete-connections, list-records, create-record, delete-record,
	// entrypoint, create-ruleset, add-rule, delete-rule.
	Failures map[string]*CloudflareFailure
	// Blocks hold an operation until the channel is closed.
	Blocks map[string]chan struct{}
	Calls  []string
}

// FakeTunnel is a tunnel and its configuration.
type FakeTunnel struct {
	cloudflare.Tunnel
	Account string
	Secret  []byte
	Ingress []cloudflare.IngressRule
	Deleted bool
}

// The fake's account and zones.
const (
	CloudflareAccount = "0123456789abcdef0123456789abcdef"
	CloudflareZone    = "a1b2c3d4e5f60718293a4b5c6d7e8f90"
	OtherZone         = "f0e1d2c3b4a5968778695a4b3c2d1e0f"
	// CloudflareTokenValue is a user token with every permission.
	CloudflareTokenValue = "cf-user-token-0123456789abcdefghijklmnopqrstuv"
)

// NewCloudflare starts the fake with one account, two zones, and a user
// token with every permission.
func NewCloudflare(t testing.TB) *Cloudflare {
	t.Helper()
	fake := &Cloudflare{
		Tokens: map[string]*CloudflareToken{CloudflareTokenValue: {}},
		Zones: []cloudflare.Zone{
			{ID: CloudflareZone, Name: "example.org", Status: "active", Account: cloudflare.Account{ID: CloudflareAccount, Name: "Springfield Library"}},
			{ID: OtherZone, Name: "example.net", Status: "active", Account: cloudflare.Account{ID: CloudflareAccount, Name: "Springfield Library"}},
		},
		Records:     map[string][]cloudflare.DNSRecord{},
		Tunnels:     map[string]*FakeTunnel{},
		Entrypoints: map[string]*cloudflare.Ruleset{},
		Failures:    map[string]*CloudflareFailure{},
		Blocks:      map[string]chan struct{}{},
	}
	fake.server = httptest.NewServer(http.HandlerFunc(fake.serve))
	t.Cleanup(fake.server.Close)
	return fake
}

// Client returns the client factory for SetCloudflareClient.
func (c *Cloudflare) Client() func(cloudflare.Credential) supervisor.CloudflareAPI {
	return func(credential cloudflare.Credential) supervisor.CloudflareAPI {
		client, err := cloudflare.NewLoopback(c.server.URL, credential)
		if err != nil {
			panic(err)
		}
		return client
	}
}

// Fail sets the answer of an operation.
func (c *Cloudflare) Fail(operation string, failure CloudflareFailure) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.Failures[operation] = &failure
}

// Block holds an operation until the returned function is called.
func (c *Cloudflare) Block(operation string) func() {
	c.mu.Lock()
	defer c.mu.Unlock()
	channel := make(chan struct{})
	c.Blocks[operation] = channel
	var once sync.Once
	return func() { once.Do(func() { close(channel) }) }
}

// Lock runs a function with the fake's state locked.
func (c *Cloudflare) Lock(inspect func()) {
	c.mu.Lock()
	defer c.mu.Unlock()
	inspect()
}

// LiveTunnels are the tunnels that are not deleted.
func (c *Cloudflare) LiveTunnels() []FakeTunnel {
	c.mu.Lock()
	defer c.mu.Unlock()
	var live []FakeTunnel
	for _, tunnel := range c.Tunnels {
		if !tunnel.Deleted {
			live = append(live, *tunnel)
		}
	}
	return live
}

// RecordsOf returns a copy of a zone's records.
func (c *Cloudflare) RecordsOf(zone string) []cloudflare.DNSRecord {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]cloudflare.DNSRecord(nil), c.Records[zone]...)
}

// CallsSeen returns the operations the fake answered.
func (c *Cloudflare) CallsSeen() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]string(nil), c.Calls...)
}

var (
	routeVerifyAccount = regexp.MustCompile(`^/accounts/([0-9a-f]{32})/tokens/verify$`)
	routeTunnels       = regexp.MustCompile(`^/accounts/([0-9a-f]{32})/cfd_tunnel$`)
	routeTunnel        = regexp.MustCompile(`^/accounts/([0-9a-f]{32})/cfd_tunnel/([0-9a-f-]{36})(/configurations|/token|/connections)?$`)
	routeRecords       = regexp.MustCompile(`^/zones/([0-9a-f]{32})/dns_records(?:/([0-9a-f]{32}))?$`)
	routeEntrypoint    = regexp.MustCompile(`^/zones/([0-9a-f]{32})/rulesets/phases/http_config_settings/entrypoint$`)
	routeRulesets      = regexp.MustCompile(`^/zones/([0-9a-f]{32})/rulesets$`)
	routeRules         = regexp.MustCompile(`^/zones/([0-9a-f]{32})/rulesets/([0-9a-f]{32})/rules(?:/([0-9a-f]{32}))?$`)
)

func writeCF(w http.ResponseWriter, status int, result any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "errors": []any{}, "messages": []any{}, "result": result})
}

func refuse(w http.ResponseWriter, status, code int, message string) {
	w.Header().Set("Content-Type", "application/json")
	if status == http.StatusTooManyRequests {
		w.Header().Set("Retry-After", "1")
	}
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"success": false, "errors": []any{map[string]any{"code": code, "message": message}}, "result": nil})
}

func hexID() string {
	raw := make([]byte, 16)
	_, _ = rand.Read(raw)
	return hex.EncodeToString(raw)
}

// operation names a request for Failures and Blocks.
func operation(r *http.Request) string {
	path := r.URL.Path
	switch {
	case path == "/zones":
		return "zones"
	case path == "/user/tokens/verify":
		return "verify-user"
	case routeVerifyAccount.MatchString(path):
		return "verify-account"
	case routeTunnels.MatchString(path):
		if r.Method == http.MethodPost {
			return "create-tunnel"
		}
		return "list-tunnels"
	case routeTunnel.MatchString(path):
		match := routeTunnel.FindStringSubmatch(path)
		switch {
		case match[3] == "/configurations":
			return "put-config"
		case match[3] == "/token":
			return "token"
		case match[3] == "/connections":
			return "delete-connections"
		case r.Method == http.MethodDelete:
			return "delete-tunnel"
		}
		return "get-tunnel"
	case routeRecords.MatchString(path):
		match := routeRecords.FindStringSubmatch(path)
		switch {
		case r.Method == http.MethodPost:
			return "create-record"
		case r.Method == http.MethodDelete:
			return "delete-record"
		case match[2] != "":
			return "get-record"
		}
		return "list-records"
	case routeEntrypoint.MatchString(path):
		return "entrypoint"
	case routeRulesets.MatchString(path):
		return "create-ruleset"
	case routeRules.MatchString(path):
		if r.Method == http.MethodDelete {
			return "delete-rule"
		}
		return "add-rule"
	}
	return "unknown"
}

func (c *Cloudflare) serve(w http.ResponseWriter, r *http.Request) {
	name := operation(r)
	c.mu.Lock()
	block := c.Blocks[name]
	c.mu.Unlock()
	if block != nil {
		select {
		case <-block:
		case <-r.Context().Done():
			return
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.Calls = append(c.Calls, name)
	value, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	token := c.Tokens[value]
	if token == nil || token.Revoked {
		refuse(w, http.StatusBadRequest, 1000, "Invalid API Token")
		return
	}
	failure := c.Failures[name]
	if failure != nil {
		if failure.Times > 0 {
			failure.Times--
			if failure.Times == 0 {
				delete(c.Failures, name)
			}
		}
		if !failure.Apply {
			refuse(w, failure.Status, failure.Code, "the fake refused "+name)
			return
		}
		c.handle(httptest.NewRecorder(), r, name, token)
		refuse(w, failure.Status, failure.Code, "the fake refused "+name)
		return
	}
	c.handle(w, r, name, token)
}

func (c *Cloudflare) handle(w http.ResponseWriter, r *http.Request, name string, token *CloudflareToken) {
	path := r.URL.Path
	var body map[string]any
	if r.Body != nil {
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &body)
		r.Body = io.NopCloser(strings.NewReader(string(raw)))
	}
	switch {
	case (token.NoTunnel && strings.Contains(path, "/cfd_tunnel")) ||
		(token.NoDNSWrite && (name == "create-record" || name == "delete-record")) ||
		(token.NoRules && strings.Contains(path, "/rulesets")):
		refuse(w, http.StatusForbidden, 10000, "Authentication error")
		return
	}
	status := map[string]any{"id": hexID(), "status": "active"}
	if token.Expires != nil {
		status["expires_on"] = token.Expires.UTC().Format(time.RFC3339)
	}
	switch name {
	case "zones":
		var zones []cloudflare.Zone
		for _, zone := range c.Zones {
			if token.Account == "" || token.Account == zone.Account.ID {
				zones = append(zones, zone)
			}
		}
		writeCF(w, 200, zones)
	case "verify-user":
		if token.Account != "" {
			refuse(w, http.StatusUnauthorized, 1000, "Invalid API Token")
			return
		}
		writeCF(w, 200, status)
	case "verify-account":
		if routeVerifyAccount.FindStringSubmatch(path)[1] != token.Account {
			refuse(w, http.StatusUnauthorized, 1000, "Invalid API Token")
			return
		}
		writeCF(w, 200, status)
	case "list-tunnels":
		account := routeTunnels.FindStringSubmatch(path)[1]
		var tunnels []cloudflare.Tunnel
		for _, tunnel := range c.Tunnels {
			if tunnel.Account == account && !tunnel.Deleted && tunnel.Name == r.URL.Query().Get("name") {
				tunnels = append(tunnels, tunnel.Tunnel)
			}
		}
		writeCF(w, 200, tunnels)
	case "create-tunnel":
		account := routeTunnels.FindStringSubmatch(path)[1]
		secret := make([]byte, 32)
		_, _ = rand.Read(secret)
		tunnel := &FakeTunnel{Tunnel: cloudflare.Tunnel{ID: uuid.NewString(), Name: fmt.Sprint(body["name"]), Status: cloudflare.TunnelInactive, RemoteConfig: body["config_src"] == "cloudflare"}, Account: account, Secret: secret}
		c.Tunnels[tunnel.ID] = tunnel
		writeCF(w, 200, tunnel.Tunnel)
	case "get-tunnel", "put-config", "token", "delete-connections", "delete-tunnel":
		match := routeTunnel.FindStringSubmatch(path)
		tunnel := c.Tunnels[match[2]]
		if tunnel == nil || tunnel.Account != match[1] || (tunnel.Deleted && name != "get-tunnel") {
			refuse(w, http.StatusNotFound, 1003, "tunnel not found")
			return
		}
		switch name {
		case "get-tunnel":
			view := tunnel.Tunnel
			if tunnel.Deleted {
				now := time.Now()
				view.DeletedAt = &now
			}
			writeCF(w, 200, view)
		case "put-config":
			var request struct {
				Config struct {
					Ingress []cloudflare.IngressRule `json:"ingress"`
				} `json:"config"`
			}
			raw, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(raw, &request)
			tunnel.Ingress = request.Config.Ingress
			writeCF(w, 200, map[string]any{"tunnel_id": tunnel.ID})
		case "token":
			raw, _ := json.Marshal(map[string]string{"a": tunnel.Account, "t": tunnel.ID, "s": base64.StdEncoding.EncodeToString(tunnel.Secret)})
			writeCF(w, 200, base64.StdEncoding.EncodeToString(raw))
		case "delete-connections":
			tunnel.Connections = nil
			writeCF(w, 200, nil)
		case "delete-tunnel":
			if len(tunnel.Connections) > 0 {
				refuse(w, http.StatusBadRequest, 1022, "the tunnel has active connections")
				return
			}
			tunnel.Deleted = true
			writeCF(w, 200, tunnel.Tunnel)
		}
	case "list-records", "get-record", "create-record", "delete-record":
		match := routeRecords.FindStringSubmatch(path)
		zone := match[1]
		records := c.Records[zone]
		switch name {
		case "list-records":
			var matching []cloudflare.DNSRecord
			for _, record := range records {
				if strings.EqualFold(record.Name, r.URL.Query().Get("name.exact")) {
					matching = append(matching, record)
				}
			}
			writeCF(w, 200, matching)
		case "get-record", "delete-record":
			for i, record := range records {
				if record.ID == match[2] {
					if name == "delete-record" {
						c.Records[zone] = append(records[:i:i], records[i+1:]...)
						writeCF(w, 200, map[string]string{"id": record.ID})
					} else {
						writeCF(w, 200, record)
					}
					return
				}
			}
			refuse(w, http.StatusNotFound, 81044, "record not found")
		case "create-record":
			var record cloudflare.DNSRecord
			raw, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(raw, &record)
			for _, existing := range records {
				if strings.EqualFold(existing.Name, record.Name) {
					refuse(w, http.StatusBadRequest, 81053, "An A, AAAA, or CNAME record with that host already exists.")
					return
				}
			}
			record.ID = hexID()
			c.Records[zone] = append(records, record)
			writeCF(w, 200, record)
		}
	case "entrypoint":
		ruleset := c.Entrypoints[routeEntrypoint.FindStringSubmatch(path)[1]]
		if ruleset == nil {
			refuse(w, http.StatusNotFound, 10003, "could not find entrypoint ruleset")
			return
		}
		writeCF(w, 200, ruleset)
	case "create-ruleset":
		zone := routeRulesets.FindStringSubmatch(path)[1]
		var request struct {
			Rules []cloudflare.Rule `json:"rules"`
		}
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &request)
		ruleset := &cloudflare.Ruleset{ID: hexID(), Phase: cloudflare.PhaseConfigSettings, Kind: "zone"}
		for _, rule := range request.Rules {
			rule.ID = hexID()
			ruleset.Rules = append(ruleset.Rules, rule)
		}
		c.Entrypoints[zone] = ruleset
		writeCF(w, 200, ruleset)
	case "add-rule", "delete-rule":
		match := routeRules.FindStringSubmatch(path)
		ruleset := c.Entrypoints[match[1]]
		if ruleset == nil || ruleset.ID != match[2] {
			refuse(w, http.StatusNotFound, 10003, "ruleset not found")
			return
		}
		if name == "delete-rule" {
			for i, rule := range ruleset.Rules {
				if rule.ID == match[3] {
					ruleset.Rules = append(ruleset.Rules[:i:i], ruleset.Rules[i+1:]...)
					writeCF(w, 200, ruleset)
					return
				}
			}
			refuse(w, http.StatusNotFound, 10003, "rule not found")
			return
		}
		if r.URL.Query().Get("dry_run") == "true" {
			writeCF(w, 200, nil)
			return
		}
		var rule cloudflare.Rule
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &rule)
		rule.ID = hexID()
		ruleset.Rules = append(ruleset.Rules, rule)
		writeCF(w, 200, ruleset)
	default:
		refuse(w, http.StatusNotFound, 7003, "No route for the URI")
	}
}

// Connect marks a tunnel as connected, as a running connector does.
func (c *Cloudflare) Connect(id string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if tunnel := c.Tunnels[id]; tunnel != nil {
		tunnel.Status = cloudflare.TunnelHealthy
		tunnel.Connections = []cloudflare.TunnelConnection{{ColoName: "ord"}}
	}
}
