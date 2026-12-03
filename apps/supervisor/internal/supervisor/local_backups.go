package supervisor

import (
	"os"

	"github.com/compose-spec/compose-go/v2/types"

	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
)

// Local backup operations of tilecast-admin. They use the Server's own
// backup and restore commands in a maintenance container, so they work
// when the Server is stopped or broken. A backup and a restore stop the
// Server first: the commands run in a separate process, and only a stopped
// Server cannot write between the database snapshot and the media copy.

// Job kinds of local backup operations.
const (
	JobBackupCreate  = "backup-create"
	JobBackupVerify  = "backup-verify"
	JobBackupRestore = "backup-restore"
)

// LocalArchive is one entry of the Server backup catalog.
type LocalArchive struct {
	ID              string     `json:"id"`
	FileName        string     `json:"fileName"`
	Kind            string     `json:"kind"`
	Status          string     `json:"status"`
	SizeBytes       int64      `json:"sizeBytes"`
	ArchiveSHA256   string     `json:"archiveSha256"`
	TilecastVersion string     `json:"tilecastVersion"`
	SchemaVersion   int64      `json:"schemaVersion"`
	InstallationID  string     `json:"installationId"`
	Verification    string     `json:"verification"`
	VerifiedAt      *time.Time `json:"verifiedAt,omitempty"`
	CreatedAt       time.Time  `json:"createdAt"`
}

// LocalArchives lists the Server backup catalog through a maintenance
// container. It reads the database, so PostgreSQL must run.
func (s *Supervisor) LocalArchives(ctx context.Context) ([]LocalArchive, error) {
	generation, project, err := s.currentProject(ctx)
	if err != nil {
		return nil, err
	}
	var result struct {
		Archives []LocalArchive `json:"archives"`
	}
	if err := s.runServerCommandInto(ctx, generation.Desired, project, deployment.BackupList(), &result); err != nil {
		return nil, err
	}
	return result.Archives, nil
}

func (s *Supervisor) currentProject(ctx context.Context) (state.Generation, *typesProject, error) {
	if s.maint == nil {
		return state.Generation{}, nil, errors.New("the container runtime cannot run maintenance commands")
	}
	generation, err := s.store.Desired()
	if errors.Is(err, state.ErrNotFound) {
		return state.Generation{}, nil, ErrNoDeployment
	}
	if err != nil {
		return state.Generation{}, nil, err
	}
	project, err := s.project(ctx, generation)
	if err != nil {
		return state.Generation{}, nil, err
	}
	return generation, project, nil
}

// runServerCommandInto runs a command and decodes its result event.
func (s *Supervisor) runServerCommandInto(ctx context.Context, desired deployment.DesiredState, project *typesProject, command deployment.MaintenanceCommand, target any) error {
	derived, err := deployment.MaintenanceProject(project, desired, s.policy, command)
	if err != nil {
		return err
	}
	var raw []byte
	var failure *maintenanceEvent
	outcome, err := s.maint.RunMaintenance(ctx, derived, desired, s.policy, func(line []byte) {
		var event maintenanceEvent
		if json.Unmarshal(line, &event) != nil {
			return
		}
		switch event.Type {
		case "result":
			raw = append([]byte(nil), line...)
		case "error":
			failure = &event
		}
	})
	if err != nil {
		return &jobs.CodedError{Code: "maintenance_failed", Message: "The " + command.Name() + " command could not run", Err: err}
	}
	if failure != nil {
		return &jobs.CodedError{Code: failure.Code, Message: failure.Message}
	}
	if outcome.ExitCode != 0 || raw == nil {
		return &jobs.CodedError{Code: "maintenance_failed", Message: fmt.Sprintf("The %s command ended with status %d and no result", command.Name(), outcome.ExitCode)}
	}
	return json.Unmarshal(raw, target)
}

