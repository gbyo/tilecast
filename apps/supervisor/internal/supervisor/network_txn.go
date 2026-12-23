package supervisor

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/proxy"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
)

// Phases of a network transaction.
const (
	PhaseApplying             = "applying"
	PhaseVerifying            = "verifying"
	PhaseAwaitingConfirmation = "awaiting-confirmation"
	PhaseCommitted            = "committed"
	PhaseRolledBack           = "rolled-back"
	PhaseRollbackFailed       = "rollback-failed"
	PhaseRejected             = "rejected"
)

// NetworkTransaction is the public state of a network change. It contains
// no secret.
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
	// Code explains a change that did not commit.
	Code      string       `json:"code,omitempty"`
	Message   string       `json:"message,omitempty"`
	Actor     *state.Actor `json:"actor,omitempty"`
	CreatedAt time.Time    `json:"createdAt"`
	UpdatedAt time.Time    `json:"updatedAt"`
}

// transactionRecord is the durable, root-only recovery record. It is
// written before anything on the host changes and removed when the change
// commits or the previous configuration is restored.
type transactionRecord struct {
	View NetworkTransaction `json:"view"`
	// Previous is the desired state to restore.
	Previous deployment.DesiredState `json:"previous"`
	// PreviousToken is the tunnel token before the change, when one
	// existed. TokenTouched says the change replaced or removed it.
	PreviousToken []byte `json:"previousToken,omitempty"`
	TokenTouched  bool   `json:"tokenTouched"`
}

