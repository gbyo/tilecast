package supervisor

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"time"

	"github.com/google/uuid"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/host"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/release"
	"github.com/tilecast/tilecast/apps/supervisor/internal/selfupdate"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
)

// JobSupervisorUpdate is the job that prepares and hands off a Supervisor
// package update.
const JobSupervisorUpdate = "supervisor-update"

// SupervisorUpdateView is the state of Supervisor package updates.
type SupervisorUpdateView struct {
	Version   string             `json:"version"`
	Protocol  int                `json:"protocol"`
	Available *SupervisorPackage `json:"available,omitempty"`
	// Pending is true while the executor holds a request.
	Pending bool               `json:"pending"`
	Last    *selfupdate.Result `json:"last,omitempty"`
	// Development is true for a build without a release version, which
	// cannot be updated in place.
	Development bool `json:"development"`
}

func (s *Supervisor) packageDir() selfupdate.Dir {
	return selfupdate.Dir(filepath.Join(s.paths.StateDir, "packages"))
}

// SupervisorUpdate returns the update state of the Supervisor itself.
func (s *Supervisor) SupervisorUpdate() SupervisorUpdateView {
	view := SupervisorUpdateView{Version: Version, Protocol: state.ProtocolVersion, Development: !deployment.ValidVersion(Version)}
	if check, err := s.LastUpdateCheck(); err == nil && check != nil && check.Available != nil {
		view.Available = check.Available.Supervisor
	}
	if request, err := s.packageDir().ReadRequest(); err == nil && request != nil {
		view.Pending = true
	}
	var last selfupdate.Result
	if err := s.store.Record(state.RecordSupervisorUpdate, &last); err == nil {
		view.Last = &last
	}
	return view
}

// SetPackageClient replaces the HTTP client of package downloads. Tests
// use it.
func (s *Supervisor) SetPackageClient(client *http.Client) { s.packageClient = client }

// SetExecutorStarter replaces how the executor unit starts. Tests use it.
func (s *Supervisor) SetExecutorStarter(start func(context.Context) error) { s.startExecutor = start }