// serverStopped stops the Server for an offline operation and returns a
// function that starts it again and waits for readiness.
func (s *Supervisor) stopServerFor(ctx context.Context, report *jobs.Reporter, generation state.Generation) (func() error, error) {
	lifecycle, err := deployment.RenderLifecycle(ctx, generation.Desired, s.policy, s.paths.StateDir)
	if err != nil {
		return nil, err
	}
	if err := s.engine.Stop(ctx, lifecycle, []string{deployment.ServiceServer}, progressReporter{report: report}); err != nil {
		return nil, &jobs.CodedError{Code: "stop_failed", Message: "The Server could not be stopped", Err: err}
	}
	return func() error {
		return s.reconcileWith(context.WithoutCancel(ctx), report, generation, true)
	}, nil
}

// CreateLocalBackup stops the Server, creates and verifies an archive with
// the Server's backup engine, and starts the Server again.
func (s *Supervisor) CreateLocalBackup(origin Origin) (state.Job, error) {
	if err := s.requireIdle(); err != nil {
		return state.Job{}, err
	}
	return s.jobs.Start(jobs.Request{Kind: JobBackupCreate, Requester: origin.Requester, Actor: origin.Actor}, func(ctx context.Context, report *jobs.Reporter) error {
		if err := s.requireRecoveredSettings(); err != nil {
			return err
		}
		generation, project, err := s.currentProject(ctx)
		if err != nil {
			return err
		}
		report.Phase("stopping-server", 5)
		start, err := s.stopServerFor(ctx, report, generation)
		if err != nil {
			return err
		}
		report.Phase(StageBackup, 15)
		installation := ""
		point, err := s.createLocalArchive(ctx, report, generation, project)
		if err == nil {
			installation = point.InstallationID
			report.Phase(StageBackupTest, 70)
			err = s.verifyRecoveryPoint(ctx, generation, project, point)
		}
		report.Phase("starting-server", 85)
		if startErr := start(); startErr != nil {
			return &jobs.CodedError{Code: "start_failed", Message: "The Server did not start again after the backup. Run repair", Err: errors.Join(err, startErr)}
		}
		if err != nil {
			return err
		}
		s.logger.Info("created a local backup", "archive", point.Archive, "installation", installation)
		return report.Checkpoint("backup-verified")
	})
}

func (s *Supervisor) createLocalArchive(ctx context.Context, report *jobs.Reporter, generation state.Generation, project *typesProject) (*RecoveryPoint, error) {
	command, _ := deployment.BackupCreate(deployment.ArchiveManual)
	event, err := s.runServerCommand(ctx, generation.Desired, project, command, func(phase string, percent int) {
		report.Resource(state.Resource{ID: "backup", Text: phase, State: "Working", Percent: percent})
	})
	if err != nil {
		return nil, err
	}
	if event.Archive == nil || !deployment.ValidArchiveName(event.Archive.FileName) {
		return nil, &jobs.CodedError{Code: "backup_failed", Message: "The backup command did not describe its archive"}
	}
	return &RecoveryPoint{Archive: event.Archive.FileName, SHA256: event.Archive.ArchiveSHA256, SizeBytes: event.Archive.SizeBytes,
		SchemaVersion: event.Archive.SchemaVersion, InstallationID: event.Archive.InstallationID, ServerVersion: event.Archive.TilecastVersion}, nil
}

// VerifyLocalArchive checks every checksum of an archive with the
// current Server image. The Server may keep running: verification reads
// the archive only.
func (s *Supervisor) VerifyLocalArchive(origin Origin, archive string) (state.Job, error) {
	command, err := deployment.BackupVerify(archive)
	if err != nil {
		return state.Job{}, err
	}
	return s.jobs.Start(jobs.Request{Kind: JobBackupVerify, Requester: origin.Requester, Actor: origin.Actor}, func(ctx context.Context, report *jobs.Reporter) error {
		generation, project, err := s.currentProject(ctx)
		if err != nil {
			return err
		}
		report.Phase(StageBackupTest, 10)
		if _, err := s.runServerCommand(ctx, generation.Desired, project, command, nil); err != nil {
			return &jobs.CodedError{Code: "archive_corrupt", Message: "The archive did not pass verification", Err: err}
		}
		return report.Checkpoint("archive-verified")
	})
}