func (s *Supervisor) readTransaction() (*transactionRecord, error) {
	raw, err := s.secrets.Read(secrets.NetworkTransaction)
	if errors.Is(err, secrets.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var record transactionRecord
	if err := json.Unmarshal(raw, &record); err != nil {
		return nil, errors.New("the network transaction record is not readable")
	}
	return &record, nil
}

func (s *Supervisor) writeTransaction(record *transactionRecord, create bool) error {
	record.View.UpdatedAt = time.Now().UTC()
	raw, err := json.Marshal(record)
	if err != nil {
		return err
	}
	if create {
		return s.secrets.Put(secrets.NetworkTransaction, raw)
	}
	return s.secrets.Replace(secrets.NetworkTransaction, raw)
}

// finishTransaction stores the outcome without secrets and removes the
// recovery record. Removing the record is the commit point of a change
// and the end of a rollback.
func (s *Supervisor) finishTransaction(record *transactionRecord, phase, code, message string) error {
	record.View.Phase, record.View.Code, record.View.Message = phase, code, message
	record.View.UpdatedAt = time.Now().UTC()
	if phase != PhaseAwaitingConfirmation {
		record.View.Deadline = nil
	}
	if err := s.store.PutNetworkResult(record.View); err != nil {
		s.logger.Warn("store network change result", "error", err)
	}
	if err := s.secrets.Remove(secrets.NetworkTransaction); err != nil {
		return err
	}
	// Cloudflare resources created for this change are kept when it
	// commits. A rollback removes them once the previous configuration is
	// applied, so that the connector has stopped.
	if phase == PhaseCommitted {
		s.cloudflareNetworkSettled(record.View.ID, true, "", "")
	}
	return nil
}

// pendingNetworkChange refuses other host changes while a network change
// is not committed.
func (s *Supervisor) pendingNetworkChange() error {
	record, err := s.readTransaction()
	if err != nil {
		return &jobs.CodedError{Code: "network_change_pending", Message: "A network change needs recovery. Run tilecast-admin network cancel", Err: err}
	}
	if record != nil {
		return &jobs.CodedError{Code: "network_change_pending", Message: "A network change is waiting for confirmation. Confirm or cancel it first"}
	}
	return nil
}

// decision is an Owner's answer to a change that waits for confirmation.
type decision struct {
	confirm bool
	result  chan error
}

func (s *Supervisor) waiter(id string, create bool) chan decision {
	s.networkMu.Lock()
	defer s.networkMu.Unlock()
	if s.waiters == nil {
		s.waiters = map[string]chan decision{}
	}
	if create {
		channel := make(chan decision)
		s.waiters[id] = channel
		return channel
	}
	return s.waiters[id]
}

func (s *Supervisor) dropWaiter(id string) {
	s.networkMu.Lock()
	defer s.networkMu.Unlock()
	delete(s.waiters, id)
}

// ChangeNetwork starts a network change. The job validates the proposal,
// keeps a recovery record, applies the new generation, verifies the real
// routes, waits for confirmation when the Studio address moves, and
// commits. On any failure, or when confirmation does not arrive in time,
// it restores the previous configuration.
func (s *Supervisor) ChangeNetwork(origin Origin, change NetworkChange) (state.Job, error) {
	current, err := s.store.Desired()
	if errors.Is(err, state.ErrNotFound) {
		return state.Job{}, ErrNoDeployment
	}
	if err != nil {
		return state.Job{}, err
	}
	if current.Number != change.Revision {
		return state.Job{}, fmt.Errorf("%w: the request was based on generation %d, the current one is %d", ErrRevisionConflict, change.Revision, current.Number)
	}
	if _, err := s.prepareNetwork(current, change); err != nil {
		return state.Job{}, err
	}
	if record, err := s.readTransaction(); err != nil || record != nil {
		return state.Job{}, ErrNetworkPending
	}
	return s.jobs.Start(jobs.Request{Kind: JobNetworkChange, Requester: origin.Requester, Actor: origin.Actor, Generation: current.Number}, func(ctx context.Context, report *jobs.Reporter) error {
		return s.runNetworkChange(ctx, report, origin, change, uuid.NewString())
	})
}

// runNetworkChange is the body of a network change job. A Cloudflare
// provisioning job runs it too, inside its own job, with a transaction ID
// it recorded before.
func (s *Supervisor) runNetworkChange(ctx context.Context, report *jobs.Reporter, origin Origin, change NetworkChange, transactionID string) error {
	if err := s.requireRecoveredSettings(); err != nil {
		return err
	}
	current, err := s.store.Desired()
	if err != nil {
		return err
	}
	if current.Number != change.Revision {
		return &jobs.CodedError{Code: "revision_conflict", Message: "The installation configuration changed while this change was waiting"}
	}
	next, err := s.prepareNetwork(current, change)
	if err != nil {
		return &jobs.CodedError{Code: "invalid_setting", Message: "The network settings are not valid", Err: err}
	}
	report.Phase("preflight", 5)
	checks := s.preflight(ctx, current.Desired, next)
	now := time.Now().UTC()
	record := &transactionRecord{
		View: NetworkTransaction{
			ID: transactionID, JobID: report.JobID(), Phase: PhaseApplying,
			PreviousGeneration: current.Number, PreviousOrigin: current.Desired.PublicURL, CandidateOrigin: next.PublicURL,
			RequiresConfirmation: requiresConfirmation(current.Desired, next), Checks: checks,
			Actor: origin.Actor, CreatedAt: now,
		},
		Previous: current.Desired,
	}
	for _, check := range checks {
		if check.Status == "fail" {
			record.View.Phase, record.View.Code = PhaseRejected, check.Code
			record.View.Message = check.Detail
			if err := s.store.PutNetworkResult(record.View); err != nil {
				s.logger.Warn("store network change result", "error", err)
			}
			return &jobs.CodedError{Code: "preflight_failed", Message: check.Detail}
		}
	}
	expected := s.loopbackIdentity(ctx, current.Desired)

	// The recovery record exists before the first host change.
	if token, err := s.readOptionalSecret(secrets.TunnelToken); err != nil {
		return &jobs.CodedError{Code: "secret_read_failed", Message: "The current tunnel token could not be read", Err: err}
	} else {
		record.PreviousToken = token
	}
	record.TokenTouched = change.TokenAction == TokenReplace || (next.Network.Remote.Mode != deployment.RemoteCloudflareTunnel && record.PreviousToken != nil)
	if err := s.writeTransaction(record, true); err != nil {
		return &jobs.CodedError{Code: "secret_write_failed", Message: "The recovery record could not be stored", Err: err}
	}
	if err := report.Checkpoint(CheckpointNetworkPrepared); err != nil {
		return err
	}

	apply := func() (state.Generation, error) {
		switch {
		case change.TokenAction == TokenReplace:
			if err := s.secrets.Replace(secrets.TunnelToken, []byte(change.Token)); err != nil {
				return state.Generation{}, &jobs.CodedError{Code: "secret_write_failed", Message: "The tunnel token could not be stored", Err: err}
			}
		case next.Network.Remote.Mode != deployment.RemoteCloudflareTunnel && record.PreviousToken != nil:
			if err := s.secrets.Remove(secrets.TunnelToken); err != nil {
				return state.Generation{}, &jobs.CodedError{Code: "secret_write_failed", Message: "The tunnel token could not be removed", Err: err}
			}
		}
		generation, err := s.store.PutDesiredAt(current.Number, next, "network settings changed")
		if err != nil {
			return state.Generation{}, &jobs.CodedError{Code: "state_write_failed", Message: "The new configuration could not be stored", Err: err}
		}
		record.View.CandidateGeneration = generation.Number
		if err := s.writeTransaction(record, false); err != nil {
			return generation, &jobs.CodedError{Code: "secret_write_failed", Message: "The recovery record could not be updated", Err: err}
		}
		if err := report.Generation(generation.Number); err != nil {
			return generation, err
		}
		if err := report.Checkpoint(CheckpointNetworkApplied); err != nil {
			return generation, err
		}
		return generation, nil
	}
	generation, err := apply()
	if err != nil {
		return s.rollbackNetwork(ctx, report, record, err)
	}
	return s.completeNetwork(ctx, report, record, generation, expected)
}

// completeNetwork applies, verifies, waits for confirmation, and commits a
// stored candidate generation. A resumed change after a restart enters
// here too.
func (s *Supervisor) completeNetwork(ctx context.Context, report *jobs.Reporter, record *transactionRecord, generation state.Generation, expected string) error {
	if err := s.reconcileWith(ctx, report, generation, false); err != nil {
		return s.rollbackNetwork(ctx, report, record, err)
	}
	report.Phase("verify-routes", 92)
	record.View.Phase = PhaseVerifying
	_ = s.writeTransaction(record, false)
	if expected == "" {
		expected = s.loopbackIdentity(ctx, generation.Desired)
	}
	checks, err := s.verifyRoutes(ctx, generation.Desired, expected)
	record.View.Checks = append(preflightOnly(record.View.Checks), checks...)
	if err != nil {
		return s.rollbackNetwork(ctx, report, record, err)
	}
	if err := report.Checkpoint(CheckpointNetworkVerified); err != nil {
		return s.rollbackNetwork(ctx, report, record, err)
	}
	if record.View.RequiresConfirmation {
		if err := s.awaitConfirmation(ctx, report, record); err != nil {
			// The durable confirmation record is resumed on startup.
			// An explicit cancellation or expiry still rolls back.
			if errors.Is(err, context.Canceled) && ctx.Err() != nil && record.View.Phase == PhaseAwaitingConfirmation {
				return err
			}
			return s.rollbackNetwork(ctx, report, record, err)
		}
	}
	if err := s.store.MarkApplied(generation.Number, true); err != nil {
		return s.rollbackNetwork(ctx, report, record, err)
	}
	if err := s.finishTransaction(record, PhaseCommitted, "", ""); err != nil {
		// Without the record, a failed removal is not a rollback reason:
		// the change is verified. Startup finds the record and asks again.
		return &jobs.CodedError{Code: "commit_failed", Message: "The change works, but it could not be recorded as committed. Run tilecast-admin network status", Err: err}
	}
	s.refreshDiscovery(context.WithoutCancel(ctx))
	return report.Checkpoint(CheckpointCommitted)
}

func preflightOnly(checks []NetworkCheck) []NetworkCheck {
	var out []NetworkCheck
	for _, check := range checks {
		switch check.ID {
		case "interfaces", "local-address", "proxy-address", "upstream-address", "discovery-interface", "port", "dns":
			out = append(out, check)
		}
	}
	return out
}

func (s *Supervisor) awaitConfirmation(ctx context.Context, report *jobs.Reporter, record *transactionRecord) error {
	deadline := time.Now().UTC().Add(s.confirmWindow)
	if record.View.Deadline != nil {
		deadline = *record.View.Deadline
	}
	record.View.Deadline = &deadline
	record.View.Phase = PhaseAwaitingConfirmation
	record.View.JobID = report.JobID()
	decisions := s.waiter(record.View.ID, true)
	defer s.dropWaiter(record.View.ID)
	if err := s.writeTransaction(record, false); err != nil {
		return &jobs.CodedError{Code: "secret_write_failed", Message: "The recovery record could not be updated", Err: err}
	}
	report.Phase("awaiting-confirmation", 95)
	timer := time.NewTimer(time.Until(deadline))
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-timer.C:
			return &jobs.CodedError{Code: "confirmation_expired", Message: "Nobody confirmed the change from the new address in time, so the previous settings were restored"}
		case answer := <-decisions:
			if !answer.confirm {
				answer.result <- nil
				return &jobs.CodedError{Code: "cancelled", Message: "The change was cancelled, so the previous settings were restored"}
			}
			answer.result <- nil
			return report.Checkpoint(CheckpointNetworkConfirmed)
		}
	}
}

