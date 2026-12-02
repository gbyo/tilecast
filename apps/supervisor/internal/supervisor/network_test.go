package supervisor_test

import (
	"context"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/compose-spec/compose-go/v2/types"
	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor/supervisortest"
)

const tunnelID = "6ff42ae2-765d-4adf-8112-31c55c1551ef"

func connectorToken(t *testing.T, id string) string {
	t.Helper()
	secret := make([]byte, 32)
	if _, err := rand.Read(secret); err != nil {
		t.Fatal(err)
	}
	account := make([]byte, 16)
	_, _ = rand.Read(account)
	raw, _ := json.Marshal(map[string]string{"a": hex.EncodeToString(account), "t": id, "s": base64.StdEncoding.EncodeToString(secret)})
	return base64.StdEncoding.EncodeToString(raw)
}

func localNetwork() deployment.Network {
	return deployment.Network{
		RecoveryPort: 8080,
		Local:        deployment.LocalAccess{Enabled: true, Address: "192.168.1.10", Port: 8080},
		Remote:       deployment.RemoteAccess{Mode: deployment.RemoteNone},
	}
}

func tunnelNetwork() deployment.Network {
	network := localNetwork()
	network.Remote = deployment.RemoteAccess{Mode: deployment.RemoteCloudflareTunnel, Hostname: "signage.example.org"}
	return network
}

func revision(t *testing.T, fixture *supervisortest.Fixture) uint64 {
	t.Helper()
	generation, err := fixture.Store.Desired()
	if err != nil {
		t.Fatal(err)
	}
	return generation.Number
}

// running brings the fake services up, as a completed installation has.
func running(t *testing.T, fixture *supervisortest.Fixture) {
	t.Helper()
	job, err := fixture.Supervisor.Reconcile(supervisor.Local("test"))
	if err != nil {
		t.Fatal(err)
	}
	if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobSucceeded {
		t.Fatalf("reconcile = %+v", finished.Error)
	}
}