// RestorePlanView is what a restore of an archive would do.
type RestorePlanView struct {
	Archive               string `json:"archive"`
	SizeBytes             int64  `json:"sizeBytes"`
	TilecastVersion       string `json:"tilecastVersion"`
	SchemaVersion         int64  `json:"schemaVersion"`
	InstallationID        string `json:"installationId"`
	CurrentInstallationID string `json:"currentInstallationId"`
	IdentityMismatch      bool   `json:"identityMismatch"`
	CurrentSchemaVersion  int64  `json:"currentSchemaVersion"`
	BinarySchemaVersion   int64  `json:"binarySchemaVersion"`
	CreatedAt             string `json:"createdAt"`
	// Restorable is true when this installation can restore the archive
	// without confirming a different identity, which Managed never does.
	Restorable bool `json:"restorable"`
	// MissingSecretKeys names the plugin secret keys the archive needs and
	// the Server does not hold. Only a restore onto a fresh installation
	// accepts it, so a restore onto this installation refuses such an
	// archive before it stops the Server.
	MissingSecretKeys []string `json:"missingSecretKeys,omitempty"`
}

// PlanLocalRestore verifies an archive and compares it with the database.
// It changes nothing.
func (s *Supervisor) PlanLocalRestore(ctx context.Context, archive string) (RestorePlanView, error) {
	command, err := deployment.RestorePlan(archive)
	if err != nil {
		return RestorePlanView{}, err
	}
	if s.jobs.Running() != "" {
		return RestorePlanView{}, jobs.ErrBusy
	}
	generation, project, err := s.currentProject(ctx)
	if err != nil {
		return RestorePlanView{}, err
	}
	return s.planLocalRestore(ctx, generation, project, archive, command)
}

// planLocalRestore runs the Server's verify command for an archive. The
// caller has already checked that no job is running, or is that job.
func (s *Supervisor) planLocalRestore(ctx context.Context, generation state.Generation, project *typesProject, archive string, command deployment.MaintenanceCommand) (RestorePlanView, error) {
	var event struct {
		Archive               archiveSummary `json:"archive"`
		CurrentInstallationID string         `json:"currentInstallationId"`
		IdentityMismatch      bool           `json:"identityMismatch"`
		CurrentSchemaVersion  int64          `json:"currentSchemaVersion"`
		BinarySchemaVersion   int64          `json:"binarySchemaVersion"`
		PluginSecrets         struct {
			MissingKEKIDs []string `json:"missingKekIds"`
		} `json:"pluginSecrets"`
	}
	if err := s.runServerCommandInto(ctx, generation.Desired, project, command, &event); err != nil {
		return RestorePlanView{}, err
	}
	return RestorePlanView{
		Archive: archive, SizeBytes: event.Archive.SizeBytes, TilecastVersion: event.Archive.TilecastVersion,
		SchemaVersion: event.Archive.SchemaVersion, InstallationID: event.Archive.InstallationID,
		CurrentInstallationID: event.CurrentInstallationID, IdentityMismatch: event.IdentityMismatch,
		CurrentSchemaVersion: event.CurrentSchemaVersion, BinarySchemaVersion: event.BinarySchemaVersion,
		CreatedAt: event.Archive.CreatedAt, MissingSecretKeys: event.PluginSecrets.MissingKEKIDs,
		Restorable: !event.IdentityMismatch && len(event.PluginSecrets.MissingKEKIDs) == 0,
	}, nil
}