// ConfirmNetwork commits a change that waits for confirmation. The origin
// must be the new Studio address: the Server reports the Origin of the
// browser request, which proves that an Owner reached Studio there.
func (s *Supervisor) ConfirmNetwork(id, observedOrigin string) error {
	record, err := s.readTransaction()
	if err != nil {
		return err
	}
	if record == nil || record.View.ID != id {
		return ErrNoNetworkChange
	}
	if record.View.Phase != PhaseAwaitingConfirmation {
		return ErrNotReady
	}
	if observedOrigin != record.View.CandidateOrigin {
		return ErrWrongOrigin
	}
	return s.decide(id, true)
}

// CancelNetwork restores the previous configuration of a pending change.
func (s *Supervisor) CancelNetwork(id string) error {
	record, err := s.readTransaction()
	if err != nil {
		return err
	}
	if record == nil || (id != "" && record.View.ID != id) {
		return ErrNoNetworkChange
	}
	if record.View.Phase != PhaseAwaitingConfirmation {
		return ErrNotReady
	}
	return s.decide(record.View.ID, false)
}

func (s *Supervisor) decide(id string, confirm bool) error {
	channel := s.waiter(id, false)
	if channel == nil {
		return ErrNotReady
	}
	answer := decision{confirm: confirm, result: make(chan error, 1)}
	select {
	case channel <- answer:
		return <-answer.result
	case <-time.After(5 * time.Second):
		return ErrNotReady
	}
}