func waitPhase(t *testing.T, fixture *supervisortest.Fixture, phase string) supervisor.NetworkTransaction {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		view, err := fixture.Supervisor.Network(context.Background())
		if err == nil && view.Transaction != nil && view.Transaction.Phase == phase {
			return *view.Transaction
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("the transaction did not reach %s", phase)
	return supervisor.NetworkTransaction{}
}

func lastResult(t *testing.T, fixture *supervisortest.Fixture) supervisor.NetworkTransaction {
	t.Helper()
	view, err := fixture.Supervisor.Network(context.Background())
	if err != nil || view.LastResult == nil {
		t.Fatalf("no result: %v", err)
	}
	return *view.LastResult
}

func TestNetworkChangeCommitsAfterConfirmationFromTheNewAddress(t *testing.T) {
	fixture := supervisortest.New(t)
	running(t, fixture)
	before := revision(t, fixture)
	job, err := fixture.Supervisor.ChangeNetwork(supervisor.Local("test"), supervisor.NetworkChange{Revision: before, Network: localNetwork(), TokenAction: supervisor.TokenKeep})
	if err != nil {
		t.Fatal(err)
	}
	pending := waitPhase(t, fixture, supervisor.PhaseAwaitingConfirmation)
	if pending.CandidateOrigin != "http://192.168.1.10:8080" || pending.PreviousOrigin != "http://127.0.0.1:8080" || pending.Deadline == nil {
		t.Fatalf("pending = %+v", pending)
	}
	if pointers, _ := fixture.Store.Pointers(); pointers.KnownGood == pointers.Desired {
		t.Fatal("the candidate became known-good before confirmation")
	}
	// Other maintenance waits.
	if _, err := fixture.Supervisor.Reconcile(supervisor.Local("test")); !errors.Is(err, jobs.ErrBusy) {
		t.Fatalf("Reconcile during confirmation = %v", err)
	}
	if err := fixture.Supervisor.ConfirmNetwork(pending.ID, "http://127.0.0.1:8080"); !errors.Is(err, supervisor.ErrWrongOrigin) {
		t.Fatalf("confirmation from the old address = %v", err)
	}
	if err := fixture.Supervisor.ConfirmNetwork(pending.ID, "http://192.168.1.10:8080"); err != nil {
		t.Fatal(err)
	}
	finished := fixture.WaitJob(t, job.ID)
	if finished.Status != state.JobSucceeded || !finished.Reached(supervisor.CheckpointNetworkConfirmed) {
		t.Fatalf("job = %+v %+v", finished.Status, finished.Error)
	}
	current, _ := fixture.Store.Desired()
	if current.Desired.SchemaVersion != deployment.SchemaVersion || current.Desired.PublicURL != "http://192.168.1.10:8080" {
		t.Fatalf("desired = %+v", current.Desired)
	}
	if pointers, _ := fixture.Store.Pointers(); pointers.KnownGood != current.Number {
		t.Fatalf("pointers = %+v", pointers)
	}
	if fixture.Secrets.Exists(secrets.NetworkTransaction) {
		t.Fatal("the recovery record survived the commit")
	}
	if result := lastResult(t, fixture); result.Phase != supervisor.PhaseCommitted {
		t.Fatalf("result = %+v", result)
	}
	// The Server learns the local Player address.
	projects := fixture.Engine.Projects
	server := projects[len(projects)-1].Services[deployment.ServiceServer]
	if value := server.Environment["TILECAST_LOCAL_PLAYER_URL"]; value == nil || *value != "http://192.168.1.10:8080" {
		t.Fatalf("local Player URL = %v", value)
	}
}

func TestNetworkChangeWithoutAddressChangeCommitsDirectly(t *testing.T) {
	fixture := supervisortest.New(t)
	running(t, fixture)
	network := deployment.LegacyNetwork(supervisortest.Desired())
	network.RecoveryPort = 8080
	job, err := fixture.Supervisor.ChangeNetwork(supervisor.Local("test"), supervisor.NetworkChange{Revision: revision(t, fixture), Network: network})
	if err != nil {
		t.Fatal(err)
	}
	if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobSucceeded || finished.Reached(supervisor.CheckpointNetworkConfirmed) {
		t.Fatalf("job = %+v %+v", finished.Status, finished.Error)
	}
}

func TestNetworkChangeRollsBackWhenConfirmationExpiresOrIsCancelled(t *testing.T) {
	for _, cancel := range []bool{false, true} {
		fixture := supervisortest.New(t)
		running(t, fixture)
		before, _ := fixture.Store.Desired()
		job, err := fixture.Supervisor.ChangeNetwork(supervisor.Local("test"), supervisor.NetworkChange{Revision: before.Number, Network: localNetwork()})
		if err != nil {
			t.Fatal(err)
		}
		pending := waitPhase(t, fixture, supervisor.PhaseAwaitingConfirmation)
		want := "confirmation_expired"
		if cancel {
			want = "cancelled"
			if err := fixture.Supervisor.CancelNetwork(pending.ID); err != nil {
				t.Fatal(err)
			}
		}
		finished := fixture.WaitJob(t, job.ID)
		if finished.Status != state.JobFailed || finished.Error.Code != want || !finished.Reached(supervisor.CheckpointNetworkRolledBack) {
			t.Fatalf("job = %+v %+v", finished.Status, finished.Error)
		}
		current, _ := fixture.Store.Desired()
		if current.Desired.PublicURL != before.Desired.PublicURL || current.Number == before.Number {
			t.Fatalf("restored = %s generation %d", current.Desired.PublicURL, current.Number)
		}
		if result := lastResult(t, fixture); result.Phase != supervisor.PhaseRolledBack || result.Code != want {
			t.Fatalf("result = %+v", result)
		}
	}
}

func TestNetworkChangeRollsBackWhenTheServerIsNotReady(t *testing.T) {
	fixture := supervisortest.New(t)
	running(t, fixture)
	before, _ := fixture.Store.Desired()
	fixture.Engine.ApplyHook = func(project *types.Project) error {
		if value := project.Services[deployment.ServiceServer].Environment["TILECAST_LOCAL_PLAYER_URL"]; value != nil {
			return errors.New("container exited")
		}
		return nil
	}
	job, err := fixture.Supervisor.ChangeNetwork(supervisor.Local("test"), supervisor.NetworkChange{Revision: before.Number, Network: localNetwork()})
	if err != nil {
		t.Fatal(err)
	}
	finished := fixture.WaitJob(t, job.ID)
	if finished.Status != state.JobFailed || finished.Error.Code != "apply_failed" || !finished.Reached(supervisor.CheckpointNetworkRolledBack) {
		t.Fatalf("job = %+v %+v", finished.Status, finished.Error)
	}
	current, _ := fixture.Store.Desired()
	if current.Desired.PublicURL != before.Desired.PublicURL {
		t.Fatal("the failed change stayed in effect")
	}
}

func TestNetworkChangeRollsBackWhenTheCandidateRouteFails(t *testing.T) {
	cases := map[string]struct {
		result supervisor.IdentityResult
		err    error
		code   string
	}{
		"unreachable":        {err: errors.New("dial tcp 192.168.1.10:8080: connect: connection refused"), code: "unreachable"},
		"other installation": {result: supervisor.IdentityResult{Status: 200, Product: "tilecast", InstallationID: "11111111-2222-4333-8444-555555555555"}, code: "identity_mismatch"},
		"not tilecast":       {result: supervisor.IdentityResult{Status: 200}, code: "not_tilecast"},
	}
	for name, test := range cases {
		t.Run(name, func(t *testing.T) {
			fixture := supervisortest.New(t)
			running(t, fixture)
			fixture.Prober.Set("192.168.1.10:8080", test.result, test.err)
			job, err := fixture.Supervisor.ChangeNetwork(supervisor.Local("test"), supervisor.NetworkChange{Revision: revision(t, fixture), Network: localNetwork()})
			if err != nil {
				t.Fatal(err)
			}
			finished := fixture.WaitJob(t, job.ID)
			if finished.Status != state.JobFailed || finished.Error.Code != test.code {
				t.Fatalf("job = %+v %+v", finished.Status, finished.Error)
			}
		})
	}
}

func TestNetworkPlanRefusesUnsafeOrImpossibleProposals(t *testing.T) {
	fixture := supervisortest.New(t)
	running(t, fixture)
	rev := revision(t, fixture)
	public := localNetwork()
	public.Local.Address = "203.0.113.5"
	missing := localNetwork()
	missing.Local.Address = "192.168.1.77"
	asserted := tunnelNetwork()
	asserted.Remote.TunnelID, asserted.Remote.TokenSet = tunnelID, true
	managed := localNetwork()
	managed.Remote = deployment.RemoteAccess{Mode: deployment.RemoteManagedHTTPS, Hostname: "signage.example.org", ProxyAddresses: []string{"192.168.1.10"}}
	injected := managed
	injected.Remote.Hostname = "signage.example.org\n\"admin\":{}"

	for name, change := range map[string]supervisor.NetworkChange{
		"public plaintext":     {Revision: rev, Network: public},
		"asserted token":       {Revision: rev, Network: asserted, TokenAction: supervisor.TokenKeep},
		"invalid token":        {Revision: rev, Network: tunnelNetwork(), TokenAction: supervisor.TokenReplace, Token: "not-a-token" + strings.Repeat("x", 80)},
		"missing token":        {Revision: rev, Network: tunnelNetwork(), TokenAction: supervisor.TokenKeep},
		"token without tunnel": {Revision: rev, Network: localNetwork(), TokenAction: supervisor.TokenReplace, Token: connectorToken(t, tunnelID)},
		"injected hostname":    {Revision: rev, Network: injected},
		"stale revision":       {Revision: rev - 1, Network: localNetwork()},
	} {
		if _, err := fixture.Supervisor.PlanNetwork(context.Background(), change); err == nil {
			t.Errorf("%s: PlanNetwork accepted it", name)
		}
		if _, err := fixture.Supervisor.ChangeNetwork(supervisor.Local("test"), change); err == nil {
			t.Errorf("%s: ChangeNetwork accepted it", name)
		}
	}

	plan, err := fixture.Supervisor.PlanNetwork(context.Background(), supervisor.NetworkChange{Revision: rev, Network: missing})
	if err != nil || plan.Ready || !hasCheck(plan.Checks, "address_missing", "fail") {
		t.Fatalf("missing address plan = %+v, %v", plan, err)
	}
	fixture.Prober.Taken = []string{"192.168.1.10:80"}
	plan, err = fixture.Supervisor.PlanNetwork(context.Background(), supervisor.NetworkChange{Revision: rev, Network: managed})
	if err != nil || plan.Ready || !hasCheck(plan.Checks, "port_in_use", "fail") || !hasCheck(plan.Checks, "dns_unresolved", "fail") {
		t.Fatalf("occupied port plan = %+v, %v", plan.Checks, err)
	}
	fixture.Engine.Published = []netip.AddrPort{netip.MustParseAddrPort("0.0.0.0:443")}
	fixture.Prober.Taken = nil
	fixture.Prober.Lookups["signage.example.org"] = []netip.Addr{netip.MustParseAddr("198.51.100.7")}
	plan, _ = fixture.Supervisor.PlanNetwork(context.Background(), supervisor.NetworkChange{Revision: rev, Network: managed})
	if plan.Ready || !hasCheck(plan.Checks, "port_in_use", "fail") || !hasCheck(plan.Checks, "address_dynamic", "warn") {
		t.Fatalf("container port plan = %+v", plan.Checks)
	}
	// A refused plan changed nothing.
	if current := revision(t, fixture); current != rev {
		t.Fatal("planning changed the deployment")
	}
}

func hasCheck(checks []supervisor.NetworkCheck, code, status string) bool {
	for _, check := range checks {
		if check.Code == code && check.Status == status {
			return true
		}
	}
	return false
}

func TestModesNeedTheirApprovedImages(t *testing.T) {
	fixture := supervisortest.New(t)
	legacy := supervisortest.LegacyDesired()
	generation, err := fixture.Store.PutDesired(legacy, "phase 3 installation")
	if err != nil {
		t.Fatal(err)
	}
	view, err := fixture.Supervisor.Network(context.Background())
	if err != nil || !view.Legacy || view.Available.ManagedHTTPS || view.Available.CloudflareTunnel {
		t.Fatalf("legacy view = %+v, %v", view, err)
	}
	_, err = fixture.Supervisor.ChangeNetwork(supervisor.Local("test"), supervisor.NetworkChange{Revision: generation.Number, Network: tunnelNetwork(), TokenAction: supervisor.TokenReplace, Token: connectorToken(t, tunnelID)})
	if !errors.Is(err, supervisor.ErrModeUnavailable) {
		t.Fatalf("ChangeNetwork = %v", err)
	}
}

func TestLegacyGenerationUpgradesOnTheFirstNetworkChange(t *testing.T) {
	fixture := supervisortest.New(t)
	legacy := supervisortest.LegacyDesired()
	legacy.PublicURL = "http://192.168.1.10:8080"
	legacy.Bindings = []deployment.Binding{{Address: "127.0.0.1", Port: 8080}, {Address: "192.168.1.10", Port: 8080}}
	generation, err := fixture.Store.PutDesired(legacy, "phase 3 installation")
	if err != nil {
		t.Fatal(err)
	}
	running(t, fixture)
	view, _ := fixture.Supervisor.Network(context.Background())
	if !view.Legacy || view.Network.Local.Address != "192.168.1.10" || view.StudioOrigin != "http://192.168.1.10:8080" {
		t.Fatalf("view = %+v", view)
	}
	network := view.Network
	network.Discovery = deployment.Discovery{Enabled: true}
	job, err := fixture.Supervisor.ChangeNetwork(supervisor.Local("test"), supervisor.NetworkChange{Revision: generation.Number, Network: network})
	if err != nil {
		t.Fatal(err)
	}
	if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobSucceeded {
		t.Fatalf("job = %+v", finished.Error)
	}
	current, _ := fixture.Store.Desired()
	if current.Desired.SchemaVersion != 2 || !current.Desired.Network.Discovery.Enabled {
		t.Fatalf("desired = %+v", current.Desired)
	}
	// The schema 1 generation is kept unchanged for history.
	old, _ := fixture.Store.Generation(generation.Number)
	if old.Desired.SchemaVersion != 1 {
		t.Fatal("the schema 1 generation was rewritten")
	}
}

func TestTunnelTokenStaysInTheSecretStore(t *testing.T) {
	fixture := supervisortest.New(t)
	running(t, fixture)
	token := connectorToken(t, tunnelID)
	fixture.Prober.Set("https://signage.example.org", supervisor.IdentityResult{Status: 200, Product: "tilecast", InstallationID: supervisortest.InstallationID}, nil)
	job, err := fixture.Supervisor.ChangeNetwork(supervisor.Local("test"), supervisor.NetworkChange{Revision: revision(t, fixture), Network: tunnelNetwork(), TokenAction: supervisor.TokenReplace, Token: token})
	if err != nil {
		t.Fatal(err)
	}
	pending := waitPhase(t, fixture, supervisor.PhaseAwaitingConfirmation)
	// The record holds no token yet: there was none before.
	raw, _ := fixture.Secrets.Read(secrets.NetworkTransaction)
	if strings.Contains(string(raw), token) {
		t.Fatal("the recovery record holds the new token")
	}
	if err := fixture.Supervisor.ConfirmNetwork(pending.ID, "https://signage.example.org"); err != nil {
		t.Fatal(err)
	}
	if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobSucceeded {
		t.Fatalf("job = %+v", finished.Error)
	}
	stored, err := fixture.Secrets.Read(secrets.TunnelToken)
	if err != nil || string(stored) != token {
		t.Fatal("the token is not in the secret store")
	}
	current, _ := fixture.Store.Desired()
	if current.Desired.Network.Remote.TunnelID != tunnelID || !current.Desired.Network.Remote.TokenSet {
		t.Fatalf("remote = %+v", current.Desired.Network.Remote)
	}
	// The token reaches only the connector, as a secret file.
	project := fixture.Engine.Projects[len(fixture.Engine.Projects)-1]
	tunnel := project.Services[deployment.ServiceTunnel]
	for key, value := range tunnel.Environment {
		if value != nil && strings.Contains(*value, token) {
			t.Fatalf("the token is in the connector environment %s", key)
		}
	}
	if strings.Contains(strings.Join(tunnel.Command, " "), token) {
		t.Fatal("the token is in the connector command")
	}
	for name, service := range project.Services {
		if name == deployment.ServiceTunnel {
			continue
		}
		for _, secret := range service.Secrets {
			if secret.Source == "tunnel_token" {
				t.Fatalf("%s receives the tunnel token", name)
			}
		}
	}
	yaml, _ := project.MarshalYAML()
	if strings.Contains(string(yaml), token) {
		t.Fatal("the rendered project contains the token")
	}
	// Nothing outside the secret store holds it.
	assertNoToken(t, fixture, token)

	// A failed replacement restores the previous token.
	second := connectorToken(t, tunnelID)
	fixture.Prober.Set("https://signage.example.org", supervisor.IdentityResult{Status: 530, Server: "cloudflare"}, nil)
	job, err = fixture.Supervisor.ChangeNetwork(supervisor.Local("test"), supervisor.NetworkChange{Revision: revision(t, fixture), Network: tunnelNetwork(), TokenAction: supervisor.TokenReplace, Token: second})
	if err != nil {
		t.Fatal(err)
	}
	finished := fixture.WaitJob(t, job.ID)
	if finished.Status != state.JobFailed || finished.Error.Code != "tunnel_no_route" {
		t.Fatalf("job = %+v %+v", finished.Status, finished.Error)
	}
	if stored, _ := fixture.Secrets.Read(secrets.TunnelToken); string(stored) != token {
		t.Fatal("the previous token was not restored")
	}
	assertNoToken(t, fixture, second)

	// Leaving Cloudflare Tunnel removes the token.
	job, err = fixture.Supervisor.ChangeNetwork(supervisor.Local("test"), supervisor.NetworkChange{Revision: revision(t, fixture), Network: localNetwork(), TokenAction: supervisor.TokenRemove})
	if err != nil {
		t.Fatal(err)
	}
	pending = waitPhase(t, fixture, supervisor.PhaseAwaitingConfirmation)
	_ = fixture.Supervisor.ConfirmNetwork(pending.ID, "http://192.168.1.10:8080")
	if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobSucceeded {
		t.Fatalf("job = %+v", finished.Error)
	}
	if fixture.Secrets.Exists(secrets.TunnelToken) {
		t.Fatal("the token survived leaving Cloudflare Tunnel")
	}
}

// assertNoToken searches the state file, the job history, and the network
// result for a token.
func assertNoToken(t *testing.T, fixture *supervisortest.Fixture, token string) {
	t.Helper()
	list, _ := fixture.Store.Jobs(200)
	encoded, _ := json.Marshal(list)
	view, _ := fixture.Supervisor.Network(context.Background())
	encodedView, _ := json.Marshal(view)
	for name, text := range map[string]string{"jobs": string(encoded), "view": string(encodedView)} {
		if strings.Contains(text, token) {
			t.Fatalf("%s contains the token", name)
		}
	}
	matches, _ := filepath.Glob(filepath.Join(filepath.Dir(fixture.StateDir), "*.db"))
	for _, path := range matches {
		data, _ := os.ReadFile(path)
		if strings.Contains(string(data), token) {
			t.Fatalf("%s contains the token", path)
		}
	}
}

func TestStartupRestoresAnInterruptedChange(t *testing.T) {
	fixture := supervisortest.New(t)
	running(t, fixture)
	before, _ := fixture.Store.Desired()
	fixture.Engine.Block = make(chan struct{})
	job, err := fixture.Supervisor.ChangeNetwork(supervisor.Local("test"), supervisor.NetworkChange{Revision: before.Number, Network: localNetwork()})
	if err != nil {
		t.Fatal(err)
	}
	// The job stops inside apply, after the candidate generation exists.
	deadline := time.Now().Add(5 * time.Second)
	for {
		current, _ := fixture.Store.Desired()
		if current.Number != before.Number || time.Now().After(deadline) {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if !fixture.Secrets.Exists(secrets.NetworkTransaction) {
		t.Fatal("no recovery record before the host changed")
	}
	// A new Supervisor process finds the record. A crash leaves the job
	// running in the old process; startup marks it interrupted.
	restarted := fixture.Restart(t)
	if err := restarted.Supervisor.RecoverNetwork(); err != nil {
		t.Fatal(err)
	}
	current, _ := restarted.Store.Desired()
	if current.Desired.PublicURL != before.Desired.PublicURL {
		t.Fatalf("startup kept the uncommitted change: %s", current.Desired.PublicURL)
	}
	if restarted.Secrets.Exists(secrets.NetworkTransaction) {
		t.Fatal("the record survived recovery")
	}
	if result := lastResult(t, restarted); result.Code != "interrupted" {
		t.Fatalf("result = %+v", result)
	}
	close(fixture.Engine.Block)
	_ = job
}

func TestStartupResumesAChangeThatWaitsForConfirmation(t *testing.T) {
	fixture := supervisortest.New(t)
	running(t, fixture)
	fixture.Supervisor.SetNetworkTiming(time.Minute, 200*time.Millisecond, 20*time.Millisecond)
	if _, err := fixture.Supervisor.ChangeNetwork(supervisor.Local("test"), supervisor.NetworkChange{Revision: revision(t, fixture), Network: localNetwork()}); err != nil {
		t.Fatal(err)
	}
	pending := waitPhase(t, fixture, supervisor.PhaseAwaitingConfirmation)

	fixture.Shutdown()
	restarted := fixture.Restart(t)
	if err := restarted.Supervisor.RecoverNetwork(); err != nil {
		t.Fatal(err)
	}
	// Until the resumed job runs, other changes are refused.
	if _, err := restarted.Supervisor.UpdateEmail(supervisor.Local("test"), supervisor.EmailChange{Revision: revision(t, restarted), Password: supervisor.PasswordKeep}); err == nil {
		job, _ := restarted.Store.Jobs(1)
		if finished := restarted.WaitJob(t, job[0].ID); finished.Error == nil || finished.Error.Code != "network_change_pending" {
			t.Fatalf("email change = %+v", finished.Error)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go restarted.Supervisor.Recover(ctx)
	resumed := waitPhase(t, restarted, supervisor.PhaseAwaitingConfirmation)
	deadline := time.Now().Add(5 * time.Second)
	for {
		err := restarted.Supervisor.ConfirmNetwork(resumed.ID, pending.CandidateOrigin)
		if err == nil {
			break
		}
		if !errors.Is(err, supervisor.ErrNotReady) || time.Now().After(deadline) {
			t.Fatal(err)
		}
		time.Sleep(20 * time.Millisecond)
	}
	list, _ := restarted.Store.Jobs(1)
	if finished := restarted.WaitJob(t, list[0].ID); finished.Kind != supervisor.JobNetworkResume || finished.Status != state.JobSucceeded {
		t.Fatalf("resumed job = %+v %+v", finished.Kind, finished.Error)
	}
	if current, _ := restarted.Store.Desired(); current.Desired.PublicURL != "http://192.168.1.10:8080" {
		t.Fatal("the confirmed change was not kept")
	}
}

func TestStartupRestoresAnExpiredConfirmation(t *testing.T) {
	fixture := supervisortest.New(t)
	running(t, fixture)
	fixture.Supervisor.SetNetworkTiming(300*time.Millisecond, 200*time.Millisecond, 20*time.Millisecond)
	before, _ := fixture.Store.Desired()
	if _, err := fixture.Supervisor.ChangeNetwork(supervisor.Local("test"), supervisor.NetworkChange{Revision: before.Number, Network: localNetwork()}); err != nil {
		t.Fatal(err)
	}
	waitPhase(t, fixture, supervisor.PhaseAwaitingConfirmation)
	restarted := fixture.Restart(t)
	time.Sleep(400 * time.Millisecond)
	if err := restarted.Supervisor.RecoverNetwork(); err != nil {
		t.Fatal(err)
	}
	if current, _ := restarted.Store.Desired(); current.Desired.PublicURL != before.Desired.PublicURL {
		t.Fatal("an expired change survived startup")
	}
	if result := lastResult(t, restarted); result.Code != "confirmation_expired" {
		t.Fatalf("result = %+v", result)
	}
}

func TestMixedNetworkChangeRejectsBrokenLocalHostname(t *testing.T) {
	for _, tc := range []struct {
		name   string
		result supervisor.IdentityResult
		err    error
	}{
		{name: "missing DNS", err: errors.New("lookup broken.local: no such host")},
		{name: "wrong installation", result: supervisor.IdentityResult{Status: 200, Product: "tilecast", InstallationID: "another-installation"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fixture := supervisortest.New(t)
			running(t, fixture)
			network := tunnelNetwork()
			token := connectorToken(t, tunnelID)
			job, err := fixture.Supervisor.ChangeNetwork(supervisor.Local("test"), supervisor.NetworkChange{
				Revision: revision(t, fixture), Network: network, TokenAction: supervisor.TokenReplace, Token: token,
			})
			if err != nil {
				t.Fatal(err)
			}
			pending := waitPhase(t, fixture, supervisor.PhaseAwaitingConfirmation)
			if err := fixture.Supervisor.ConfirmNetwork(pending.ID, pending.CandidateOrigin); err != nil {
				t.Fatal(err)
			}
			if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobSucceeded {
				t.Fatalf("initial change = %+v", finished.Error)
			}
			fixture.Prober.Set("192.168.1.10:8080", supervisor.IdentityResult{Status: 200, Product: "tilecast", InstallationID: supervisortest.InstallationID}, nil)
			fixture.Prober.Set("http://broken.local:8080", tc.result, tc.err)
			network.Local.Hostname = "broken.local"
			job, err = fixture.Supervisor.ChangeNetwork(supervisor.Local("test"), supervisor.NetworkChange{
				Revision: revision(t, fixture), Network: network, TokenAction: supervisor.TokenKeep,
			})
			if err != nil {
				t.Fatal(err)
			}
			if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobFailed {
				t.Fatalf("broken hostname committed: %+v", finished)
			}
			current, err := fixture.Store.Desired()
			if err != nil {
				t.Fatal(err)
			}
			if current.Desired.Network.Local.Hostname != "" {
				t.Fatal("the broken hostname survived rollback")
			}
		})
	}
}

func TestResetNetworkCancelsPendingChange(t *testing.T) {
	fixture := supervisortest.New(t)
	running(t, fixture)
	before, err := fixture.Store.Desired()
	if err != nil {
		t.Fatal(err)
	}
	job, err := fixture.Supervisor.ChangeNetwork(supervisor.Local("test"), supervisor.NetworkChange{
		Revision: before.Number, Network: localNetwork(),
	})
	if err != nil {
		t.Fatal(err)
	}
	waitPhase(t, fixture, supervisor.PhaseAwaitingConfirmation)
	reset, err := fixture.Supervisor.ResetNetwork(supervisor.Local("local uid 0"), "", 0)
	if err != nil {
		t.Fatal(err)
	}
	if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobFailed || finished.Error == nil || finished.Error.Code != "cancelled" {
		t.Fatalf("pending change = %+v", finished)
	}
	if finished := fixture.WaitJob(t, reset.ID); finished.Status != state.JobSucceeded {
		t.Fatalf("reset = %+v", finished.Error)
	}
	current, err := fixture.Store.Desired()
	if err != nil {
		t.Fatal(err)
	}
	if current.Desired.PublicURL != before.Desired.PublicURL || current.Desired.Network.Local.Enabled {
		t.Fatalf("reset retained the unconfirmed address: %+v", current.Desired.Network)
	}
	if fixture.Secrets.Exists(secrets.NetworkTransaction) {
		t.Fatal("pending transaction survived reset")
	}
}

func TestResetNetworkIsTheLocalEscapeHatch(t *testing.T) {
	fixture := supervisortest.New(t)
	running(t, fixture)
	token := connectorToken(t, tunnelID)
	fixture.Prober.Set("https://signage.example.org", supervisor.IdentityResult{Status: 200, Product: "tilecast", InstallationID: supervisortest.InstallationID}, nil)
	job, _ := fixture.Supervisor.ChangeNetwork(supervisor.Local("test"), supervisor.NetworkChange{Revision: revision(t, fixture), Network: tunnelNetwork(), TokenAction: supervisor.TokenReplace, Token: token})
	pending := waitPhase(t, fixture, supervisor.PhaseAwaitingConfirmation)
	_ = fixture.Supervisor.ConfirmNetwork(pending.ID, "https://signage.example.org")
	fixture.WaitJob(t, job.ID)

	job, err := fixture.Supervisor.ResetNetwork(supervisor.Local("local uid 0"), "", 0)
	if err != nil {
		t.Fatal(err)
	}
	if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobSucceeded {
		t.Fatalf("reset = %+v", finished.Error)
	}
	current, _ := fixture.Store.Desired()
	if current.Desired.Network.RemoteEnabled() || current.Desired.PublicURL != "http://192.168.1.10:8080" {
		t.Fatalf("network = %+v", current.Desired.Network)
	}
	if fixture.Secrets.Exists(secrets.TunnelToken) {
		t.Fatal("the token survived the reset")
	}
	if _, err := fixture.Supervisor.ResetNetwork(supervisor.Local("local uid 0"), "8.8.8.8", 8080); !errors.Is(err, deployment.ErrInvalid) {
		t.Fatalf("reset to a public address = %v", err)
	}
}

func TestResetNetworkLoopbackOnlyWithBrokenHostname(t *testing.T) {
	for _, failRecovery := range []bool{false, true} {
		t.Run(map[bool]string{false: "commit", true: "rollback"}[failRecovery], func(t *testing.T) {
			fixture := supervisortest.New(t)
			running(t, fixture)
			network := tunnelNetwork()
			network.Local.Hostname = "signage.local"
			network.Discovery.Enabled = true
			token := connectorToken(t, tunnelID)
			job, err := fixture.Supervisor.ChangeNetwork(supervisor.Local("test"), supervisor.NetworkChange{
				Revision: revision(t, fixture), Network: network, TokenAction: supervisor.TokenReplace, Token: token,
			})
			if err != nil {
				t.Fatal(err)
			}
			pending := waitPhase(t, fixture, supervisor.PhaseAwaitingConfirmation)
			if err := fixture.Supervisor.ConfirmNetwork(pending.ID, pending.CandidateOrigin); err != nil {
				t.Fatal(err)
			}
			if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobSucceeded {
				t.Fatalf("initial change = %+v", finished.Error)
			}
			fixture.Prober.Set("http://signage.local:8080", supervisor.IdentityResult{}, errors.New("no such host"))
			if failRecovery {
				fixture.Prober.Set("http://127.0.0.1:8080", supervisor.IdentityResult{}, errors.New("recovery identity unavailable"))
			}
			reset, err := fixture.Supervisor.ResetNetworkContext(context.Background(), supervisor.Local("test"), "", 0, true)
			if err != nil {
				t.Fatal(err)
			}
			finished := fixture.WaitJob(t, reset.ID)
			current, err := fixture.Store.Desired()
			if err != nil {
				t.Fatal(err)
			}
			if failRecovery {
				if finished.Status != state.JobFailed || !finished.Reached(supervisor.CheckpointNetworkRolledBack) || !current.Desired.Network.RemoteEnabled() {
					t.Fatalf("failed recovery did not roll back: %+v %+v", finished, current.Desired.Network)
				}
				saved, err := fixture.Secrets.Read(secrets.TunnelToken)
				if err != nil || string(saved) != token {
					t.Fatal("rollback lost the tunnel token")
				}
			} else {
				if finished.Status != state.JobSucceeded || current.Desired.Network.Local.Enabled || current.Desired.Network.RemoteEnabled() || current.Desired.Network.Discovery.Enabled || current.Desired.PublicURL != "http://127.0.0.1:8080" {
					t.Fatalf("loopback reset = %+v %+v", finished, current.Desired.Network)
				}
				if fixture.Secrets.Exists(secrets.TunnelToken) {
					t.Fatal("the token survived the reset")
				}
			}
		})
	}
}

func TestResetNetworkDropsUnsupportedLegacyHostname(t *testing.T) {
	fixture := supervisortest.New(t)
	legacy := supervisortest.LegacyDesired()
	legacy.PublicURL = "http://signage.lan:8080"
	legacy.Bindings = append(legacy.Bindings, deployment.Binding{Address: "192.168.1.10", Port: 8080})
	if _, err := fixture.Store.PutDesired(legacy, "legacy install"); err != nil {
		t.Fatal(err)
	}
	running(t, fixture)
	job, err := fixture.Supervisor.ResetNetwork(supervisor.Local("test"), "", 0)
	if err != nil {
		t.Fatal(err)
	}
	if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobSucceeded {
		t.Fatalf("legacy reset = %+v", finished.Error)
	}
	current, err := fixture.Store.Desired()
	if err != nil || current.Desired.Network == nil || current.Desired.Network.Local.Hostname != "" || current.Desired.PublicURL != "http://192.168.1.10:8080" {
		t.Fatalf("legacy reset = %+v %v", current, err)
	}
}

func TestParseTunnelToken(t *testing.T) {
	id, err := supervisor.ParseTunnelToken(connectorToken(t, tunnelID))
	if err != nil || id != tunnelID {
		t.Fatalf("ParseTunnelToken = %q, %v", id, err)
	}
	for _, bad := range []string{"", "eyJ", strings.Repeat("A", 200), base64.StdEncoding.EncodeToString([]byte(`{"a":"x","t":"y","s":"z","extra":1}`))} {
		if _, err := supervisor.ParseTunnelToken(bad); err == nil {
			t.Errorf("accepted %q", bad)
		} else if bad != "" && strings.Contains(err.Error(), bad) {
			t.Error("the error repeats the token")
		}
	}
}

var _ = x509.Certificate{}

func TestResetNetworkRejectsAddressNotOnHost(t *testing.T) {
	fixture := supervisortest.New(t)
	running(t, fixture)
	before := revision(t, fixture)
	job, err := fixture.Supervisor.ResetNetwork(supervisor.Local("test"), "192.168.1.101", 8080)
	if err != nil {
		t.Fatal(err)
	}
	finished := fixture.WaitJob(t, job.ID)
	if finished.Status != state.JobFailed || finished.Error == nil || finished.Error.Code != "preflight_failed" {
		t.Fatalf("reset = %+v", finished)
	}
	if revision(t, fixture) != before {
		t.Fatal("reset persisted an unowned address")
	}
}

func TestResetNetworkRollsBackAfterApplyFailure(t *testing.T) {
	fixture := supervisortest.New(t)
	running(t, fixture)
	token := connectorToken(t, tunnelID)
	job, err := fixture.Supervisor.ChangeNetwork(supervisor.Local("test"), supervisor.NetworkChange{
		Revision: revision(t, fixture), Network: tunnelNetwork(), TokenAction: supervisor.TokenReplace, Token: token,
	})
	if err != nil {
		t.Fatal(err)
	}
	pending := waitPhase(t, fixture, supervisor.PhaseAwaitingConfirmation)
	if err := fixture.Supervisor.ConfirmNetwork(pending.ID, pending.CandidateOrigin); err != nil {
		t.Fatal(err)
	}
	if finished := fixture.WaitJob(t, job.ID); finished.Status != state.JobSucceeded {
		t.Fatalf("initial change = %+v", finished.Error)
	}
	fixture.Engine.ApplyHook = func(project *types.Project) error {
		if _, ok := project.Services[deployment.ServiceTunnel]; !ok {
			return errors.New("reset failed to apply")
		}
		return nil
	}
	reset, err := fixture.Supervisor.ResetNetwork(supervisor.Local("test"), "", 0)
	if err != nil {
		t.Fatal(err)
	}
	if finished := fixture.WaitJob(t, reset.ID); finished.Status != state.JobFailed || !finished.Reached(supervisor.CheckpointNetworkRolledBack) {
		t.Fatalf("reset = %+v", finished)
	}
	current, err := fixture.Store.Desired()
	if err != nil || current.Desired.Network.Remote.Mode != deployment.RemoteCloudflareTunnel {
		t.Fatalf("reset lost previous settings: %+v %v", current, err)
	}
	saved, err := fixture.Secrets.Read(secrets.TunnelToken)
	if err != nil || string(saved) != token {
		t.Fatal("reset lost previous tunnel credential")
	}
}

func TestCertificateCacheFollowsDesiredGeneration(t *testing.T) {
	fixture := supervisortest.New(t)
	running(t, fixture)
	current, err := fixture.Store.Desired()
	if err != nil {
		t.Fatal(err)
	}
	network := localNetwork()
	network.Remote = deployment.RemoteAccess{
		Mode: deployment.RemoteExternalProxy, Hostname: "signage.example.org", UpstreamAddress: "127.0.0.1",
	}
	first := current.Desired.WithNetwork(network)
	if _, err := fixture.Store.PutDesired(first, "first remote route"); err != nil {
		t.Fatal(err)
	}
	fixture.Prober.Set("https://signage.example.org", supervisor.IdentityResult{
		Status: 200, Product: "tilecast", InstallationID: supervisortest.InstallationID,
		Certificate: &x509.Certificate{NotAfter: time.Now().Add(90 * 24 * time.Hour)},
	}, nil)
	view, err := fixture.Supervisor.Network(context.Background())
	if err != nil || view.Certificate == nil || view.Certificate.State != "valid" {
		t.Fatalf("initial certificate = %+v, %v", view.Certificate, err)
	}
	network.Remote.Port = 8443
	if _, err := fixture.Store.PutDesired(first.WithNetwork(network), "changed HTTPS port"); err != nil {
		t.Fatal(err)
	}
	fixture.Prober.Set("https://signage.example.org:8443", supervisor.IdentityResult{}, errors.New("connection refused"))
	view, err = fixture.Supervisor.Network(context.Background())
	if err != nil || view.Certificate == nil || view.Certificate.State != "unreachable" {
		t.Fatalf("cached certificate survived the changed route: %+v, %v", view.Certificate, err)
	}
}