// StartSupervisorUpdate prepares a Supervisor package update to version
// and hands it to the executor unit. version must be the release that the
// last check offered. The package URL, digest, and size come from the
// signed inventory; nothing comes from the caller but the version.
func (s *Supervisor) StartSupervisorUpdate(origin Origin, version string) (state.Job, error) {
	if !deployment.ValidVersion(version) {
		return state.Job{}, fmt.Errorf("%w: %q is not a release version", deployment.ErrInvalid, version)
	}
	if !deployment.ValidVersion(Version) {
		return state.Job{}, errors.New("a development build of the Supervisor cannot update itself")
	}
	if release.Compare(version, Version) <= 0 {
		return state.Job{}, fmt.Errorf("%w: %s is not newer than the running Supervisor %s", deployment.ErrInvalid, version, Version)
	}
	if request, err := s.packageDir().ReadRequest(); err != nil || request != nil {
		return state.Job{}, ErrUpdatePending
	}
	if record, err := s.readUpdate(); err != nil || record != nil {
		return state.Job{}, ErrUpdatePending
	}
	return s.jobs.Start(jobs.Request{Kind: JobSupervisorUpdate, Requester: origin.Requester, Actor: origin.Actor}, func(ctx context.Context, report *jobs.Reporter) error {
		if err := s.requireRecoveredSettings(); err != nil {
			return err
		}
		report.Phase(StageChecking, 5)
		inventory, err := s.releases.Inventory(ctx, version)
		if err != nil {
			failure := classifyRelease(err)
			return &jobs.CodedError{Code: failure.Code, Message: failure.Message, Err: err}
		}
		current, err := s.releases.Inventory(ctx, Version)
		if err != nil {
			failure := classifyRelease(err)
			return &jobs.CodedError{Code: "previous_package_unavailable", Message: "The package of the running Supervisor is not in the signed metadata, so a rollback would not be possible: " + failure.Message, Err: err}
		}
		platform := s.hostPlatform
		candidate, candidateURL, err := packageOf(inventory, platform)
		if err != nil {
			return &jobs.CodedError{Code: "package_incompatible", Message: err.Error()}
		}
		previous, previousURL, err := packageOf(current, platform)
		if err != nil {
			return &jobs.CodedError{Code: "previous_package_unavailable", Message: err.Error()}
		}
		if inventory.Compatibility.DeploymentSchema > deployment.SchemaVersion+1 {
			return &jobs.CodedError{Code: "package_incompatible", Message: "The new Supervisor expects a deployment schema that this installation cannot reach in one step"}
		}
		// TUF alone cannot authorize a root-running package. Verify both
		// candidate and rollback package before downloading or handing off.
		if err := s.releases.VerifyPackage(ctx, inventory, platform); err != nil {
			return &jobs.CodedError{Code: "provenance_failed", Message: "The new Supervisor package does not have verified Tilecast release provenance", Err: err}
		}
		if err := s.releases.VerifyPackage(ctx, current, platform); err != nil {
			return &jobs.CodedError{Code: "previous_package_unavailable", Message: "The rollback Supervisor package does not have verified Tilecast release provenance", Err: err}
		}
		dir := s.packageDir()
		if err := dir.Ensure(); err != nil {
			return err
		}
		report.Phase(StageDownload, 20)
		client := s.packageClient
		if err := dir.Download(ctx, client, previousURL, previous); err != nil {
			return &jobs.CodedError{Code: "previous_package_unavailable", Message: "The package of the running Supervisor could not be kept for a rollback", Err: err}
		}
		if err := dir.Download(ctx, client, candidateURL, candidate); err != nil {
			return &jobs.CodedError{Code: "download_failed", Message: "The new Supervisor package could not be downloaded and verified", Err: err}
		}
		report.Phase(StageVerify, 60)
		if err := selfupdate.CheckPackage(ctx, s.packageHost(), dir, candidate); err != nil {
			return &jobs.CodedError{Code: "package_incompatible", Message: "The new package is not the expected Supervisor package", Err: err}
		}
		if err := selfupdate.CheckPackage(ctx, s.packageHost(), dir, previous); err != nil {
			return &jobs.CodedError{Code: "previous_package_unavailable", Message: "The package of the running Supervisor does not verify", Err: err}
		}
		request := selfupdate.Request{
			ID: uuid.NewString(), JobID: report.JobID(), Candidate: candidate, Previous: previous,
			Protocol: inventory.Compatibility.SupervisorProtocol, CreatedAt: time.Now().UTC(),
		}
		if err := dir.WriteRequest(request); err != nil {
			return &jobs.CodedError{Code: "state_write_failed", Message: "The update request could not be stored", Err: err}
		}
		if err := report.Checkpoint("request-stored"); err != nil {
			_ = dir.RemoveRequest()
			return err
		}
		report.Phase(StageInstall, 80)
		if err := s.startExecutor(ctx); err != nil {
			_ = dir.RemoveRequest()
			return &jobs.CodedError{Code: "executor_unavailable", Message: "The update executor could not start. Nothing was installed", Err: err}
		}
		if err := report.Checkpoint("handed-off"); err != nil {
			return err
		}
		// The executor stops this process. The next Supervisor records the
		// outcome on this job. Waiting here keeps the maintenance lock, so
		// nothing else changes the host meanwhile.
		// An executor that refuses the request early writes its result
		// while this process still runs, and no later boot imports it.
		// Poll for it, so the job ends with the executor's real outcome.
		deadline := time.NewTimer(10 * time.Minute)
		defer deadline.Stop()
		ticker := time.NewTicker(s.executorPoll())
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-deadline.C:
				return &jobs.CodedError{Code: "handoff_timeout", Message: "The update executor did not stop the Supervisor. Check tilecast-supervisor-update.service"}
			case <-ticker.C:
				result, err := dir.ReadResult()
				if err != nil || result == nil || result.ID != request.ID {
					continue
				}
				if err := s.store.PutRecord(state.RecordSupervisorUpdate, *result); err != nil {
					s.logger.Error("store the Supervisor update result", "error", err)
				}
				if err := dir.RemoveResult(); err != nil {
					s.logger.Warn("remove the Supervisor update result", "error", err)
				}
				if result.Result == selfupdate.ResultSucceeded {
					return nil
				}
				return &jobs.CodedError{Code: result.Code, Message: result.Message}
			}
		}
	})
}