// RestoreLocalArchive restores an archive of this installation while the
// Server is stopped. The restore command keeps a pre-restore archive of
// the replaced state, holds the database advisory lock for its whole run,
// and is never forced. An archive of another installation is refused;
// moving an installation is a separate workflow.
func (s *Supervisor) RestoreLocalArchive(origin Origin, archive string) (state.Job, error) {
	command, err := deployment.RestoreApply(archive, true)
	if err != nil {
		return state.Job{}, err
	}
	planCommand, err := deployment.RestorePlan(archive)
	if err != nil {
		return state.Job{}, err
	}
	if err := s.requireIdle(); err != nil {
		return state.Job{}, err
	}
	return s.jobs.Start(jobs.Request{Kind: JobBackupRestore, Requester: origin.Requester, Actor: origin.Actor}, func(ctx context.Context, report *jobs.Reporter) error {
		if err := s.requireRecoveredSettings(); err != nil {
			return err
		}
		generation, project, err := s.currentProject(ctx)
		if err != nil {
			return err
		}
		// The Server answers a plan with the plugin secret keys it lacks. A
		// restore that cannot read them is refused here, while the Server
		// still runs, instead of after it stopped.
		plan, err := s.planLocalRestore(ctx, generation, project, archive, planCommand)
		if err != nil {
			return err
		}
		if len(plan.MissingSecretKeys) > 0 {
			return errUnreadableSecrets
		}
		expected := s.loopbackIdentity(ctx, generation.Desired)
		// Record before stopping so a crash at any subsequent step cannot
		// cause startup reconciliation to bypass offline restore recovery.
		if err := s.store.PutRecord(state.RecordLocalRestore, localRestoreRecord{Generation: generation.Number, InstallationID: expected}); err != nil {
			return err
		}
		report.Phase("stopping-server", 5)
		start, err := s.stopServerFor(ctx, report, generation)
		if err != nil {
			return err
		}
		report.Phase(StageRestore, 20)
		_, restoreErr := s.runServerCommand(ctx, generation.Desired, project, command, func(phase string, percent int) {
			report.Resource(state.Resource{ID: "restore", Text: phase, State: "Working", Percent: percent})
		})
		if restoreErr != nil && isUnreadableSecrets(restoreErr) {
			// The Server refuses before it changes anything, so the prior
			// state is intact: start it again and say why.
			restoreErr = errUnreadableSecrets
		}
		if restoreErr != nil && restoreStateUnknown(restoreErr) {
			// The restore command could not put the previous state back,
			// or did not report. Starting the Server on a half-restored
			// database would serve it and let it write.
			return &jobs.CodedError{Code: "restore_state_unknown", Message: "The restore failed and the previous database and media may not be intact. The Server stays stopped. Run repair", Err: restoreErr}
		}
		if err := s.store.DeleteRecord(state.RecordLocalRestore); err != nil {
			return err
		}
		report.Phase("starting-server", 85)
		if err := start(); err != nil {
			return &jobs.CodedError{Code: "start_failed", Message: "The Server did not start after the restore. Run repair", Err: errors.Join(restoreErr, err)}
		}
		if isUnreadableSecrets(restoreErr) {
			return restoreErr
		}
		if restoreErr != nil {
			return &jobs.CodedError{Code: "restore_failed", Message: "The restore failed; the restore command put the previous database and media back", Err: restoreErr}
		}
		if expected != "" {
			if got := s.loopbackIdentity(ctx, generation.Desired); got != expected {
				return &jobs.CodedError{Code: "identity_mismatch", Message: "The restored Server reports a different installation identity"}
			}
		}
		return report.Checkpoint("archive-restored")
	})
}

type localRestoreRecord struct {
	Generation     uint64 `json:"generation"`
	InstallationID string `json:"installationId"`
}

