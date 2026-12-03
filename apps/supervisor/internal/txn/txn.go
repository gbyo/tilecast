// Package txn holds the durable transaction primitives that every
// consequential Supervisor operation shares: a typed journal record with a
// phase and a commit decision, an immutable protected vault for the payload
// a rollback needs, and a guard that refuses new host changes while any
// transaction is unresolved.
//
// The package does not run steps, retry, or schedule anything. The job
// manager runs operations, and each operation keeps its own policy: which
// phases exist, what a rollback restores, and when a failure rolls forward.
// The primitives make three rules hold for all of them:
//
//  1. A record is written before the step its phase names, so after a crash
//     the phase says what may have happened.
//  2. A commit decision is durable before the first effect that a rollback
//     could not undo without losing acknowledged work, for example removing
//     a maintenance fence. After a commit decision, recovery rolls forward
//     only. A rollback decision is final in the same way.
//  3. Removing the record is the end of the transaction. Until then, other
//     host changes are refused.
package txn

import (
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// Decision is the durable outcome of a transaction before it finishes.
type Decision string

// Decisions. The zero value means the transaction can still roll back.
const (
	Undecided Decision = ""
	Commit    Decision = "commit"
	Rollback  Decision = "rollback"
)

// Errors of the journal.
var (
	// ErrNotFound answers a load when no transaction is recorded.
	ErrNotFound = errors.New("no transaction is recorded")
	// ErrExists answers Begin while a transaction is recorded.
	ErrExists = errors.New("a transaction is already recorded")
	// ErrDecided answers a decision that contradicts the recorded one.
	ErrDecided = errors.New("the transaction already has a different decision")
	// ErrCorrupt answers a record that cannot be decoded.
	ErrCorrupt = errors.New("the transaction record is not readable")
)

// Header is embedded in every transaction record. It contains no secret.
type Header struct {
	ID        string    `json:"id"`
	Kind      string    `json:"kind"`
	JobID     string    `json:"jobId,omitempty"`
	Phase     string    `json:"phase"`
	Decision  Decision  `json:"decision,omitempty"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// Head returns the header. Records implement Record by embedding Header.
func (h *Header) Head() *Header { return h }

// CanRollback reports whether recovery may still restore the previous
// state. It is false after a commit decision.
func (h *Header) CanRollback() bool { return h.Decision != Commit }

// Decide sets the decision. Deciding the same outcome twice succeeds;
// changing a decision fails.
func (h *Header) Decide(decision Decision) error {
	if decision != Commit && decision != Rollback {
		return fmt.Errorf("txn: invalid decision %q", decision)
	}
	if h.Decision != Undecided && h.Decision != decision {
		return fmt.Errorf("%w: recorded %s, requested %s", ErrDecided, h.Decision, decision)
	}
	h.Decision = decision
	return nil
}

// Record is a transaction record.
type Record interface {
	Head() *Header
}

// Backend stores the encoded record of one transaction kind durably. A
// successful Store or Remove has reached stable storage.
type Backend interface {
	Load() ([]byte, error)
	Store(raw []byte, create bool) error
	Remove() error
}

// Journal is the durable record of one transaction kind. At most one
// transaction of a kind exists at a time.
type Journal[R Record] struct {
	backend Backend
	now     func() time.Time
	// fresh returns an empty record to decode into.
	fresh func() R
}

// NewJournal returns a journal on backend. fresh returns a new, empty
// record value, for example func() *myRecord { return &myRecord{} }.
func NewJournal[R Record](backend Backend, fresh func() R) *Journal[R] {
	return &Journal[R]{backend: backend, now: func() time.Time { return time.Now().UTC() }, fresh: fresh}
}

// Load returns the recorded transaction, or ErrNotFound.
func (j *Journal[R]) Load() (R, error) {
	var zero R
	raw, err := j.backend.Load()
	if err != nil {
		return zero, err
	}
	record := j.fresh()
	if err := json.Unmarshal(raw, record); err != nil {
		return zero, fmt.Errorf("%w: %v", ErrCorrupt, err)
	}
	if record.Head().ID == "" || record.Head().Phase == "" {
		return zero, fmt.Errorf("%w: missing identity or phase", ErrCorrupt)
	}
	switch record.Head().Decision {
	case Undecided, Commit, Rollback:
	default:
		return zero, fmt.Errorf("%w: unknown decision %q", ErrCorrupt, record.Head().Decision)
	}
	return record, nil
}

// Pending reports whether a transaction is recorded. An unreadable record
// counts as pending: it must be repaired, not ignored.
func (j *Journal[R]) Pending() (bool, error) {
	_, err := j.backend.Load()
	if errors.Is(err, ErrNotFound) {
		return false, nil
	}
	return true, err
}

// Begin records a new transaction in phase. It fails with ErrExists when
// one is recorded.
func (j *Journal[R]) Begin(record R, phase string) error {
	head := record.Head()
	if head.ID == "" || head.Kind == "" || phase == "" {
		return errors.New("txn: a transaction needs an identity, a kind, and a phase")
	}
	if head.Decision != Undecided {
		return errors.New("txn: a new transaction cannot be decided")
	}
	now := j.now()
	if head.CreatedAt.IsZero() {
		head.CreatedAt = now
	}
	head.Phase, head.UpdatedAt = phase, now
	return j.store(record, true)
}

// Advance records that the transaction enters phase. It is written before
// the step that phase names starts.
func (j *Journal[R]) Advance(record R, phase string) error {
	if phase == "" {
		return errors.New("txn: empty phase")
	}
	head := record.Head()
	previous := head.Phase
	head.Phase, head.UpdatedAt = phase, j.now()
	if err := j.store(record, false); err != nil {
		head.Phase = previous
		return err
	}
	return nil
}

// Decide records a decision together with phase. On failure the record in
// memory keeps its previous decision, so the caller acts on what is
// durable.
func (j *Journal[R]) Decide(record R, decision Decision, phase string) error {
	head := record.Head()
	previousDecision, previousPhase := head.Decision, head.Phase
	if err := head.Decide(decision); err != nil {
		return err
	}
	if phase != "" {
		head.Phase = phase
	}
	head.UpdatedAt = j.now()
	if err := j.store(record, false); err != nil {
		head.Decision, head.Phase = previousDecision, previousPhase
		return err
	}
	return nil
}

// Finish removes the record. Removing a missing record succeeds.
func (j *Journal[R]) Finish() error { return j.backend.Remove() }

// Encode returns the encoded record. Backends that store the record
// together with other state, such as a desired generation, use it.
func Encode(record Record) ([]byte, error) { return json.Marshal(record) }

func (j *Journal[R]) store(record R, create bool) error {
	raw, err := json.Marshal(record)
	if err != nil {
		return err
	}
	return j.backend.Store(raw, create)
}
