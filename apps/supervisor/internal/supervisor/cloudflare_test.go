package supervisor_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/cloudflare"
	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor/supervisortest"
)

const publicOrigin = "https://signage.example.org"

func cloudflareFixture(t *testing.T) (*supervisortest.Fixture, *supervisortest.Cloudflare) {
	t.Helper()
	fixture := supervisortest.New(t)
	running(t, fixture)
	fake := supervisortest.NewCloudflare(t)
	fixture.Supervisor.SetCloudflareClient(fake.Client())
	fixture.Prober.Set(publicOrigin, supervisor.IdentityResult{Status: 200, Product: "tilecast", InstallationID: supervisortest.InstallationID}, nil)
	return fixture, fake
}

func authorize(t *testing.T, fixture *supervisortest.Fixture, token string) supervisor.CloudflareAuthorization {
	t.Helper()
	authorization, err := fixture.Supervisor.AuthorizeCloudflare(context.Background(), token, supervisor.AuthorizedInStudio)
	if err != nil {
		t.Fatal(err)
	}
	return authorization
}

func setupRequest(t *testing.T, fixture *supervisortest.Fixture, authorization supervisor.CloudflareAuthorization) supervisor.CloudflareRequest {
	t.Helper()
	return supervisor.CloudflareRequest{
		AuthorizationID: authorization.ID, ZoneID: supervisortest.CloudflareZone, Label: "signage",
		Revision: revision(t, fixture), Displays: supervisor.DisplaysLocal,
		Local: deployment.LocalAccess{Enabled: true, Address: "192.168.1.10", Port: 8080},
	}
}

