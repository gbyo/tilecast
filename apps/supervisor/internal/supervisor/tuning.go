package supervisor

import (
	"context"
	"errors"
	"fmt"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
)

type TuningView struct {
	Revision uint64                    `json:"revision"`
	Settings deployment.TuningSettings `json:"settings"`
}

func (s *Supervisor) Tuning() (TuningView, error) {
	current, err := s.store.Desired()
	if errors.Is(err, state.ErrNotFound) {
		return TuningView{}, ErrNoDeployment
	}
	if err != nil {
		return TuningView{}, err
	}
	values, err := current.Desired.Tuning()
	return TuningView{Revision: current.Number, Settings: values}, err
}

// UpdateTuning uses the same durable generation rollback as email changes,
// without reading or modifying any installation credential.
func (s *Supervisor) UpdateTuning(origin Origin, revision uint64, values deployment.TuningSettings) (state.Job, error) {
	current, err := s.store.Desired()
	if errors.Is(err, state.ErrNotFound) {
		return state.Job{}, ErrNoDeployment
	}
	if err != nil {
		return state.Job{}, err
	}
	if current.Number != revision {
		return state.Job{}, ErrRevisionConflict
	}
	if _, err := current.Desired.WithTuning(values); err != nil {
		return state.Job{}, err
	}
	return s.jobs.Start(jobs.Request{Kind: JobTuningSettings, Requester: origin.Requester, Actor: origin.Actor, Generation: revision}, func(ctx context.Context, report *jobs.Reporter) error {
		if err := s.requireRecoveredSettings(); err != nil {
			return err
		}
		current, err := s.store.Desired()
		if err != nil {
			return err
		}
		if current.Number != revision {
			return &jobs.CodedError{Code: "revision_conflict", Message: "The installation configuration changed while this change was waiting"}
		}
		next, err := current.Desired.WithTuning(values)
		if err != nil {
			return err
		}
		report.Phase("prepare", 5)
		rollback, err := s.beginSettingsChange("", current.Number)
		if err != nil {
			return err
		}
		apply := func() error {
			generation, err := s.store.PutDesiredAt(current.Number, next, "server tuning changed")
			if err != nil {
				return fmt.Errorf("store server tuning: %w", err)
			}
			if err := report.Checkpoint(CheckpointGenerationSet); err != nil {
				return err
			}
			return s.reconcile(ctx, report, generation)
		}
		return s.finishSettingsChange(ctx, report, rollback, apply())
	})
}
