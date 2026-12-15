package playbackplan

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tilecast/tilecast/apps/server/internal/playlists"
	"github.com/tilecast/tilecast/apps/server/internal/scheduling"
)

type TransactionalAssignments interface {
	ReadAssignmentStateInTx(context.Context, pgx.Tx, uuid.UUID) (playlists.Assignment, error)
	ActiveTakeoverAtInTx(context.Context, pgx.Tx, uuid.UUID, time.Time) (*playlists.ManifestTakeover, error)
	ManagedPlaybackEligibleInTx(context.Context, pgx.Tx, string, uuid.UUID) (bool, error)
	PresentationCapabilityEvidenceInTx(context.Context, pgx.Tx, uuid.UUID, string, uuid.UUID) (playlists.CapabilityEvidence, error)
	PresentationIdentityInTx(context.Context, pgx.Tx, string, uuid.UUID) (playlists.PresentationIdentity, error)
}
type TransactionalSchedules interface {
	RelevantForInspectionInTx(context.Context, pgx.Tx, uuid.UUID) ([]scheduling.Record, error)
}
type TransactionalOverrides interface {
	ActiveForScreenAtInTx(context.Context, pgx.Tx, uuid.UUID, time.Time) (*playlists.PresentationOverride, error)
}

// SnapshotCurrent binds all selection authorities to one read-only snapshot.
// It uses the same Current selector and does not implement another precedence
// engine. A snapshot is evidence for inspection, not a reservation for a change.
type SnapshotCurrent struct {
	db          *pgxpool.Pool
	assignments TransactionalAssignments
	schedules   TransactionalSchedules
	overrides   TransactionalOverrides
}

func NewSnapshotCurrent(db *pgxpool.Pool, assignments TransactionalAssignments, schedules TransactionalSchedules, overrides TransactionalOverrides) *SnapshotCurrent {
	return &SnapshotCurrent{db: db, assignments: assignments, schedules: schedules, overrides: overrides}
}

func (s *SnapshotCurrent) At(ctx context.Context, screen uuid.UUID, at time.Time) (CurrentPlan, error) {
	return s.at(ctx, screen, at, false)
}

// BrowserSelection samples the current winner and its upcoming changes
// under the same snapshot as the screen's manifest version.
func (s *SnapshotCurrent) BrowserSelection(ctx context.Context, screen uuid.UUID) (Response, error) {
	at := time.Now().UTC()
	plan, err := s.at(ctx, screen, at, true)
	if err != nil {
		return Response{}, err
	}
	return Inspection{ScreenID: screen, At: at, EvaluatedAt: at, Basis: BasisCurrent, Current: &plan}.Response(), nil
}

func (s *SnapshotCurrent) at(ctx context.Context, screen uuid.UUID, at time.Time, browser bool) (CurrentPlan, error) {
	if screen == uuid.Nil || at.IsZero() {
		return CurrentPlan{}, ErrInvalidCurrentInspection
	}
	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return CurrentPlan{}, err
	}
	defer tx.Rollback(ctx)
	readers := &snapshotReaders{tx: tx, assignments: s.assignments, schedules: s.schedules, overrides: s.overrides}
	current := NewCurrent(readers, readers, readers)
	inputs, err := current.loadSelectionInputs(ctx, screen)
	if err != nil {
		return CurrentPlan{}, err
	}
	plan, err := current.selectAt(ctx, screen, at, inputs)
	if err != nil {
		return CurrentPlan{}, err
	}
	if browser && plan.NextEvaluationAt != nil {
		plan.Upcoming, err = upcomingSelections(ctx, at, *plan.NextEvaluationAt, func(ctx context.Context, instant time.Time) (CurrentPlan, error) {
			return current.selectAt(ctx, screen, instant, inputs)
		})
		if err != nil {
			return CurrentPlan{}, err
		}
	}
	a := readers.assignment
	plan.Synchronization = &Synchronization{Status: playlists.AssignmentSynchronizationStatus(a), ManifestVersion: a.ManifestVersion, ActiveManifestVersion: a.PlayerActiveManifestVersion, PendingManifestVersion: a.PlayerPendingManifestVersion}
	plan.Capabilities = &CapabilityAssessment{Status: "not_applicable", Reason: "no_selected_content"}
	if plan.Selected != nil {
		identity, identityErr := s.assignments.PresentationIdentityInTx(ctx, tx, plan.Selected.ContentType, plan.Selected.ContentID)
		if identityErr != nil && !errors.Is(identityErr, playlists.ErrNotFound) {
			return CurrentPlan{}, identityErr
		}
		// A missing root retains its recorded selection reference, without a
		// fabricated current name or revision.
		plan.Selected.Name = identity.Name
		plan.Selected.Revision = identity.Revision
		evidence, evidenceErr := s.assignments.PresentationCapabilityEvidenceInTx(ctx, tx, screen, plan.Selected.ContentType, plan.Selected.ContentID)
		switch {
		case errors.Is(evidenceErr, playlists.ErrNotFound):
			plan.Capabilities = &CapabilityAssessment{Status: "unavailable", Reason: "selected_content_not_found"}
		case errors.Is(evidenceErr, playlists.ErrUnpublishedPresentation):
			plan.Capabilities = &CapabilityAssessment{Status: "unavailable", Reason: "selected_content_not_published"}
		case errors.Is(evidenceErr, playlists.ErrConflict):
			plan.Capabilities = &CapabilityAssessment{Status: "unavailable", Reason: "presentation_requirements_invalid"}
		case evidenceErr != nil:
			return CurrentPlan{}, evidenceErr
		default:
			plan.Capabilities = &CapabilityAssessment{Status: evidence.Status, Reason: evidence.Reason, Evidence: &evidence}
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return CurrentPlan{}, err
	}
	return plan, nil
}