// rollbackNetwork restores the previous token and desired state, then
// applies them. Once both are durable, the transaction is resolved even
// if applying fails: startup reconcile or repair applies them later.
func (s *Supervisor) rollbackNetwork(ctx context.Context, report *jobs.Reporter, record *transactionRecord, cause error) error {
	code, message := failureOf(cause)
	report.Phase("rollback", 96)
	restoreErr := s.restoreNetwork(record)
	if restoreErr != nil {
		_ = report.Checkpoint(CheckpointRollbackFailed)
		record.View.Phase, record.View.Code = PhaseRollbackFailed, code
		_ = s.writeTransaction(record, false)
		return &jobs.CodedError{Code: "rollback_failed", Message: "The network change failed and the previous settings could not be restored. Run tilecast-admin network cancel on the host", Err: errors.Join(cause, restoreErr)}
	}
	if err := s.finishTransaction(record, PhaseRolledBack, code, message); err != nil {
		s.logger.Error("remove network recovery record", "error", err)
	}
	applyCtx := context.WithoutCancel(ctx)
	restored, err := s.store.Desired()
	if err == nil {
		err = s.reconcileWith(applyCtx, report, restored, true)
	}
	s.cloudflareNetworkSettled(record.View.ID, false, code, message)
	if err != nil {
		_ = report.Checkpoint(CheckpointRollbackFailed)
		return &jobs.CodedError{Code: "rollback_failed", Message: "The previous network settings were restored but could not be applied yet. Run repair", Err: errors.Join(cause, err)}
	}
	s.refreshDiscovery(applyCtx)
	_ = report.Checkpoint(CheckpointNetworkRolledBack)
	return &jobs.CodedError{Code: code, Message: message, Err: cause}
}

// restoreNetwork writes back the previous token and desired state.
func (s *Supervisor) restoreNetwork(record *transactionRecord) error {
	if record.TokenTouched {
		var err error
		if len(record.PreviousToken) > 0 {
			err = s.secrets.Replace(secrets.TunnelToken, record.PreviousToken)
		} else {
			err = s.secrets.Remove(secrets.TunnelToken)
		}
		if err != nil {
			return err
		}
	}
	current, err := s.store.Desired()
	if err != nil {
		return err
	}
	if current.Number == record.View.PreviousGeneration {
		return nil
	}
	_, err = s.store.PutDesiredAt(current.Number, record.Previous, fmt.Sprintf("rollback of network change %s", record.View.ID))
	return err
}

func failureOf(err error) (string, string) {
	var coded *jobs.CodedError
	var route *RouteFailure
	switch {
	case errors.As(err, &route):
		return route.Code, route.Detail + " The previous settings were restored."
	case errors.As(err, &coded):
		return coded.Code, coded.Message
	case errors.Is(err, context.Canceled):
		return "interrupted", "The Supervisor stopped during the change, so the previous settings were restored."
	default:
		return "network_change_failed", "The network change failed, so the previous settings were restored."
	}
}

