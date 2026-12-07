package playlists

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/takeovers/precedence"
)

// ActiveTakeoverAt is shared by manifest projection and read-only inspection.
// It evaluates currently configured Takeovers; it is not historical evidence.
func (s *Service) ActiveTakeoverAt(ctx context.Context, screenID uuid.UUID, at time.Time) (*ManifestTakeover, error) {
	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	takeover, err := s.ActiveTakeoverAtInTx(ctx, tx, screenID, at)
	if err != nil {
		return nil, err
	}
	return takeover, tx.Commit(ctx)
}

func (s *Service) ActiveTakeoverAtInTx(ctx context.Context, tx pgx.Tx, screenID uuid.UUID, at time.Time) (*ManifestTakeover, error) {
	// Keep precedence order, but allow a weaker active Takeover to play
	// when managed review blocks a stronger one.
	rows, err := tx.Query(ctx, `SELECT e.id,e.playlist_id,e.activated_at,e.expires_at `+
		precedence.CandidatesSQL("e", "es", "$1", "$2")+` ORDER BY `+precedence.OrderSQL("e"), screenID, at.UTC())
	if err != nil {
		return nil, err
	}
	candidates := []ManifestTakeover{}
	for rows.Next() {
		var takeover ManifestTakeover
		if err := rows.Scan(&takeover.ID, &takeover.PlaylistID, &takeover.ActivatedAt, &takeover.ExpiresAt); err != nil {
			rows.Close()
			return nil, err
		}
		candidates = append(candidates, takeover)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for _, takeover := range candidates {
		eligible, err := s.ManagedPlaybackEligibleInTx(ctx, tx, "playlist", takeover.PlaylistID)
		if err != nil {
			return nil, err
		}
		if eligible {
			return &takeover, nil
		}
	}
	return nil, nil
}