type snapshotReaders struct {
	tx          pgx.Tx
	assignments TransactionalAssignments
	schedules   TransactionalSchedules
	overrides   TransactionalOverrides
	assignment  playlists.Assignment
}

func (r *snapshotReaders) ReadAssignment(ctx context.Context, screen uuid.UUID) (playlists.Assignment, error) {
	a, err := r.assignments.ReadAssignmentStateInTx(ctx, r.tx, screen)
	r.assignment = a
	if errors.Is(err, playlists.ErrNotFound) {
		return playlists.Assignment{}, ErrNotFound
	}
	if err != nil {
		return playlists.Assignment{}, err
	}
	if a.LayoutID != nil {
		eligible, err := r.assignments.ManagedPlaybackEligibleInTx(ctx, r.tx, "layout", *a.LayoutID)
		if err != nil {
			return playlists.Assignment{}, err
		}
		if !eligible {
			a.LayoutID = nil
		}
	} else if a.PlaylistID != nil {
		eligible, err := r.assignments.ManagedPlaybackEligibleInTx(ctx, r.tx, "playlist", *a.PlaylistID)
		if err != nil {
			return playlists.Assignment{}, err
		}
		if !eligible {
			a.PlaylistID = nil
		}
	}
	return a, err
}
func (r snapshotReaders) ActiveTakeoverAt(ctx context.Context, screen uuid.UUID, at time.Time) (*playlists.ManifestTakeover, error) {
	return r.assignments.ActiveTakeoverAtInTx(ctx, r.tx, screen, at)
}
func (r snapshotReaders) Relevant(ctx context.Context, screen uuid.UUID) ([]scheduling.Record, error) {
	records, err := r.schedules.RelevantForInspectionInTx(ctx, r.tx, screen)
	if err != nil {
		return nil, err
	}
	eligibleRecords := make([]scheduling.Record, 0, len(records))
	for _, record := range records {
		// Keep disabled schedules in the explanation as inactive.
		if record.Enabled && record.DisplayAction == nil {
			kind, id := "playlist", record.PlaylistID
			if record.LayoutID != nil {
				kind, id = "layout", *record.LayoutID
			}
			if id != uuid.Nil {
				eligible, err := r.assignments.ManagedPlaybackEligibleInTx(ctx, r.tx, kind, id)
				if err != nil {
					return nil, err
				}
				if !eligible {
					continue
				}
			}
		}
		eligibleRecords = append(eligibleRecords, record)
	}
	return eligibleRecords, nil
}
func (r snapshotReaders) ActiveForScreenAt(ctx context.Context, screen uuid.UUID, at time.Time) (*playlists.PresentationOverride, error) {
	override, err := r.overrides.ActiveForScreenAtInTx(ctx, r.tx, screen, at)
	if err != nil || override == nil {
		return override, err
	}
	eligible, err := r.assignments.ManagedPlaybackEligibleInTx(ctx, r.tx, override.ContentType, override.ContentID)
	if err != nil || !eligible {
		return nil, err
	}
	return override, nil
}
