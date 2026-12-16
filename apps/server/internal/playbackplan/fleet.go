package playbackplan

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
)

// FleetSelections resolves the expected content of an already-authorized
// screen list at one instant, under a single read-only database snapshot.
// It shares the detail plan's selection authority without collecting the
// expensive per-screen capability evidence or upcoming agenda.
func (s *SnapshotCurrent) FleetSelections(ctx context.Context, screens []uuid.UUID, at time.Time) (map[uuid.UUID]*Selection, error) {
	result := make(map[uuid.UUID]*Selection, len(screens))
	if len(screens) == 0 {
		return result, nil
	}
	if at.IsZero() {
		return nil, ErrInvalidCurrentInspection
	}
	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	type contentKey struct {
		kind string
		id   uuid.UUID
	}
	identities := make(map[contentKey]playlists.PresentationIdentity)
	for _, screen := range screens {
		readers := &snapshotReaders{tx: tx, assignments: s.assignments, schedules: s.schedules, overrides: s.overrides}
		current := NewCurrent(readers, readers, readers)
		inputs, err := current.loadSelectionInputs(ctx, screen)
		if errors.Is(err, ErrNotFound) {
			// An unenrolled or concurrently removed screen has no plan.
			result[screen] = nil
			continue
		}
		if err != nil {
			return nil, err
		}
		plan, err := current.selectAt(ctx, screen, at, inputs)
		if err != nil {
			return nil, err
		}
		selected := plan.Selected
		if selected != nil {
			key := contentKey{selected.ContentType, selected.ContentID}
			identity, ok := identities[key]
			if !ok {
				identity, err = s.assignments.PresentationIdentityInTx(ctx, tx, selected.ContentType, selected.ContentID)
				if err != nil && !errors.Is(err, playlists.ErrNotFound) {
					return nil, err
				}
				identities[key] = identity
			}
			selected.Name = identity.Name
			selected.Revision = identity.Revision
		}
		result[screen] = selected
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return result, nil
}