func cloudflareStatus(t *testing.T, fixture *supervisortest.Fixture) *supervisor.CloudflareStatus {
	t.Helper()
	view, err := fixture.Supervisor.Network(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return view.Cloudflare
}

func waitOperation(t *testing.T, fixture *supervisortest.Fixture, ready func(*supervisor.CloudflareOperation) bool) supervisor.CloudflareOperation {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if status := cloudflareStatus(t, fixture); status != nil && status.Operation != nil && ready(status.Operation) {
			return *status.Operation
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("the operation did not reach the expected state")
	return supervisor.CloudflareOperation{}
}

func result(t *testing.T, fixture *supervisortest.Fixture) supervisor.CloudflareOperation {
	t.Helper()
	status := cloudflareStatus(t, fixture)
	if status == nil || status.Result == nil {
		t.Fatal("no Cloudflare result")
	}
	if status.Operation != nil {
		t.Fatalf("the operation record survived: %+v", status.Operation)
	}
	return *status.Result
}

func TestCloudflareProvisioningCommitsAfterConfirmation(t *testing.T) {
	fixture, fake := cloudflareFixture(t)
	authorization := authorize(t, fixture, supervisortest.CloudflareTokenValue)
	if authorization.Kind != "user" || len(authorization.Zones) != 2 || !authorization.Zones[0].Usable {
		t.Fatalf("authorization = %+v", authorization)
	}
	available, err := fixture.Supervisor.CheckCloudflareHostname(context.Background(), authorization.ID, supervisortest.CloudflareZone, "Signage")
	if err != nil || !available.Available || available.Hostname != "signage.example.org" {
		t.Fatalf("hostname = %+v, %v", available, err)
	}
	request := setupRequest(t, fixture, authorization)
	plan, err := fixture.Supervisor.PlanCloudflare(context.Background(), request)
	if err != nil {
		t.Fatal(err)
	}
	if !plan.Ready || !plan.Network.RequiresConfirmation || plan.Network.StudioOrigin != publicOrigin || plan.Network.Network.Remote.TunnelID != "" {
		t.Fatalf("plan = %+v", plan)
	}
	kinds := []string{}
	for _, resource := range plan.Resources {
		kinds = append(kinds, resource.Kind+"="+resource.State)
	}
	if strings.Join(kinds, ",") != "tunnel=planned,tunnel-route=planned,dns-record=planned" {
		t.Fatalf("resources = %v", kinds)
	}
	// Planning never resolves the name before its record exists.
	if slices.Contains(fixture.Prober.LookupHosts, "signage.example.org") {
		t.Fatal("the plan looked up the public name")
	}
	if len(fake.LiveTunnels()) != 0 {
		t.Fatal("the plan created a tunnel")
	}

	job, err := fixture.Supervisor.ProvisionCloudflare(supervisor.Local("test"), request)
	if err != nil {
		t.Fatal(err)
	}
	// One authorization starts one setup.
	if _, err := fixture.Supervisor.ProvisionCloudflare(supervisor.Local("test"), request); !errors.Is(err, supervisor.ErrCloudflareAuthorization) {
		t.Fatalf("duplicate = %v", err)
	}
	pending := waitPhase(t, fixture, supervisor.PhaseAwaitingConfirmation)
	if pending.CandidateOrigin != publicOrigin {
		t.Fatalf("pending = %+v", pending)
	}
	tunnels := fake.LiveTunnels()
	if len(tunnels) != 1 || !tunnels[0].RemoteConfig || !strings.HasPrefix(tunnels[0].Name, "tilecast-signage-example-org-") {
		t.Fatalf("tunnels = %+v", tunnels)
	}
	tunnel := tunnels[0]
	if len(tunnel.Ingress) != 2 || tunnel.Ingress[0].Hostname != "signage.example.org" || tunnel.Ingress[0].Service != "http://server:8080" ||
		tunnel.Ingress[1].Hostname != "" || tunnel.Ingress[1].Service != "http_status:404" {
		t.Fatalf("ingress = %+v", tunnel.Ingress)
	}
	records := fake.RecordsOf(supervisortest.CloudflareZone)
	if len(records) != 1 || records[0].Type != "CNAME" || !records[0].Proxied || records[0].Content != tunnel.ID+".cfargotunnel.com" ||
		!strings.HasPrefix(records[0].Comment, "Tilecast remote access ") {
		t.Fatalf("records = %+v", records)
	}
	op := waitOperation(t, fixture, func(op *supervisor.CloudflareOperation) bool { return op.Phase == supervisor.CloudflareApplying })
	if op.TransactionID != pending.ID || op.Tunnel.ID != tunnel.ID || op.DNS.ID != records[0].ID {
		t.Fatalf("operation = %+v", op)
	}
	if err := fixture.Supervisor.ConfirmNetwork(pending.ID, publicOrigin); err != nil {
		t.Fatal(err)
	}
	if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobSucceeded || finished.Kind != supervisor.JobCloudflareProvision {
		t.Fatalf("job = %+v %+v", finished.Status, finished.Error)
	}
	done := result(t, fixture)
	if done.Phase != supervisor.CloudflareCommitted || done.Tunnel.State != supervisor.ResourceCreated || done.DNS.State != supervisor.ResourceCreated {
		t.Fatalf("result = %+v", done)
	}
	current, _ := fixture.Store.Desired()
	remote := current.Desired.Network.Remote
	if remote.Mode != deployment.RemoteCloudflareTunnel || remote.TunnelID != tunnel.ID || !remote.TokenSet || !current.Desired.Network.Local.Enabled {
		t.Fatalf("network = %+v", current.Desired.Network)
	}
	connector, err := fixture.Secrets.Read(secrets.TunnelToken)
	if id, parseErr := supervisor.ParseTunnelToken(string(connector)); err != nil || parseErr != nil || id != tunnel.ID {
		t.Fatalf("connector token for %q: %v %v", id, err, parseErr)
	}
	// The API token is gone from memory and was never stored.
	if status := cloudflareStatus(t, fixture); status.Authorization != nil {
		t.Fatal("the authorization outlived the setup")
	}
	if _, err := fixture.Supervisor.CurrentCloudflareAuthorization(); !errors.Is(err, supervisor.ErrCloudflareAuthorization) {
		t.Fatal(err)
	}
	assertNoToken(t, fixture, supervisortest.CloudflareTokenValue)
	for _, name := range []string{secrets.TunnelToken, secrets.NetworkTransaction} {
		if raw, _ := fixture.Secrets.Read(name); strings.Contains(string(raw), supervisortest.CloudflareTokenValue) {
			t.Fatalf("%s holds the API token", name)
		}
	}
}

func TestCloudflareAuthorizationRefusals(t *testing.T) {
	fixture, fake := cloudflareFixture(t)
	refusal := func(token, code string) {
		t.Helper()
		_, err := fixture.Supervisor.AuthorizeCloudflare(context.Background(), token, supervisor.AuthorizedInStudio)
		var known *supervisor.CloudflareError
		if !errors.As(err, &known) || known.Code != code {
			t.Fatalf("authorize: %v, want %s", err, code)
		}
		if strings.Contains(err.Error(), token) {
			t.Fatal("the refusal repeats the token")
		}
	}
	refusal("short", "token_format")
	refusal("unknown-token-0123456789abcdefghijklmnopqrstuvwxyz", "token_invalid")
	fake.Tokens["revoked-token-0123456789abcdefghijklmnopqrstuvwx"] = &supervisortest.CloudflareToken{Revoked: true}
	refusal("revoked-token-0123456789abcdefghijklmnopqrstuvwx", "token_invalid")
	fake.Tokens["no-zone-token-0123456789abcdefghijklmnopqrstuvwx"] = &supervisortest.CloudflareToken{Account: "ffffffffffffffffffffffffffffffff"}
	refusal("no-zone-token-0123456789abcdefghijklmnopqrstuvwx", "no_zones")

	// An account token verifies at its account.
	fake.Tokens["account-token-0123456789abcdefghijklmnopqrstuvwx"] = &supervisortest.CloudflareToken{Account: supervisortest.CloudflareAccount}
	if authorization := authorize(t, fixture, "account-token-0123456789abcdefghijklmnopqrstuvwx"); authorization.Kind != "account" {
		t.Fatalf("kind = %s", authorization.Kind)
	}
	// Without tunnel permission the domains are listed but not usable.
	fake.Tokens["dns-only-token-0123456789abcdefghijklmnopqrstuvw"] = &supervisortest.CloudflareToken{NoTunnel: true}
	limited := authorize(t, fixture, "dns-only-token-0123456789abcdefghijklmnopqrstuvw")
	if limited.Zones[0].Usable || limited.Zones[0].Reason != "tunnel_permission" {
		t.Fatalf("zones = %+v", limited.Zones)
	}
	_, err := fixture.Supervisor.PlanCloudflare(context.Background(), setupRequest(t, fixture, limited))
	var known *supervisor.CloudflareError
	if !errors.As(err, &known) || known.Code != "permission_tunnel" {
		t.Fatalf("plan = %v", err)
	}
	// A later authorization replaces the earlier one.
	if _, err := fixture.Supervisor.CheckCloudflareHostname(context.Background(), "old", supervisortest.CloudflareZone, "signage"); !errors.Is(err, supervisor.ErrCloudflareAuthorization) {
		t.Fatalf("unknown authorization = %v", err)
	}
}

func TestCloudflareNeverReplacesAnExistingRecord(t *testing.T) {
	fixture, fake := cloudflareFixture(t)
	fake.Lock(func() {
		fake.Records[supervisortest.CloudflareZone] = []cloudflare.DNSRecord{{ID: strings.Repeat("e", 32), Name: "signage.example.org", Type: "A", Content: "203.0.113.5"}}
	})
	authorization := authorize(t, fixture, supervisortest.CloudflareTokenValue)
	available, err := fixture.Supervisor.CheckCloudflareHostname(context.Background(), authorization.ID, supervisortest.CloudflareZone, "signage")
	if err != nil || available.Available || available.Code != "dns_record_exists" || !slices.Equal(available.RecordTypes, []string{"A"}) {
		t.Fatalf("hostname = %+v, %v", available, err)
	}
	request := setupRequest(t, fixture, authorization)
	plan, err := fixture.Supervisor.PlanCloudflare(context.Background(), request)
	if err != nil || plan.Ready {
		t.Fatalf("plan = %+v, %v", plan, err)
	}
	// A record that appears after the plan is found before anything is
	// created.
	job, err := fixture.Supervisor.ProvisionCloudflare(supervisor.Local("test"), request)
	if err != nil {
		t.Fatal(err)
	}
	if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobFailed || finished.Error.Code != "cloudflare_dns_record_exists" {
		t.Fatalf("job = %+v %+v", finished.Status, finished.Error)
	}
	if len(fake.LiveTunnels()) != 0 || len(fake.RecordsOf(supervisortest.CloudflareZone)) != 1 {
		t.Fatal("setup changed Cloudflare")
	}
	if done := result(t, fixture); done.Phase != supervisor.CloudflareFailed {
		t.Fatalf("result = %+v", done)
	}
}

func TestCloudflareRollbackRemovesOnlyItsResources(t *testing.T) {
	fixture, fake := cloudflareFixture(t)
	unrelated := cloudflare.DNSRecord{ID: strings.Repeat("f", 32), Name: "www.example.org", Type: "A", Content: "203.0.113.9"}
	fake.Lock(func() {
		fake.Records[supervisortest.CloudflareZone] = []cloudflare.DNSRecord{unrelated}
		fake.Tunnels["11111111-2222-4333-8444-555555555555"] = &supervisortest.FakeTunnel{Tunnel: cloudflare.Tunnel{ID: "11111111-2222-4333-8444-555555555555", Name: "office"}, Account: supervisortest.CloudflareAccount}
		fake.Entrypoints[supervisortest.CloudflareZone] = &cloudflare.Ruleset{ID: strings.Repeat("9", 32), Rules: []cloudflare.Rule{{ID: strings.Repeat("8", 32), Ref: "theirs", Action: "set_config", Expression: "true"}}}
	})
	// The public route answers with a Cloudflare error, so the change
	// rolls back.
	fixture.Prober.Set(publicOrigin, supervisor.IdentityResult{Status: 530, Server: "cloudflare"}, nil)
	request := setupRequest(t, fixture, authorize(t, fixture, supervisortest.CloudflareTokenValue))
	request.Compatibility = true
	job, err := fixture.Supervisor.ProvisionCloudflare(supervisor.Local("test"), request)
	if err != nil {
		t.Fatal(err)
	}
	if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobFailed || finished.Error.Code != "tunnel_no_route" {
		t.Fatalf("job = %+v %+v", finished.Status, finished.Error)
	}
	done := result(t, fixture)
	if done.Phase != supervisor.CloudflareRolledBack || done.Tunnel.State != supervisor.ResourceRemoved || done.DNS.State != supervisor.ResourceRemoved ||
		done.Route.State != supervisor.ResourceRemoved || done.Rule == nil || done.Rule.State != supervisor.ResourceRemoved || done.Code != "tunnel_no_route" {
		t.Fatalf("result = %+v", done)
	}
	if live := fake.LiveTunnels(); len(live) != 1 || live[0].Name != "office" {
		t.Fatalf("tunnels = %+v", live)
	}
	if records := fake.RecordsOf(supervisortest.CloudflareZone); len(records) != 1 || records[0].ID != unrelated.ID {
		t.Fatalf("records = %+v", records)
	}
	fake.Lock(func() {
		rules := fake.Entrypoints[supervisortest.CloudflareZone].Rules
		if len(rules) != 1 || rules[0].Ref != "theirs" {
			t.Fatalf("rules = %+v", rules)
		}
	})
	if current, _ := fixture.Store.Desired(); current.Desired.Network.Remote.Mode != deployment.RemoteNone {
		t.Fatal("the previous network settings were not restored")
	}
}

func TestCloudflareCompatibilityRuleIsOneRuleScopedToFrames(t *testing.T) {
	fixture, fake := cloudflareFixture(t)
	request := setupRequest(t, fixture, authorize(t, fixture, supervisortest.CloudflareTokenValue))
	request.Compatibility = true
	plan, err := fixture.Supervisor.PlanCloudflare(context.Background(), request)
	if err != nil || len(plan.Resources) != 4 {
		t.Fatalf("plan = %+v, %v", plan, err)
	}
	job, err := fixture.Supervisor.ProvisionCloudflare(supervisor.Local("test"), request)
	if err != nil {
		t.Fatal(err)
	}
	pending := waitPhase(t, fixture, supervisor.PhaseAwaitingConfirmation)
	fake.Lock(func() {
		ruleset := fake.Entrypoints[supervisortest.CloudflareZone]
		if ruleset == nil || len(ruleset.Rules) != 1 {
			t.Fatalf("ruleset = %+v", ruleset)
		}
		rule := ruleset.Rules[0]
		if rule.Action != "set_config" || rule.ActionParameters["rocket_loader"] != false || rule.ActionParameters["disable_rum"] != true ||
			!strings.Contains(rule.Expression, `http.host eq "signage.example.org"`) || !strings.Contains(rule.Expression, "/api/v1/player/packages/") {
			t.Fatalf("rule = %+v", rule)
		}
		for _, key := range []string{"security_level", "bic", "waf", "ssl"} {
			if _, ok := rule.ActionParameters[key]; ok {
				t.Fatalf("the rule changes %s", key)
			}
		}
	})
	_ = fixture.Supervisor.ConfirmNetwork(pending.ID, publicOrigin)
	if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobSucceeded {
		t.Fatalf("job = %+v", finished.Error)
	}
	if done := result(t, fixture); done.Rule == nil || done.Rule.State != supervisor.ResourceCreated {
		t.Fatalf("result = %+v", done)
	}
}

func TestCloudflareCompatibilityRuleIsOptional(t *testing.T) {
	fixture, fake := cloudflareFixture(t)
	fake.Lock(func() {
		fake.Entrypoints[supervisortest.CloudflareZone] = &cloudflare.Ruleset{ID: strings.Repeat("9", 32)}
	})
	fake.Fail("add-rule", supervisortest.CloudflareFailure{Status: 400, Code: 20080})
	request := setupRequest(t, fixture, authorize(t, fixture, supervisortest.CloudflareTokenValue))
	request.Compatibility = true
	plan, err := fixture.Supervisor.PlanCloudflare(context.Background(), request)
	if err != nil || !plan.Ready {
		t.Fatalf("plan = %+v, %v", plan, err)
	}
	if check := plan.Checks[len(plan.Checks)-1]; check.Status != "warn" || check.Code != "compatibility_quota" {
		t.Fatalf("check = %+v", check)
	}
	job, err := fixture.Supervisor.ProvisionCloudflare(supervisor.Local("test"), request)
	if err != nil {
		t.Fatal(err)
	}
	pending := waitPhase(t, fixture, supervisor.PhaseAwaitingConfirmation)
	_ = fixture.Supervisor.ConfirmNetwork(pending.ID, publicOrigin)
	if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobSucceeded {
		t.Fatalf("job = %+v", finished.Error)
	}
	done := result(t, fixture)
	if done.Rule == nil || done.Rule.State != supervisor.ResourcePlanned || len(done.Warnings) != 1 || done.Warnings[0].Code != "compatibility_quota" {
		t.Fatalf("result = %+v", done)
	}
}

func TestCloudflareFailuresBeforeTheNetworkChangeCleanUp(t *testing.T) {
	for name, tc := range map[string]struct {
		operation string
		failure   supervisortest.CloudflareFailure
		token     *supervisortest.CloudflareToken
		code      string
	}{
		"rate limit creating the tunnel": {operation: "create-tunnel", failure: supervisortest.CloudflareFailure{Status: 429, Code: 971}, code: "cloudflare_rate_limited"},
		"no DNS write permission":        {token: &supervisortest.CloudflareToken{NoDNSWrite: true}, code: "cloudflare_permission_missing"},
		"lost record response":           {operation: "create-record", failure: supervisortest.CloudflareFailure{Status: 502, Code: 0, Apply: true}, code: "cloudflare_cloudflare_unavailable"},
		"connector token unavailable":    {operation: "token", failure: supervisortest.CloudflareFailure{Status: 500}, code: "cloudflare_cloudflare_unavailable"},
	} {
		t.Run(name, func(t *testing.T) {
			fixture, fake := cloudflareFixture(t)
			token := supervisortest.CloudflareTokenValue
			if tc.token != nil {
				token = "limited-token-0123456789abcdefghijklmnopqrstuvwx"
				fake.Tokens[token] = tc.token
			}
			if tc.operation != "" {
				fake.Fail(tc.operation, tc.failure)
			}
			job, err := fixture.Supervisor.ProvisionCloudflare(supervisor.Local("test"), setupRequest(t, fixture, authorize(t, fixture, token)))
			if err != nil {
				t.Fatal(err)
			}
			if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobFailed || finished.Error.Code != tc.code {
				t.Fatalf("job = %+v %+v", finished.Status, finished.Error)
			}
			if len(fake.LiveTunnels()) != 0 || len(fake.RecordsOf(supervisortest.CloudflareZone)) != 0 {
				t.Fatalf("left tunnels %+v records %+v", fake.LiveTunnels(), fake.RecordsOf(supervisortest.CloudflareZone))
			}
			if done := result(t, fixture); done.Phase != supervisor.CloudflareRolledBack && done.Phase != supervisor.CloudflareFailed {
				t.Fatalf("result = %+v", done)
			}
			creates := 0
			for _, call := range fake.CallsSeen() {
				if call == "create-tunnel" {
					creates++
				}
			}
			if creates != 1 && tc.token == nil {
				t.Fatalf("the tunnel was created %d times", creates)
			}
			if current, _ := fixture.Store.Desired(); current.Desired.Network != nil && current.Desired.Network.Remote.Mode != deployment.RemoteNone {
				t.Fatal("the network changed")
			}
		})
	}
}

func TestCloudflareCancelDuringProvisioning(t *testing.T) {
	fixture, fake := cloudflareFixture(t)
	release := fake.Block("create-record")
	t.Cleanup(release)
	job, err := fixture.Supervisor.ProvisionCloudflare(supervisor.Local("test"), setupRequest(t, fixture, authorize(t, fixture, supervisortest.CloudflareTokenValue)))
	if err != nil {
		t.Fatal(err)
	}
	op := waitOperation(t, fixture, func(op *supervisor.CloudflareOperation) bool { return op.DNS.State == supervisor.ResourceUnknown })
	if err := fixture.Supervisor.CancelCloudflare(op.ID); err != nil {
		t.Fatal(err)
	}
	if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobFailed || finished.Error.Code != "cloudflare_cancelled" {
		t.Fatalf("job = %+v %+v", finished.Status, finished.Error)
	}
	if len(fake.LiveTunnels()) != 0 {
		t.Fatal("the tunnel was left")
	}
	if done := result(t, fixture); done.Phase != supervisor.CloudflareRolledBack || done.Code != "cancelled" {
		t.Fatalf("result = %+v", done)
	}
}

func TestCloudflareCancelWhileWaitingForConfirmation(t *testing.T) {
	fixture, fake := cloudflareFixture(t)
	job, err := fixture.Supervisor.ProvisionCloudflare(supervisor.Local("test"), setupRequest(t, fixture, authorize(t, fixture, supervisortest.CloudflareTokenValue)))
	if err != nil {
		t.Fatal(err)
	}
	waitPhase(t, fixture, supervisor.PhaseAwaitingConfirmation)
	op := waitOperation(t, fixture, func(op *supervisor.CloudflareOperation) bool { return op.Phase == supervisor.CloudflareApplying })
	fake.Connect(op.Tunnel.ID)
	if err := fixture.Supervisor.CancelCloudflare(op.ID); err != nil {
		t.Fatal(err)
	}
	if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobFailed || finished.Error.Code != "cancelled" {
		t.Fatalf("job = %+v %+v", finished.Status, finished.Error)
	}
	if len(fake.LiveTunnels()) != 0 || len(fake.RecordsOf(supervisortest.CloudflareZone)) != 0 {
		t.Fatal("resources were left")
	}
	if fixture.Secrets.Exists(secrets.TunnelToken) {
		t.Fatal("the connector token was kept")
	}
}

func TestCloudflareExpiredCredentialNeedsNewAuthorization(t *testing.T) {
	fixture, fake := cloudflareFixture(t)
	job, err := fixture.Supervisor.ProvisionCloudflare(supervisor.Local("test"), setupRequest(t, fixture, authorize(t, fixture, supervisortest.CloudflareTokenValue)))
	if err != nil {
		t.Fatal(err)
	}
	waitPhase(t, fixture, supervisor.PhaseAwaitingConfirmation)
	op := waitOperation(t, fixture, func(op *supervisor.CloudflareOperation) bool { return op.Phase == supervisor.CloudflareApplying })
	// The Owner revokes the token in Cloudflare while setup waits; the
	// confirmation then expires.
	fake.Lock(func() { fake.Tokens[supervisortest.CloudflareTokenValue].Revoked = true })
	if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobFailed || finished.Error.Code != "confirmation_expired" {
		t.Fatalf("job = %+v %+v", finished.Status, finished.Error)
	}
	stuck := waitOperation(t, fixture, func(op *supervisor.CloudflareOperation) bool { return op.Phase == supervisor.CloudflareCleanupRequired })
	if stuck.CleanupCode != "authorization_needed" || stuck.Tunnel.State != supervisor.ResourceCreated {
		t.Fatalf("operation = %+v", stuck)
	}
	// Another setup waits until this one is resolved.
	fake.Tokens["second-token-0123456789abcdefghijklmnopqrstuvwxy"] = &supervisortest.CloudflareToken{}
	second := authorize(t, fixture, "second-token-0123456789abcdefghijklmnopqrstuvwxy")
	if _, err := fixture.Supervisor.ProvisionCloudflare(supervisor.Local("test"), setupRequest(t, fixture, second)); !errors.Is(err, supervisor.ErrCloudflarePending) {
		t.Fatalf("second setup = %v", err)
	}
	// A new authorization removes them.
	cleanup, err := fixture.Supervisor.CleanupCloudflare(supervisor.Local("test"), op.ID, second.ID)
	if err != nil {
		t.Fatal(err)
	}
	if finished := fixture.WaitJob(t, cleanup.ID); finished.Status != state.JobSucceeded {
		t.Fatalf("cleanup = %+v", finished.Error)
	}
	if done := result(t, fixture); done.Phase != supervisor.CloudflareRolledBack || done.Code != "confirmation_expired" {
		t.Fatalf("result = %+v", done)
	}
	if len(fake.LiveTunnels()) != 0 || len(fake.RecordsOf(supervisortest.CloudflareZone)) != 0 {
		t.Fatal("resources were left")
	}
}

func TestCloudflareRestartDuringProvisioningReportsWhatRemains(t *testing.T) {
	fixture, fake := cloudflareFixture(t)
	release := fake.Block("create-record")
	t.Cleanup(release)
	if _, err := fixture.Supervisor.ProvisionCloudflare(supervisor.Local("test"), setupRequest(t, fixture, authorize(t, fixture, supervisortest.CloudflareTokenValue))); err != nil {
		t.Fatal(err)
	}
	op := waitOperation(t, fixture, func(op *supervisor.CloudflareOperation) bool { return op.DNS.State == supervisor.ResourceUnknown })
	// The record was created, but the Supervisor stopped before it heard.
	fake.Lock(func() {
		fake.Records[supervisortest.CloudflareZone] = []cloudflare.DNSRecord{{ID: strings.Repeat("c", 32), Name: "signage.example.org", Type: "CNAME", Content: op.Tunnel.ID + ".cfargotunnel.com", Proxied: true, Comment: "Tilecast remote access " + op.ID}}
	})
	restarted := fixture.Restart(t)
	restarted.Supervisor.SetCloudflareClient(fake.Client())
	if err := restarted.Supervisor.RecoverNetwork(); err != nil {
		t.Fatal(err)
	}
	if err := restarted.Supervisor.RecoverCloudflare(); err != nil {
		t.Fatal(err)
	}
	stuck := waitOperation(t, restarted, func(op *supervisor.CloudflareOperation) bool { return op.Phase == supervisor.CloudflareCleanupRequired })
	if stuck.Code != "interrupted" || stuck.CleanupCode != "authorization_needed" || stuck.DNS.State != supervisor.ResourceUnknown {
		t.Fatalf("operation = %+v", stuck)
	}
	authorization, err := restarted.Supervisor.AuthorizeCloudflare(context.Background(), supervisortest.CloudflareTokenValue, supervisor.AuthorizedOnHost)
	if err != nil {
		t.Fatal(err)
	}
	cleanup, err := restarted.Supervisor.CleanupCloudflare(supervisor.Local("test"), op.ID, authorization.ID)
	if err != nil {
		t.Fatal(err)
	}
	if finished := restarted.WaitJob(t, cleanup.ID); finished.Status != state.JobSucceeded {
		t.Fatalf("cleanup = %+v", finished.Error)
	}
	if done := result(t, restarted); done.DNS.State != supervisor.ResourceRemoved || done.Tunnel.State != supervisor.ResourceRemoved {
		t.Fatalf("result = %+v", done)
	}
	if len(fake.LiveTunnels()) != 0 || len(fake.RecordsOf(supervisortest.CloudflareZone)) != 0 {
		t.Fatal("resources were left")
	}
}

func TestCloudflareCleanupLeavesRepurposedResources(t *testing.T) {
	fixture, fake := cloudflareFixture(t)
	if _, err := fixture.Supervisor.ProvisionCloudflare(supervisor.Local("test"), setupRequest(t, fixture, authorize(t, fixture, supervisortest.CloudflareTokenValue))); err != nil {
		t.Fatal(err)
	}
	waitPhase(t, fixture, supervisor.PhaseAwaitingConfirmation)
	op := waitOperation(t, fixture, func(op *supervisor.CloudflareOperation) bool { return op.Phase == supervisor.CloudflareApplying })
	restarted := fixture.Restart(t)
	restarted.Supervisor.SetCloudflareClient(fake.Client())
	restarted.Supervisor.SetNetworkTiming(time.Millisecond, 200*time.Millisecond, 20*time.Millisecond)
	time.Sleep(2100 * time.Millisecond)
	if err := restarted.Supervisor.RecoverNetwork(); err != nil {
		t.Fatal(err)
	}
	if err := restarted.Supervisor.RecoverCloudflare(); err != nil {
		t.Fatal(err)
	}
	if stuck := waitOperation(t, restarted, func(op *supervisor.CloudflareOperation) bool { return op.Phase == supervisor.CloudflareCleanupRequired }); stuck.Code != "confirmation_expired" {
		t.Fatalf("operation = %+v", stuck)
	}
	// Someone renamed the tunnel and pointed the record elsewhere.
	fake.Lock(func() {
		fake.Tunnels[op.Tunnel.ID].Name = "kiosk"
		fake.Records[supervisortest.CloudflareZone][0].Content = "elsewhere.example.net"
	})
	authorization, err := restarted.Supervisor.AuthorizeCloudflare(context.Background(), supervisortest.CloudflareTokenValue, supervisor.AuthorizedInStudio)
	if err != nil {
		t.Fatal(err)
	}
	cleanup, err := restarted.Supervisor.CleanupCloudflare(supervisor.Local("test"), op.ID, authorization.ID)
	if err != nil {
		t.Fatal(err)
	}
	restarted.WaitJob(t, cleanup.ID)
	done := result(t, restarted)
	if done.Tunnel.State != supervisor.ResourceKept || done.DNS.State != supervisor.ResourceKept || done.Route.State != supervisor.ResourceKept {
		t.Fatalf("result = %+v", done)
	}
	if len(fake.LiveTunnels()) != 1 || len(fake.RecordsOf(supervisortest.CloudflareZone)) != 1 {
		t.Fatal("cleanup removed a changed resource")
	}
}

func TestCloudflareDismissEndsAnOperationThatNeedsCleanup(t *testing.T) {
	fixture, fake := cloudflareFixture(t)
	release := fake.Block("create-record")
	t.Cleanup(release)
	if _, err := fixture.Supervisor.ProvisionCloudflare(supervisor.Local("test"), setupRequest(t, fixture, authorize(t, fixture, supervisortest.CloudflareTokenValue))); err != nil {
		t.Fatal(err)
	}
	op := waitOperation(t, fixture, func(op *supervisor.CloudflareOperation) bool { return op.DNS.State == supervisor.ResourceUnknown })
	restarted := fixture.Restart(t)
	if err := restarted.Supervisor.RecoverCloudflare(); err != nil {
		t.Fatal(err)
	}
	if err := restarted.Supervisor.CancelCloudflare(op.ID); !errors.Is(err, supervisor.ErrNotReady) {
		t.Fatalf("cancel = %v", err)
	}
	if err := restarted.Supervisor.DismissCloudflare(op.ID); err != nil {
		t.Fatal(err)
	}
	if done := result(t, restarted); done.Phase != supervisor.CloudflareDismissed || done.Tunnel.State != supervisor.ResourceCreated {
		t.Fatalf("result = %+v", done)
	}
}

func TestCloudflareRemoteDisplaysUseOnlyThePublicAddress(t *testing.T) {
	fixture, _ := cloudflareFixture(t)
	request := setupRequest(t, fixture, authorize(t, fixture, supervisortest.CloudflareTokenValue))
	request.Displays = supervisor.DisplaysRemote
	if _, err := fixture.Supervisor.PlanCloudflare(context.Background(), request); !errors.Is(err, deployment.ErrInvalid) {
		t.Fatalf("remote displays with a local address = %v", err)
	}
	request.Local = deployment.LocalAccess{}
	plan, err := fixture.Supervisor.PlanCloudflare(context.Background(), request)
	if err != nil {
		t.Fatal(err)
	}
	if len(plan.Network.PlayerOrigins) != 1 || plan.Network.PlayerOrigins[0].URL != publicOrigin {
		t.Fatalf("players = %+v", plan.Network.PlayerOrigins)
	}
}

func TestPlainNetworkChangeCannotRequestAProvisionedTunnel(t *testing.T) {
	fixture, _ := cloudflareFixture(t)
	_, err := fixture.Supervisor.PlanNetwork(context.Background(), supervisor.NetworkChange{Revision: revision(t, fixture), Network: tunnelNetwork(), TokenAction: "provision"})
	if !errors.Is(err, deployment.ErrInvalid) {
		t.Fatalf("plan = %v", err)
	}
}