// executorPoll is how often the job looks for the executor's result.
func (s *Supervisor) executorPoll() time.Duration {
	if s.executorPollInterval > 0 {
		return s.executorPollInterval
	}
	return 2 * time.Second
}

// SetExecutorPollInterval changes how often the update job looks for the
// executor's result. Tests use it.
func (s *Supervisor) SetExecutorPollInterval(d time.Duration) { s.executorPollInterval = d }

func packageOf(inventory release.Inventory, platform string) (selfupdate.Package, string, error) {
	pkg := inventory.Package(platform)
	if pkg == nil {
		return selfupdate.Package{}, "", fmt.Errorf("Tilecast %s has no Supervisor package for %s", inventory.Version, platform)
	}
	architecture, err := selfupdate.Architecture(platform)
	if err != nil {
		return selfupdate.Package{}, "", err
	}
	p := selfupdate.Package{
		Version: inventory.Version, DebianVersion: selfupdate.DebianVersion(inventory.Version), Architecture: architecture,
		File: selfupdate.FileName(inventory.Version, architecture), SHA256: pkg.SHA256, SizeBytes: pkg.SizeBytes,
	}
	return p, pkg.URL, p.Validate()
}

func (s *Supervisor) packageHost() selfupdate.Host {
	if s.selfHost != nil {
		return s.selfHost
	}
	return selfupdate.SystemHost{}
}

// SetPackageHost replaces the package commands. Tests use it.
func (s *Supervisor) SetPackageHost(h selfupdate.Host) { s.selfHost = h }

// RecoverSupervisorUpdate imports the executor's result and finishes the
// job that requested the update. It runs before InterruptUnfinished, so
// the job keeps its real outcome. A request without a result means the
// executor still runs or was interrupted; the executor unit resumes it.
func (s *Supervisor) RecoverSupervisorUpdate(ctx context.Context) error {
	dir := s.packageDir()
	result, err := dir.ReadResult()
	if err != nil {
		return err
	}
	if result != nil {
		s.importSupervisorResult(*result)
		return dir.RemoveResult()
	}
	if request, err := dir.ReadRequest(); err == nil && request != nil {
		s.logger.Info("a Supervisor package update is in progress", "to", request.Candidate.Version, "phase", request.Phase)
		if err := s.startExecutor(ctx); err != nil {
			s.logger.Warn("start the update executor", "error", err)
		}
	}
	return nil
}

func (s *Supervisor) importSupervisorResult(result selfupdate.Result) {
	if err := s.store.PutRecord(state.RecordSupervisorUpdate, result); err != nil {
		s.logger.Error("store the Supervisor update result", "error", err)
	}
	if result.JobID == "" {
		return
	}
	finished := result.FinishedAt
	_, err := s.store.UpdateJob(result.JobID, func(job *state.Job) {
		job.FinishedAt = &finished
		job.Checkpoints = append(job.Checkpoints, state.Checkpoint{Name: "executor-" + result.Result, At: finished})
		if result.Result == selfupdate.ResultSucceeded {
			job.Status = state.JobSucceeded
			job.Error = nil
			job.Progress = 100
		} else {
			job.Status = state.JobFailed
			job.Error = &state.JobError{Code: result.Code, Message: result.Message}
		}
	})
	if err != nil && !errors.Is(err, state.ErrNotFound) {
		s.logger.Error("finish the Supervisor update job", "error", err)
	}
	s.logger.Info("Supervisor package update finished", "result", result.Result, "from", result.From, "to", result.To)
}

// WatchSupervisorUpdate imports a result that the executor writes after
// this process started: the executor waits for this Supervisor's health
// before it records success.
func (s *Supervisor) WatchSupervisorUpdate(ctx context.Context) {
	dir := s.packageDir()
	deadline := time.Now().Add(20 * time.Minute)
	for time.Now().Before(deadline) {
		request, _ := dir.ReadRequest()
		result, _ := dir.ReadResult()
		if result != nil {
			s.importSupervisorResult(*result)
			_ = dir.RemoveResult()
			return
		}
		if request == nil {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(5 * time.Second):
		}
	}
}

// defaultExecutorStarter starts the fixed executor unit.
func defaultExecutorStarter(ctx context.Context) error { return host.StartUpdateExecutor(ctx) }
