package hostrecovery

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/audit"
	"github.com/tilecast/tilecast/apps/server/internal/auth"
)

// ErrAccountNotFound means no account has the requested ID.
var ErrAccountNotFound = errors.New("account not found")

// SetPasswordFromHost replaces an account's password from the server host. It
// is the recovery path when no Owner can sign in, so it needs shell access and
// the database credentials rather than a session. The account is signed out
// everywhere; its second factors stay enrolled.
func SetPasswordFromHost(ctx context.Context, db *pgxpool.Pool, userID uuid.UUID, password string) error {
	if len(password) < 12 || len(password) > 1024 {
		return errors.New("password must be between 12 and 1024 characters")
	}
	hash, err := auth.HashPassword(password)
	if err != nil {
		return err
	}
	tx, err := db.Begin(ctx)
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
	if err := auth.RevokeUserSessions(ctx, tx, userID); err != nil {
		return err
	}
	// Challenges issued before the password reset must not be usable with
	// the old password, including any WebAuthn ceremony tied to the user.
	if _, err := tx.Exec(ctx, `DELETE FROM mfa_challenges WHERE user_id=$1`, userID); err != nil {
		return fmt.Errorf("revoke sign-in challenges: %w", err)
	}
	// The host operator has no authenticated user principal. Attribute the
	// event to the recovery utility rather than impersonating the account.
	if err := audit.RecordTx(ctx, tx, audit.Event{
		Action:       "auth.password_set_from_host",
		ResourceType: "user",
		ResourceID:   userID.String(),
		Surface:      audit.SurfaceSystem,
		ClientID:     "tilecast-server",
		Summary:      "Password set from the server host",
	}); err != nil {
		return fmt.Errorf("record password change audit log: %w", err)
	}
	return tx.Commit(ctx)
}