// recoverLocalRestore settles the Server's durable restore state in a
// maintenance container before repair or startup can start the Server.
func (s *Supervisor) recoverLocalRestore(ctx context.Context, report *jobs.Reporter, generation state.Generation) error {
	var record localRestoreRecord
	if err := s.store.Record(state.RecordLocalRestore, &record); errors.Is(err, state.ErrNotFound) {
		return nil
	} else if err != nil {
		return err
	}
	unresolved := func(err error) error {
		return &jobs.CodedError{Code: "restore_state_unknown", Message: "The offline restore outcome could not be determined. The Server stays stopped. Run repair", Err: err}
	}
	if record.Generation != generation.Number {
		return unresolved(errors.New("the desired generation changed during restore"))
	}
	if s.maint == nil {
		return unresolved(errors.New("the container runtime cannot run maintenance commands"))
	}
	project, err := s.project(ctx, generation)
	if err != nil {
		return unresolved(err)
	}
	if err := s.checkOwnership(ctx, project.Name); err != nil {
		return unresolved(err)
	}
	// The earlier process may have stopped before issuing the restore.
	// Stop again to acquire the exclusive Server database lock safely.
	if _, err := s.stopServerFor(ctx, report, generation); err != nil {
		return unresolved(err)
	}
	var status struct {
		InstallationID *string `json:"currentInstallationId"`
	}
	if err := s.runServerCommandInto(ctx, generation.Desired, project, deployment.RecoverRestore(), &status); err != nil {
		var coded *jobs.CodedError
		if errors.As(err, &coded) && coded.Code == "database_busy" {
			// A maintenance container can outlive the Supervisor that started
			// it. Keep the record and the Server stopped while startup retries.
			return &jobs.CodedError{Code: "database_busy", Message: "The interrupted restore still holds the database lock. The Server stays stopped until recovery can finish", Err: err}
		}
		return unresolved(err)
	}
	if status.InstallationID == nil || (record.InstallationID != "" && *status.InstallationID != record.InstallationID) {
		return unresolved(errors.New("the recovered installation identity does not match"))
	}
	return s.store.DeleteRecord(state.RecordLocalRestore)
}

var errUnreadableSecrets = &jobs.CodedError{Code: "unreadable_secrets", Message: "The archive holds plugin secrets protected by keys this Server does not hold. Import the exported keys first; nothing was changed"}

func isUnreadableSecrets(err error) bool {
	var coded *jobs.CodedError
	return errors.As(err, &coded) && coded.Code == "unreadable_secrets"
}

// restoreStateUnknown reports whether a failed restore may have left the
// database or media in a state that is neither the old one nor the new one.
// Only the Server's own outcome codes show that the previous state is intact;
// a command that crashed, was cancelled, or reported a failed rollback does
// not.
func restoreStateUnknown(err error) bool {
	var coded *jobs.CodedError
	if !errors.As(err, &coded) {
		return true
	}
	switch coded.Code {
	case "restore_failed", "unreadable_secrets", "identity_mismatch", "unexpected_identity", "installation_in_use", "server_running", "plan_failed", "usage":
		return false
	}
	return true
}

// requireIdle refuses an offline operation while an update or another
// transaction is unresolved.
func (s *Supervisor) requireIdle() error {
	if err := s.pendingSupervisorUpdate(); err != nil {
		return err
	}
	if record, err := s.readUpdate(); err != nil || record != nil {
		return ErrUpdatePending
	}
	if record, err := s.readTransaction(); err != nil || record != nil {
		return ErrNetworkPending
	}
	return s.pendingTransaction(txnUpdate, txnNetwork)
}

// ProtectedRecoveryPoints lists the update recovery points the Supervisor
// holds outside the Server volume.
func (s *Supervisor) ProtectedRecoveryPoints() []UpdateResult {
	history, _ := s.UpdateHistory()
	var out []UpdateResult
	for _, entry := range history {
		if entry.RecoveryPoint != nil && entry.RecoveryPoint.Protected && s.recoveryCopyExists(entry.ID, entry.RecoveryPoint.Archive) {
			out = append(out, entry)
		}
	}
	if record, err := s.readUpdate(); err == nil && record != nil && record.View.RecoveryPoint != nil &&
		!slices.ContainsFunc(out, func(entry UpdateResult) bool { return entry.ID == record.View.ID }) {
		out = append([]UpdateResult{{ID: record.View.ID, From: record.View.From, To: record.View.To, Result: "in-progress", RecoveryPoint: record.View.RecoveryPoint, StartedAt: record.View.CreatedAt}}, out...)
	}
	if out == nil {
		out = []UpdateResult{}
	}
	return out
}

func (s *Supervisor) recoveryCopyExists(id, archive string) bool {
	if !deployment.ValidArchiveName(archive) {
		return false
	}
	_, err := statFile(s.recoveryDir(id) + "/" + archive)
	return err == nil
}

// typesProject is the Compose project type.
type typesProject = types.Project

func statFile(path string) (os.FileInfo, error) { return os.Stat(path) }
