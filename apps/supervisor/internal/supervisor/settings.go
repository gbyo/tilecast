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
// so a failed change never leaves Tilecast down.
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
	next, err := change.prepare(current.Desired)
	if err != nil {
		return state.Job{}, err
	}
	return s.jobs.Start(jobs.Request{Kind: JobEmailSettings, Requester: origin.Requester, Actor: origin.Actor, Generation: current.Number}, func(ctx context.Context, report *jobs.Reporter) error {
		report.Phase("prepare", 5)
		// The maintenance slot is now held. Recheck the revision before
		// touching any secret, and never overwrite an unfinished rollback.
		pointers, err := s.store.Pointers()
		if err != nil {
			return err
		}
		if pointers.Desired != current.Number {
			return ErrRevisionConflict
		}
		if s.secrets.Exists(secrets.SMTPRollback) {
			return &jobs.CodedError{Code: "rollback_failed", Message: "A previous email change needs repair"}
		}
		previousPassword, hadPassword, err := s.readOptionalSecret(secrets.SMTPPassword)
		if err != nil {
			return &jobs.CodedError{Code: "secret_read_failed", Message: "The current mail password could not be read", Err: err}
		}
		journal, err := json.Marshal(emailRollback{Generation: current.Number, Password: previousPassword, HadPassword: hadPassword})
		if err != nil {
			return err
		}
		if err := s.secrets.Put(secrets.SMTPRollback, journal); err != nil {
			return &jobs.CodedError{Code: "secret_write_failed", Message: "The email recovery record could not be stored", Err: err}
		}
		applyErr := func() error {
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
				return err
			}
			if err := report.Checkpoint(CheckpointGenerationSet); err != nil {
				return err
			}
			return s.reconcile(ctx, report, generation)
		}()
		if applyErr == nil {
			return s.secrets.Remove(secrets.SMTPRollback)
		}
		// Keep the journal on shutdown; startup recovers it before it
		// accepts requests. Otherwise restore both the secret and desired
		// state, then apply the recovered generation.
		if ctx.Err() != nil {
			return applyErr
		}
		report.Phase("rollback", 95)
		rolledBack, err := s.RecoverEmailChange()
		if err == nil && rolledBack {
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
		if !rolledBack {
			// Readiness was already committed; only recording the final
			// checkpoint failed. The new configuration is valid.
			return applyErr
		}
		_ = report.Checkpoint(CheckpointRolledBack)
		return &jobs.CodedError{Code: "change_rolled_back", Message: "The previous email settings were restored", Err: applyErr}
	})
}

func (s *Supervisor) readOptionalSecret(name string) ([]byte, bool, error) {
	value, err := s.secrets.Read(name)
	if errors.Is(err, secrets.ErrNotFound) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	return value, true, nil
}

// emailRollback is stored in the protected secret directory, not in bbolt.
// It exists only until the new generation is known good or both the old
// password and desired configuration are restored.
type emailRollback struct {
	Generation  uint64 `json:"generation"`
	Password    []byte `json:"password,omitempty"`
	HadPassword bool   `json:"hadPassword"`
}

// RecoverEmailChange resolves an interrupted email transaction before any
// maintenance operation can apply its configuration. Call only at startup
// before serving requests, or with the maintenance slot held.
func (s *Supervisor) RecoverEmailChange() (bool, error) {
	raw, exists, err := s.readOptionalSecret(secrets.SMTPRollback)
	if err != nil || !exists {
		return false, err
	}
	var rollback emailRollback
	if err := json.Unmarshal(raw, &rollback); err != nil || rollback.Generation == 0 ||
		rollback.HadPassword != (len(rollback.Password) > 0) {
		return false, errors.New("invalid email recovery record")
	}
	pointers, err := s.store.Pointers()
	if err != nil {
		return false, err
	}
	// Only a NEW generation committed after this record was written can
	// make the transaction successful. The previous generation may still
	// be known good even though its password has already been replaced.
	if pointers.Desired != rollback.Generation && pointers.KnownGood == pointers.Desired {
		return false, s.secrets.Remove(secrets.SMTPRollback)
	}
	previous, err := s.store.Generation(rollback.Generation)
	if err != nil {
		return false, err
	}
	if rollback.HadPassword {
		err = s.secrets.Replace(secrets.SMTPPassword, rollback.Password)
	} else {
		err = s.secrets.Remove(secrets.SMTPPassword)
	}
	if err != nil {
		return false, err
	}
	if pointers.Desired != rollback.Generation {
		if _, err := s.store.PutDesiredAt(pointers.Desired, previous.Desired, "recover interrupted email change"); err != nil {
			return false, err
		}
	}
	return true, s.secrets.Remove(secrets.SMTPRollback)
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
		if s.secrets.Exists(secrets.SMTPRollback) {
			return &jobs.CodedError{Code: "rollback_failed", Message: "A previous email change needs repair"}
		}
		report.Phase("server-credential", 1)
		// A newer desired generation may have been committed just before
		// this job acquired the maintenance slot. Never apply stale settings.
		current, err := s.store.Desired()
		if err != nil {
			return err
		}
		if current.Number != generation.Number {
			return &jobs.CodedError{Code: "revision_conflict", Message: "The deployment changed; retry credential rotation"}
		}
		previous, err := s.secrets.Read(secrets.ServerCredential)
		if err != nil {
			return err
		}
		token, err := secrets.NewToken(32)
		if err != nil {
			return err
		}
		if err := s.secrets.Replace(secrets.ServerCredential, token); err != nil {
			return &jobs.CodedError{Code: "secret_write_failed", Message: "The Server credential could not be stored", Err: err}
		}
		applyErr := report.Checkpoint(CheckpointSecretStored)
		if applyErr == nil {
			applyErr = s.reconcile(ctx, report, current)
		}
		if applyErr == nil {
			return nil
		}
		// A failed rotation must not permanently revoke the credential
		// that the running Server was given. Restore it and converge the
		// deployment to the old fingerprint, if the runtime is reachable.
		if err := s.secrets.Replace(secrets.ServerCredential, previous); err != nil {
			return &jobs.CodedError{Code: "rollback_failed", Message: "The previous Server credential could not be restored", Err: errors.Join(applyErr, err)}
		}
		if ctx.Err() == nil {
			if err := s.reconcile(ctx, report, current); err != nil {
				return &jobs.CodedError{Code: "rollback_failed", Message: "Credential restored but the Server could not be reconciled", Err: errors.Join(applyErr, err)}
			}
		}
		_ = report.Checkpoint(CheckpointRolledBack)
		return &jobs.CodedError{Code: "change_rolled_back", Message: "The previous Server credential was restored", Err: applyErr}
	})
}
