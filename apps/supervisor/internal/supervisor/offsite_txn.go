package supervisor

import (
	"errors"
	"fmt"

	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/txn"
)

// offsiteSecrets are the stored credentials that a destination change
// replaces. The SFTP client key is never replaced by a destination change.
var offsiteSecrets = []string{secrets.ResticPassword, secrets.ResticKnownHosts, secrets.ResticS3}

// Phases of a destination change.
const (
	offsitePhaseCredentials = "credentials"
	offsitePhaseCommit      = "commit"
)

// offsiteRecord is the root-only journal of a destination change. The
// repository credentials are read from fixed secret names, so the record
// keeps the previous values until the destination record that matches the
// new values is stored. Before a commit decision, recovery restores
// Previous; after it, recovery stores Candidate.
type offsiteRecord struct {
	txn.Header
	// Previous maps each credential to its value before the change. A nil
	// value means the credential did not exist.
	Previous  map[string][]byte `json:"previous"`
	Candidate *OffsiteConfig    `json:"candidate,omitempty"`
}

func (s *Supervisor) offsiteJournal() *txn.Journal[*offsiteRecord] {
	return txn.NewJournal(txn.SecretRecord(s.secrets, secrets.OffsiteTransaction), func() *offsiteRecord { return &offsiteRecord{} })
}

// beginOffsite records the current credentials before the first one is
// replaced.
func (s *Supervisor) beginOffsite(jobID string) (*offsiteRecord, error) {
	record := &offsiteRecord{Header: txn.Header{ID: jobID, Kind: txnOffsite, JobID: jobID}, Previous: map[string][]byte{}}
	for _, name := range offsiteSecrets {
		value, err := s.secrets.Read(name)
		switch {
		case err == nil:
			record.Previous[name] = value
		case errors.Is(err, secrets.ErrNotFound):
			record.Previous[name] = nil
		default:
			return nil, &jobs.CodedError{Code: "secret_read_failed", Message: "A stored backup credential could not be read", Err: err}
		}
	}
	if err := s.offsiteJournal().Begin(record, offsitePhaseCredentials); err != nil {
		return nil, &jobs.CodedError{Code: "secret_write_failed", Message: "The backup credential change could not be recorded", Err: err}
	}
	return record, nil
}

// commitOffsite makes the change roll forward: after the decision,
// recovery stores the candidate destination with the new credentials.
func (s *Supervisor) commitOffsite(record *offsiteRecord, config OffsiteConfig) error {
	record.Candidate = &config
	if err := s.offsiteJournal().Decide(record, txn.Commit, offsitePhaseCommit); err != nil {
		record.Candidate = nil
		return err
	}
	return s.resolveOffsite(record)
}

// resolveOffsite finishes a destination change by its durable decision.
// Each step is idempotent, so recovery repeats it after any interruption.
func (s *Supervisor) resolveOffsite(record *offsiteRecord) error {
	if record.Decision == txn.Commit {
		if record.Candidate == nil {
			return fmt.Errorf("%w: a committed destination change has no destination", txn.ErrCorrupt)
		}
		if err := s.store.PutRecord(state.RecordBackupDestination, *record.Candidate); err != nil {
			return err
		}
		return s.offsiteJournal().Finish()
	}
	var restoreErr error
	for _, name := range offsiteSecrets {
		value, known := record.Previous[name]
		if !known {
			continue
		}
		var err error
		if value == nil {
			err = s.secrets.Remove(name)
			if errors.Is(err, secrets.ErrNotFound) {
				err = nil
			}
		} else {
			err = s.secrets.Replace(name, value)
		}
		if err != nil {
			restoreErr = errors.Join(restoreErr, fmt.Errorf("restore %s: %w", name, err))
		}
	}
	if restoreErr != nil {
		// Keep the journal: startup recovery tries again.
		return restoreErr
	}
	return s.offsiteJournal().Finish()
}

// RecoverOffsite resolves a destination change that a crash interrupted.
// It runs at startup before requests arrive.
func (s *Supervisor) RecoverOffsite() error {
	record, err := s.offsiteJournal().Load()
	if errors.Is(err, txn.ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	return s.resolveOffsite(record)
}

// pendingOffsite refuses other host changes while a destination change is
// not resolved: replication would open a repository with credentials that
// may belong to another one.
func (s *Supervisor) pendingOffsite() error {
	pending, err := s.offsiteJournal().Pending()
	if !pending {
		return nil
	}
	return &jobs.CodedError{Code: "offsite_pending", Message: "A backup destination change needs recovery. Restart the Supervisor or configure the destination again", Err: errors.Join(ErrTransactionPending, err)}
}
