package supervisor

import (
	"errors"

	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/txn"
)

// Transaction kinds that the guard knows. An operation that resolves its
// own transaction names its kind in pendingTransaction.
const (
	txnSettings     = "settings"
	txnNetwork      = "network"
	txnOffsite      = "offsite"
	txnUpdate       = "update"
	txnAdoption     = "adoption"
	txnDetach       = "detach"
	txnRecovery     = "recovery"
	txnLocalRestore = "local-restore"
	txnInstalled    = "installation"
)

// ErrTransactionPending answers a host change while an adoption, a
// detach, or an installation restore is not resolved, or after the
// installation was returned to Tilecast Container.
var ErrTransactionPending = errors.New("another host transaction is not resolved")

// guard lists every transaction that blocks other host changes. The order
// is the order of startup recovery, so the first error names what to
// resolve first.
func (s *Supervisor) guard() txn.Guard {
	return txn.Guard{
		{Name: txnInstalled, Pending: s.pendingDetached},
		{Name: txnAdoption, Pending: s.recordCheck(state.RecordAdoptionTransaction, "adoption_pending",
			"An adoption is in progress or needs recovery. Run tilecast-admin adopt recover")},
		{Name: txnDetach, Pending: s.recordCheck(state.RecordDetachTransaction, "detach_pending",
			"A return to Tilecast Container is in progress or needs recovery. Run tilecast-admin detach recover")},
		{Name: txnRecovery, Pending: s.recordCheck(state.RecordRecoveryTransaction, "recovery_pending",
			"An installation restore is in progress or needs recovery. Run tilecast-admin recovery recover")},
		{Name: txnLocalRestore, Pending: s.recordCheck(state.RecordLocalRestore, "restore_state_unknown",
			"An offline restore needs recovery. Run tilecast-admin repair")},
		{Name: txnUpdate, Pending: s.pendingUpdate},
		{Name: txnNetwork, Pending: s.pendingNetworkChange},
		{Name: txnSettings, Pending: s.pendingSettings},
		{Name: txnOffsite, Pending: s.pendingOffsite},
	}
}

// pendingTransaction returns the first unresolved transaction, ignoring the
// kinds in except.
func (s *Supervisor) pendingTransaction(except ...string) error {
	return s.guard().Require(except...)
}

// recordCheck reports a transaction recorded in the state file. An
// unreadable record counts as pending.
func (s *Supervisor) recordCheck(name, code, message string) func() error {
	return func() error {
		_, err := s.store.RawRecord(name)
		if errors.Is(err, state.ErrNotFound) {
			return nil
		}
		if err != nil {
			return &jobs.CodedError{Code: code, Message: message, Err: errors.Join(ErrTransactionPending, err)}
		}
		return &jobs.CodedError{Code: code, Message: message, Err: ErrTransactionPending}
	}
}

// pendingDetached refuses every host change after the installation was
// returned to Tilecast Container. The Container project owns the services.
func (s *Supervisor) pendingDetached() error {
	installation, err := s.store.Installation()
	if err != nil || installation.Method != state.MethodDetached {
		return nil
	}
	return &jobs.CodedError{Code: "installation_detached", Message: "This installation was returned to Tilecast Container. The Supervisor does not manage it", Err: ErrTransactionPending}
}

func (s *Supervisor) pendingSettings() error {
	_, err := s.secrets.Read(secrets.SettingsRollback)
	if errors.Is(err, secrets.ErrNotFound) {
		return nil
	}
	return &jobs.CodedError{Code: "rollback_failed", Message: "A previous change needs recovery. Run repair before making another change", Err: err}
}
