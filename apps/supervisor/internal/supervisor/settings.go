package supervisor

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
)

// Job kinds of the settings operations.
const (
	JobEmailSettings    = "email-settings"
	JobServerCredential = "server-credential"
)

// Checkpoints of a settings change.
const (
	CheckpointSecretStored   = "secret-stored"
	CheckpointGenerationSet  = "generation-stored"
	CheckpointRolledBack     = "rolled-back"
	CheckpointRollbackFailed = "rollback-failed"
)

// ErrRevisionConflict answers a change based on a deployment generation
// that is no longer the desired one.
var ErrRevisionConflict = state.ErrRevisionConflict

// EmailView is the mail relay configuration without the password. The
// revision is the desired generation it was read from.
type EmailView struct {
	Revision uint64                    `json:"revision"`
	Email    *deployment.EmailSettings `json:"email"`
}

// Email returns the configured mail relay.
func (s *Supervisor) Email() (EmailView, error) {
	generation, err := s.store.Desired()
	if errors.Is(err, state.ErrNotFound) {
		return EmailView{}, ErrNoDeployment
	}
	if err != nil {
		return EmailView{}, err
	}
	return EmailView{Revision: generation.Number, Email: generation.Desired.Email}, nil
}

// PasswordAction says what to do with the stored mail password.
type PasswordAction string

const (
	PasswordKeep    PasswordAction = "keep"
	PasswordReplace PasswordAction = "replace"
	PasswordClear   PasswordAction = "clear"
)

// EmailChange is a request to change the mail relay. Email nil turns email
// off and removes the password.
type EmailChange struct {
	Revision uint64
	Email    *deployment.EmailSettings
	Password PasswordAction
	// NewPassword is used only with PasswordReplace. It is written to the
	// secret file and never stored anywhere else.
	NewPassword string
}

// prepare validates the change against the current generation and returns
// the next desired state.
func (c EmailChange) prepare(current deployment.DesiredState) (deployment.DesiredState, error) {
	next := current
	switch c.Password {
	case PasswordKeep, PasswordClear:
		if c.NewPassword != "" {
			return next, fmt.Errorf("%w: a password is sent only to replace the stored one", deployment.ErrInvalid)
		}
	case PasswordReplace:
		if err := deployment.ValidateEmailPassword(c.NewPassword); err != nil {
			return next, err
		}
		if c.Email == nil {
			return next, fmt.Errorf("%w: a mail password needs a mail server", deployment.ErrInvalid)
		}
	default:
		return next, fmt.Errorf("%w: password must be keep, replace, or clear", deployment.ErrInvalid)
	}
	if c.Email == nil {
		next.Email = nil
		return next, next.Validate()
	}
	email := *c.Email
	switch c.Password {
	case PasswordKeep:
		email.PasswordSet = current.Email != nil && current.Email.PasswordSet
	case PasswordReplace:
		email.PasswordSet = true
	case PasswordClear:
		email.PasswordSet = false
	}
	next.Email = &email
	return next, next.Validate()
}

// UpdateEmail changes the mail relay in a maintenance job. The job stores
// the password secret, then a new generation, then reconciles and waits
// for the Server to be ready. When the Server does not become ready, the
// job restores the previous password and generation and reconciles again,
// so a failed change does not intentionally leave the new settings active.
func (s *Supervisor) UpdateEmail(origin Origin, change EmailChange) (state.Job, error) {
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
	_, err = change.prepare(current.Desired)
	if err != nil {
		return state.Job{}, err
	}
	return s.jobs.Start(jobs.Request{Kind: JobEmailSettings, Requester: origin.Requester, Actor: origin.Actor, Generation: current.Number}, func(ctx context.Context, report *jobs.Reporter) error {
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
		next, err := change.prepare(current.Desired)
		if err != nil {
			return err
		}
		report.Phase("prepare", 5)
		rollback, err := s.beginSettingsChange(secrets.SMTPPassword, current.Number)
		if err != nil {
			return err
		}
		apply := func() error {
			switch change.Password {
			case PasswordReplace:
				err = s.secrets.Replace(secrets.SMTPPassword, []byte(change.NewPassword))
			case PasswordClear:
				err = s.secrets.Remove(secrets.SMTPPassword)
			}
			if err == nil && change.Email == nil {
				err = s.secrets.Remove(secrets.SMTPPassword)
			}
			if err != nil {
				return &jobs.CodedError{Code: "secret_write_failed", Message: "The mail password could not be stored", Err: err}
			}
			if err := report.Checkpoint(CheckpointSecretStored); err != nil {
				return err
			}
			generation, err := s.store.PutDesiredAt(current.Number, next, "email settings changed")
			if err != nil {
				if errors.Is(err, state.ErrRevisionConflict) {
					return &jobs.CodedError{Code: "revision_conflict", Message: "The installation configuration changed while this change was waiting", Err: err}
				}
				return &jobs.CodedError{Code: "state_write_failed", Message: "The new configuration could not be stored", Err: err}
			}
			if err := report.Checkpoint(CheckpointGenerationSet); err != nil {
				return err
			}
			return s.reconcile(ctx, report, generation)
		}
		return s.finishSettingsChange(ctx, report, rollback, apply())
	})
}

