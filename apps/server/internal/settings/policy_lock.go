package settings

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// LockPolicyWrites serializes the low-frequency settings and membership
// mutations that share policy, target, config and manifest rows. Acquire it
// before taking any row locks. Imports hold it for the outer transaction;
// acquiring it again in a savepoint is safe.
func LockPolicyWrites(ctx context.Context, tx pgx.Tx) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('tilecast.settings.policy_writes', 0))`)
	return err
}

func (s *Service) beginPolicyWrite(ctx context.Context) (pgx.Tx, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	if err := LockPolicyWrites(ctx, tx); err != nil {
		_ = tx.Rollback(ctx)
		return nil, err
	}
	return tx, nil
}