// RecoverNetwork resolves an uncommitted change before the Supervisor
// accepts requests. A change that waits for confirmation and has time left
// resumes; anything else is restored to the previous configuration.
func (s *Supervisor) RecoverNetwork() error {
	record, err := s.readTransaction()
	if err != nil || record == nil {
		return err
	}
	current, err := s.store.Desired()
	if err != nil {
		return err
	}
	if record.View.Phase == PhaseAwaitingConfirmation && record.View.Deadline != nil && time.Now().Before(*record.View.Deadline) &&
		current.Number == record.View.CandidateGeneration {
		s.networkMu.Lock()
		s.resume = record
		s.networkMu.Unlock()
		s.logger.Info("network change waits for confirmation", "transaction", record.View.ID, "deadline", record.View.Deadline)
		return nil
	}
	code, message := "interrupted", "The Supervisor restarted during the network change, so the previous settings were restored."
	if record.View.Phase == PhaseAwaitingConfirmation {
		code, message = "confirmation_expired", "Nobody confirmed the change from the new address in time, so the previous settings were restored."
	}
	if err := s.restoreNetwork(record); err != nil {
		return fmt.Errorf("restore the network settings of change %s: %w", record.View.ID, err)
	}
	s.logger.Warn("restored the previous network settings", "transaction", record.View.ID, "phase", record.View.Phase)
	if err := s.finishTransaction(record, PhaseRolledBack, code, message); err != nil {
		return err
	}
	s.cloudflareNetworkSettled(record.View.ID, false, code, message)
	return nil
}

// resumeNetwork starts the job that continues a change found at startup.
func (s *Supervisor) resumeNetwork() (bool, error) {
	s.networkMu.Lock()
	record := s.resume
	s.resume = nil
	s.networkMu.Unlock()
	if record == nil {
		return false, nil
	}
	generation, err := s.store.Generation(record.View.CandidateGeneration)
	if err != nil {
		return true, err
	}
	_, err = s.jobs.Start(jobs.Request{Kind: JobNetworkResume, Requester: RequesterSupervisor, Actor: record.View.Actor, Generation: generation.Number}, func(ctx context.Context, report *jobs.Reporter) error {
		return s.completeNetwork(ctx, report, record, generation, "")
	})
	if err != nil {
		s.networkMu.Lock()
		s.resume = record
		s.networkMu.Unlock()
	}
	return true, err
}

// ResetNetwork is the local escape hatch of tilecast-admin. It turns off
// remote access and keeps or sets one local address, without a
// confirmation step, because a local administrator runs it on the host.
// A pending change is restored first.
func (s *Supervisor) ResetNetwork(origin Origin, address string, port int) (state.Job, error) {
	return s.ResetNetworkContext(context.Background(), origin, address, port, false)
}

