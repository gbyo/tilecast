package auth

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
)

// ErrAccountNotFound means no account has the requested ID.
var ErrAccountNotFound = errors.New("account not found")

// SetPasswordFromHost replaces an account's password from the server host. It
// is the recovery path when no Owner can sign in, so it needs shell access and
// the database credentials rather than a session. The account is signed out
// everywhere; its second factors stay enrolled.
func (s *Service) SetPasswordFromHost(ctx context.Context, userID uuid.UUID, password string) error {
	if len(password) < 12 || len(password) > 1024 {
		return errors.New("password must be between 12 and 1024 characters")
	}
	hash, err := HashPassword(password)
	if err != nil {
		return err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin password change: %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck
	tag, err := tx.Exec(ctx, `UPDATE users SET password_hash=$2 WHERE id=$1`, userID, hash)
	if err != nil {
		return fmt.Errorf("store password: %w", err)
	}
	if tag.RowsAffected() != 1 {
		return ErrAccountNotFound
	}
	if err := RevokeUserSessions(ctx, tx, userID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO audit_logs (id,user_id,action,resource_type,resource_id) VALUES ($1,NULL,'auth.password_set_from_host','user',$2)`, uuid.New(), userID.String()); err != nil {
		return fmt.Errorf("record password change audit log: %w", err)
	}
	return tx.Commit(ctx)
}