func (s *Supervisor) readOptionalSecret(name string) ([]byte, error) {
	value, err := s.secrets.Read(name)
	if errors.Is(err, secrets.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return value, nil
}

// settingsRollback is stored only in the protected secret directory, before
// either the desired generation or the active secret changes.
type settingsRollback struct {
	Name       string `json:"name"`
	Value      []byte `json:"value"`
	Generation uint64 `json:"generation"`
}

func (s *Supervisor) beginSettingsChange(name string, generation uint64) (settingsRollback, error) {
	value, err := s.readOptionalSecret(name)
	if err != nil {
		return settingsRollback{}, &jobs.CodedError{Code: "secret_read_failed", Message: "The current secret could not be read", Err: err}
	}
	rollback := settingsRollback{Name: name, Value: value, Generation: generation}
	raw, err := json.Marshal(rollback)
	if err != nil {
		return settingsRollback{}, err
	}
	if err := s.secrets.Put(secrets.SettingsRollback, raw); err != nil {
		return settingsRollback{}, &jobs.CodedError{Code: "secret_write_failed", Message: "The recovery record could not be stored", Err: err}
	}
	return rollback, nil
}

// Other maintenance operations must not change the host while a prior
// transaction needs recovery. Repair is the operation that restores it and
// applies the recovered generation.
func (s *Supervisor) requireRecoveredSettings() error {
	if err := s.pendingNetworkChange(); err != nil {
		return err
	}
	if err := s.pendingUpdate(); err != nil {
		return err
	}
	_, err := s.secrets.Read(secrets.SettingsRollback)
	if errors.Is(err, secrets.ErrNotFound) {
		return nil
	}
	return &jobs.CodedError{Code: "rollback_failed", Message: "A previous change needs recovery. Run repair before making another change", Err: err}
}

// RecoverSettings restores an uncommitted change before accepting new work.
// Startup reconcile then applies the restored generation.
func (s *Supervisor) RecoverSettings() error {
	if err := s.recoverOffsite(); err != nil {
		return err
	}
	raw, err := s.secrets.Read(secrets.SettingsRollback)
	if errors.Is(err, secrets.ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	var rollback settingsRollback
	if err := json.Unmarshal(raw, &rollback); err != nil {
		return errors.New("invalid settings recovery record")
	}
	return s.restoreSettings(rollback)
}

func (s *Supervisor) restoreSettings(rollback settingsRollback) error {
	if rollback.Name != secrets.SMTPPassword && rollback.Name != secrets.ServerCredential {
		return errors.New("invalid settings recovery secret")
	}
	previous, err := s.store.Generation(rollback.Generation)
	if err != nil {
		return err
	}
	current, err := s.store.Desired()
	if err != nil {
		return err
	}
	if len(rollback.Value) != 0 {
		err = s.secrets.Replace(rollback.Name, rollback.Value)
	} else {
		err = s.secrets.Remove(rollback.Name)
	}
	if err != nil {
		return err
	}
	if current.Number != previous.Number {
		if _, err := s.store.PutDesiredAt(current.Number, previous.Desired, fmt.Sprintf("rollback of generation %d", current.Number)); err != nil {
			return err
		}
	}
	return s.secrets.Remove(secrets.SettingsRollback)
}

func (s *Supervisor) finishSettingsChange(ctx context.Context, report *jobs.Reporter, rollback settingsRollback, applyErr error) error {
	if applyErr == nil {
		// Readiness and all checkpoints succeeded. Removing the durable
		// record commits the change.
		// If unlink or directory sync fails after readiness, do not
		// attempt a new rollback without a durable recovery record.
		return s.secrets.Remove(secrets.SettingsRollback)
	}
	report.Phase("rollback", 95)
	err := s.restoreSettings(rollback)
	if err == nil && ctx.Err() == nil {
		var restored state.Generation
		restored, err = s.store.Desired()
		if err == nil {
			err = s.reconcile(ctx, report, restored)
		}
	}
	if err != nil {
		_ = report.Checkpoint(CheckpointRollbackFailed)
		return &jobs.CodedError{Code: "rollback_failed", Message: "The change failed and the previous configuration could not be restored. Run repair from Studio or tilecast-admin repair", Err: errors.Join(applyErr, err)}
	}
	if ctx.Err() != nil {
		return ctx.Err() // Startup will reconcile the restored generation.
	}
	_ = report.Checkpoint(CheckpointRolledBack)
	return &jobs.CodedError{Code: "change_rolled_back", Message: "The change failed, so the previous settings were restored", Err: applyErr}
}

// RotateServerCredential replaces the Server credential and recreates the
// Server with the new file. The old credential stops working as soon as
// the file is replaced. Only a local administrator can request it.
func (s *Supervisor) RotateServerCredential(origin Origin) (state.Job, error) {
	generation, err := s.store.Desired()
	if errors.Is(err, state.ErrNotFound) {
		return state.Job{}, ErrNoDeployment
	}
	if err != nil {
		return state.Job{}, err
	}
	return s.jobs.Start(jobs.Request{Kind: JobServerCredential, Requester: origin.Requester, Actor: origin.Actor, Generation: generation.Number}, func(ctx context.Context, report *jobs.Reporter) error {
		if err := s.requireRecoveredSettings(); err != nil {
			return err
		}
		generation, err := s.store.Desired()
		if err != nil {
			return err
		}
		if err := report.Generation(generation.Number); err != nil {
			return err
		}
		report.Phase("server-credential", 1)
		if _, err := s.secrets.Ensure(secrets.ServerCredential, 32); err != nil {
			return err
		}
		token, err := secrets.NewToken(32)
		if err != nil {
			return err
		}
		rollback, err := s.beginSettingsChange(secrets.ServerCredential, generation.Number)
		if err != nil {
			return err
		}
		apply := func() error {
			if err := s.secrets.Replace(secrets.ServerCredential, token); err != nil {
				return &jobs.CodedError{Code: "secret_write_failed", Message: "The Server credential could not be stored", Err: err}
			}
			if err := report.Checkpoint(CheckpointSecretStored); err != nil {
				return err
			}
			return s.reconcile(ctx, report, generation)
		}
		return s.finishSettingsChange(ctx, report, rollback, apply())
	})
}