// ResetNetworkContext lets a local caller cancel the wait for a prior
// transaction without starting another maintenance operation.
func (s *Supervisor) ResetNetworkContext(ctx context.Context, origin Origin, address string, port int, loopbackOnly bool) (state.Job, error) {
	// Validate explicit input before cancelling a pending change.
	if loopbackOnly && (address != "" || port != 0) {
		return state.Job{}, fmt.Errorf("%w: loopback-only recovery cannot specify an address or port", deployment.ErrInvalid)
	}
	if address != "" {
		requested := deployment.Network{
			RecoveryPort: deployment.DefaultRecoveryPort,
			Local:        deployment.LocalAccess{Enabled: true, Address: address, Port: port},
			Remote:       deployment.RemoteAccess{Mode: deployment.RemoteNone},
		}
		if err := requested.Validate(); err != nil {
			return state.Job{}, err
		}
	}
	if err := s.cancelNetworkForReset(ctx); err != nil {
		return state.Job{}, err
	}
	current, err := s.store.Desired()
	if errors.Is(err, state.ErrNotFound) {
		return state.Job{}, ErrNoDeployment
	}
	if err != nil {
		return state.Job{}, err
	}
	previous := current.Desired
	if record, err := s.readTransaction(); err != nil {
		return state.Job{}, err
	} else if record != nil {
		previous = record.Previous
	}
	network, legacy := previous.EffectiveNetwork()
	reset := deployment.Network{RecoveryPort: network.RecoveryPort, Remote: deployment.RemoteAccess{Mode: deployment.RemoteNone}}
	if address != "" {
		reset.Local = deployment.LocalAccess{Enabled: true, Address: address, Port: port}
	} else if !loopbackOnly && network.Local.Enabled {
		reset.Local = network.Local
		// Schema 1 permitted names that Players cannot use over HTTP.
		// Keep a compatible LAN binding without its legacy hostname.
		if legacy && reset.Local.Hostname != "" {
			if err := deployment.ValidateHostname(reset.Local.Hostname, true); err != nil || !strings.HasSuffix(reset.Local.Hostname, ".local") {
				reset.Local.Hostname = ""
			}
		}
	}
	// Discovery stays as it was when a local address remains. A new
	// address advertises on the interface that holds it.
	reset.Discovery = deployment.Discovery{Enabled: network.Discovery.Enabled && reset.Local.Enabled}
	if reset.Discovery.Enabled && address == "" {
		reset.Discovery.Interface = network.Discovery.Interface
	}
	if err := reset.Validate(); err != nil {
		if address == "" && !loopbackOnly {
			return state.Job{}, fmt.Errorf("%w; use --loopback-only to recover without the current LAN settings", err)
		}
		return state.Job{}, err
	}
	return s.jobs.Start(jobs.Request{Kind: JobNetworkRestore, Requester: origin.Requester, Actor: origin.Actor, Generation: current.Number}, func(ctx context.Context, report *jobs.Reporter) error {
		if err := s.pendingTransaction(txnNetwork, txnSettings); err != nil {
			return err
		}
		if record, err := s.readTransaction(); err != nil {
			return err
		} else if record != nil {
			if err := s.restoreNetwork(record); err != nil {
				return &jobs.CodedError{Code: "rollback_failed", Message: "The pending network change could not be restored", Err: err}
			}
			if err := s.finishTransaction(record, PhaseRolledBack, "cancelled", "A local administrator reset the network settings."); err != nil {
				return err
			}
			s.cloudflareNetworkSettled(record.View.ID, false, "cancelled", "A local administrator reset the network settings.")
		}
		current, err := s.store.Desired()
		if err != nil {
			return err
		}
		next := current.Desired.WithNetwork(reset)
		if err := next.Validate(); err != nil {
			return &jobs.CodedError{Code: "invalid_setting", Message: "The local network settings are not valid", Err: err}
		}
		// Recovery must not replace a working generation with a binding
		// the host cannot publish. Use the same host and port checks as
		// the wizard, and fail closed when interface ownership is unknown.
		checks := s.preflight(ctx, current.Desired, next)
		for _, check := range checks {
			if check.Status == "fail" || (reset.Local.Enabled && check.Code == "interfaces_unreadable") {
				return &jobs.CodedError{Code: "preflight_failed", Message: check.Detail}
			}
		}
		expected := s.loopbackIdentity(ctx, current.Desired)
		token, err := s.readOptionalSecret(secrets.TunnelToken)
		if err != nil {
			return err
		}
		record := &transactionRecord{
			View: NetworkTransaction{
				ID: uuid.NewString(), JobID: report.JobID(), Phase: PhaseApplying,
				PreviousGeneration: current.Number, PreviousOrigin: current.Desired.PublicURL,
				CandidateOrigin: next.PublicURL, Checks: checks, Actor: origin.Actor,
				CreatedAt: time.Now().UTC(),
			},
			Previous: current.Desired, PreviousToken: token, TokenTouched: token != nil,
		}
		if err := s.writeTransaction(record, true); err != nil {
			return err
		}
		if err := report.Checkpoint(CheckpointNetworkPrepared); err != nil {
			return s.rollbackNetwork(ctx, report, record, err)
		}
		if err := s.secrets.Remove(secrets.TunnelToken); err != nil {
			return s.rollbackNetwork(ctx, report, record, err)
		}
		generation, err := s.store.PutDesiredAt(current.Number, next, "network reset by a local administrator")
		if err != nil {
			return s.rollbackNetwork(ctx, report, record, err)
		}
		record.View.CandidateGeneration = generation.Number
		if err := s.writeTransaction(record, false); err != nil {
			return s.rollbackNetwork(ctx, report, record, err)
		}
		if err := report.Generation(generation.Number); err != nil {
			return s.rollbackNetwork(ctx, report, record, err)
		}
		if err := report.Checkpoint(CheckpointNetworkApplied); err != nil {
			return s.rollbackNetwork(ctx, report, record, err)
		}
		return s.completeNetwork(ctx, report, record, generation, expected)
	})
}

// cancelNetworkForReset waits only for the network job that was active
// when reset was requested. A confirmation wait is cancelled rather than
// waiting for its deadline. The maintenance lock is released only after
// rollback has finished and its job has been recorded.
func (s *Supervisor) cancelNetworkForReset(ctx context.Context) error {
	id := s.jobs.Running()
	if id == "" {
		return ctx.Err()
	}
	job, err := s.store.Job(id)
	if err != nil {
		return err
	}
	if job.Kind != JobNetworkChange && job.Kind != JobNetworkResume {
		return fmt.Errorf("%w: job %s", jobs.ErrBusy, id)
	}

	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	cancelled := false
	for s.jobs.Running() == id {
		if err := ctx.Err(); err != nil {
			return err
		}
		if !cancelled {
			record, err := s.readTransaction()
			if err != nil {
				return err
			}
			if record != nil && record.View.JobID == id && record.View.Phase == PhaseAwaitingConfirmation {
				err := s.CancelNetwork(record.View.ID)
				switch {
				case err == nil:
					cancelled = true
				case errors.Is(err, ErrNotReady), errors.Is(err, ErrNoNetworkChange):
					// Confirmation or expiry may have won the race.
				default:
					return err
				}
			}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
	}
	return ctx.Err()
}

// loopbackIdentity reads the installation ID through the recovery binding.
func (s *Supervisor) loopbackIdentity(ctx context.Context, desired deployment.DesiredState) string {
	probeCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	result, err := s.prober.Identity(probeCtx, IdentityRequest{Origin: serverURL(desired), AllowLoopback: true})
	if err != nil || result.Status != 200 || result.Product != "tilecast" {
		return ""
	}
	return result.InstallationID
}

// verifyRoutes checks every route the configuration promises. A route
// check reaches only addresses and names in the validated settings, and
// retries for up to routeWait while a certificate is issued or a tunnel
// connects.
func (s *Supervisor) verifyRoutes(ctx context.Context, desired deployment.DesiredState, installationID string) ([]NetworkCheck, error) {
	network, _ := desired.EffectiveNetwork()
	var checks []NetworkCheck
	type route struct {
		id, name string
		request  IdentityRequest
		gate     bool
	}
	var routes []route
	if network.Local.Enabled {
		dial := netip.AddrPortFrom(netip.MustParseAddr(network.Local.Address), uint16(network.Local.Port)).String()
		routes = append(routes, route{"route-local", "http://" + dial, IdentityRequest{
			Origin: network.LocalPlayerOrigin(),
			Dial:   dial,
		}, true})
		// The direct binding may work even when the name advertised to
		// Players is broken. Verify the actual hostname route as well.
		if network.Local.Hostname != "" {
			routes = append(routes, route{"route-local", network.LocalPlayerOrigin(), IdentityRequest{
				Origin: network.LocalPlayerOrigin(),
			}, true})
		}
	}
	switch network.Remote.Mode {
	case deployment.RemoteManagedHTTPS:
		routes = append(routes,
			route{"route-proxy", network.StudioOrigin(), IdentityRequest{
				Origin: network.StudioOrigin(),
				Dial:   netip.AddrPortFrom(netip.MustParseAddr(network.Remote.ProxyAddresses[0]), uint16(s.proxyHTTPSPort())).String(),
			}, true},
			// Many routers do not loop a public address back to the LAN,
			// so a failure here is a warning. The confirmation from the new
			// address proves the public route.
			route{"route-public", network.StudioOrigin(), IdentityRequest{Origin: network.StudioOrigin()}, false})
	case deployment.RemoteCloudflareTunnel:
		routes = append(routes, route{"route-public", network.StudioOrigin(), IdentityRequest{Origin: network.StudioOrigin()}, true})
	case deployment.RemoteExternalProxy:
		upstream := network.ExternalUpstream()
		upstreamOrigin := "http://" + netip.AddrPortFrom(netip.MustParseAddr(upstream.Address), uint16(upstream.Port)).String()
		routes = append(routes,
			route{"route-upstream", upstreamOrigin, IdentityRequest{Origin: upstreamOrigin, Dial: netip.AddrPortFrom(netip.MustParseAddr(upstream.Address), uint16(upstream.Port)).String()}, true},
			route{"route-public", network.StudioOrigin(), IdentityRequest{Origin: network.StudioOrigin()}, true})
	}
	if len(routes) == 0 {
		// Host-only recovery must verify the installation identity, not
		// merely the readiness of a container.
		routes = append(routes, route{"route-local", network.StudioOrigin(), IdentityRequest{
			Origin: network.StudioOrigin(), AllowLoopback: true,
		}, true})
	}
	var failure error
	for _, candidate := range routes {
		// A direct binding answers as soon as the Server is ready; the
		// public route may wait for a certificate or the tunnel.
		wait := min(30*time.Second, s.routeWait)
		if candidate.id == "route-public" || candidate.id == "route-proxy" {
			wait = s.routeWait
		}
		result, failed := s.checkRoute(ctx, candidate.name, candidate.request, installationID, wait)
		check := NetworkCheck{ID: candidate.id, Status: "pass", Code: "route_ok", Value: candidate.name}
		if failed != nil {
			check.Code, check.Detail = failed.Code, failed.Detail
			check.Status = "warn"
			if candidate.gate {
				check.Status = "fail"
				if failure == nil {
					failure = failed
				}
			}
		}
		if result.Certificate != nil {
			check.Detail = "Certificate valid until " + result.Certificate.NotAfter.UTC().Format(time.RFC3339)
		}
		checks = append(checks, check)
		if failure != nil {
			break
		}
	}
	return checks, failure
}

func (s *Supervisor) checkRoute(ctx context.Context, name string, request IdentityRequest, installationID string, wait time.Duration) (IdentityResult, *RouteFailure) {
	deadline := time.Now().Add(wait)
	for {
		probeCtx, cancel := context.WithTimeout(ctx, probeTimeout)
		result, err := s.prober.Identity(probeCtx, request)
		cancel()
		failed := classifyRoute(name, result, err, installationID)
		if failed == nil || ctx.Err() != nil || time.Now().After(deadline) {
			return result, failed
		}
		select {
		case <-ctx.Done():
			return result, failed
		case <-time.After(s.routeRetry):
		}
	}
}

// certificate measures the certificate of the Studio origin, at most once
// every five minutes.
func (s *Supervisor) certificate(ctx context.Context, network deployment.Network, generation uint64) *CertificateStatus {
	s.networkMu.Lock()
	cached := s.certCache
	cachedGeneration := s.certCacheGeneration
	s.networkMu.Unlock()
	if cached != nil && cachedGeneration == generation && cached.Hostname == network.Remote.Hostname && time.Since(cached.CheckedAt) < 5*time.Minute {
		copy := *cached
		return &copy
	}
	request := IdentityRequest{Origin: network.StudioOrigin()}
	if network.Remote.Mode == deployment.RemoteManagedHTTPS {
		request.Dial = netip.AddrPortFrom(netip.MustParseAddr(network.Remote.ProxyAddresses[0]), uint16(s.proxyHTTPSPort())).String()
	}
	probeCtx, cancel := context.WithTimeout(ctx, probeTimeout)
	result, err := s.prober.Identity(probeCtx, request)
	cancel()
	status := &CertificateStatus{Hostname: network.Remote.Hostname, CheckedAt: time.Now().UTC()}
	switch {
	case err != nil:
		failed := classifyRoute(network.Remote.Hostname, result, err, "")
		status.State, status.Detail = "unreachable", failed.Detail
		if failed.Code == "tls_invalid" {
			status.State = "invalid"
		}
	default:
		status.State = certificateState(result.Certificate, time.Now())
		if result.Certificate != nil {
			status.NotAfter = result.Certificate.NotAfter.UTC()
			status.Issuer = result.Certificate.Issuer.CommonName
			if len(result.Certificate.Issuer.Organization) > 0 {
				status.Issuer = result.Certificate.Issuer.Organization[0]
			}
		}
	}
	s.networkMu.Lock()
	s.certCache = status
	s.certCacheGeneration = generation
	s.networkMu.Unlock()
	copy := *status
	return &copy
}

// loadProxy loads the configuration of the managed proxy for a desired
// state. Caddy validates it and keeps the running configuration when it
// refuses the new one.
func (s *Supervisor) loadProxy(ctx context.Context, desired deployment.DesiredState) error {
	if desired.Network == nil || desired.Network.Remote.Mode != deployment.RemoteManagedHTTPS {
		return nil
	}
	config, err := proxy.Config(*desired.Network, s.proxyIssuer)
	if err != nil {
		return err
	}
	client := proxy.NewClient(s.policy.ProxyAdminDir + "/admin.sock")
	deadline := time.Now().Add(60 * time.Second)
	for {
		err = client.Load(ctx, config)
		if err == nil || errors.Is(err, proxy.ErrRejected) || time.Now().After(deadline) {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Second):
		}
	}
}
