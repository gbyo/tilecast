package supervisor

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/txn"
)

// Jobs and phases of a return to Tilecast Container.
const (
	JobDetach = "detach"
	JobAttach = "attach"

	DetachExporting = "exporting"
	DetachStopping  = "stopping"
	DetachCommitted = "detached"

	// DefaultContainerDir is where a return to Tilecast Container writes
	// the canonical Compose file and its environment file.
	DefaultContainerDir = "/etc/tilecast/container"
)

// ErrLocalOnly answers a request that only a local administrator may make.
var ErrLocalOnly = errors.New("this operation is available only to a local administrator")

// ErrNotDetached answers an attach when the installation is not detached.
var ErrNotDetached = errors.New("the installation is not detached")

// DetachRequest is a local administrator's request to return the
// installation to Tilecast Container.
type DetachRequest struct {
	Acknowledgements []string `json:"acknowledgements"`
}

// DetachPlan says what a return to Tilecast Container does. It holds the
// names of the exported variables, never their values.
type DetachPlan struct {
	Ready            bool     `json:"ready"`
	Project          string   `json:"project"`
	InstallationID   string   `json:"installationId"`
	Directory        string   `json:"directory"`
	ServerImage      string   `json:"serverImage"`
	Variables        []string `json:"variables"`
	Acknowledgements []string `json:"acknowledgements"`
	Notes            []string `json:"notes"`
	Blockers         []string `json:"blockers"`
	Commands         []string `json:"commands"`
}

// DetachTransaction is the durable record of a return to Tilecast
// Container. It contains no secret.
type DetachTransaction struct {
	txn.Header
	Project        string       `json:"project"`
	InstallationID string       `json:"installationId"`
	Generation     uint64       `json:"generation"`
	PreviousMethod string       `json:"previousMethod"`
	Directory      string       `json:"directory"`
	Actor          *state.Actor `json:"actor,omitempty"`
}

type detachRecord struct{ DetachTransaction }

func (r *detachRecord) Head() *txn.Header { return &r.Header }

// RecoveryResult is the outcome of a detach, an attach, or an
// installation restore.
type RecoveryResult struct {
	ID             string       `json:"id"`
	JobID          string       `json:"jobId,omitempty"`
	Kind           string       `json:"kind"`
	Result         string       `json:"result"`
	InstallationID string       `json:"installationId,omitempty"`
	PreviousMethod string       `json:"previousMethod,omitempty"`
	Directory      string       `json:"directory,omitempty"`
	Code           string       `json:"code,omitempty"`
	Message        string       `json:"message,omitempty"`
	Actor          *state.Actor `json:"actor,omitempty"`
	StartedAt      time.Time    `json:"startedAt"`
	FinishedAt     time.Time    `json:"finishedAt"`
}

func (s *Supervisor) detachJournal() *txn.Journal[*detachRecord] {
	return txn.NewJournal(txn.StateRecord(s.store, state.RecordDetachTransaction), func() *detachRecord { return &detachRecord{} })
}

func (s *Supervisor) containerDir() string {
	if s.paths.ContainerDir != "" {
		return s.paths.ContainerDir
	}
	return DefaultContainerDir
}

// RecoveryHistory returns recent detaches, attaches, and restores.
func (s *Supervisor) RecoveryHistory() ([]RecoveryResult, error) {
	var history []RecoveryResult
	err := s.store.Record(state.RecordRecoveryHistory, &history)
	if errors.Is(err, state.ErrNotFound) {
		return []RecoveryResult{}, nil
	}
	return history, err
}

// PendingDetach returns the unresolved detach, or nil.
func (s *Supervisor) PendingDetach() (*DetachTransaction, error) {
	record, err := s.detachJournal().Load()
	if errors.Is(err, txn.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &record.DetachTransaction, nil
}

func (s *Supervisor) containerSecrets() deployment.ContainerSecrets {
	read := func(name string) string {
		value, err := s.secrets.Read(name)
		if err != nil {
			return ""
		}
		if name == secrets.SMTPPassword {
			return string(value)
		}
		return strings.TrimSpace(string(value))
	}
	return deployment.ContainerSecrets{
		PostgresPassword:       read(secrets.PostgresPassword),
		PresentationNetworkKey: read(secrets.PresentationNetworkKey),
		SMTPPassword:           read(secrets.SMTPPassword),
		TunnelToken:            read(secrets.TunnelToken),
	}
}

// PlanDetach builds the read-only plan of a return to Tilecast Container.
func (s *Supervisor) PlanDetach(ctx context.Context) (DetachPlan, error) {
	plan, _, err := s.planDetach(ctx)
	return plan, err
}

func (s *Supervisor) planDetach(_ context.Context) (DetachPlan, deployment.ContainerExport, error) {
	installation, err := s.store.Installation()
	if err != nil {
		return DetachPlan{}, deployment.ContainerExport{}, err
	}
	generation, err := s.store.Desired()
	if err != nil {
		return DetachPlan{}, deployment.ContainerExport{}, err
	}
	desired := generation.Desired
	export := deployment.ExportContainer(desired, s.containerSecrets())
	dir := s.containerDir()
	plan := DetachPlan{
		Project: desired.ProjectName, InstallationID: installation.ID, Directory: dir,
		ServerImage: export.ServerImage, Variables: export.Variables, Acknowledgements: export.Acknowledgements,
		Notes: export.Notes, Blockers: slices.Clone(export.Blockers),
		Commands: []string{"docker compose --project-directory " + dir + " up -d"},
	}
	if plan.Blockers == nil {
		plan.Blockers = []string{}
	}
	switch installation.Method {
	case state.MethodManaged, state.MethodAdopted:
	case state.MethodDetached:
		plan.Blockers = append(plan.Blockers, "the installation is already detached")
	default:
		plan.Blockers = append(plan.Blockers, "the installation is not committed")
	}
	if desired.Maintenance != "" {
		plan.Blockers = append(plan.Blockers, "the deployment is in maintenance")
	}
	if err := s.pendingTransaction(); err != nil {
		plan.Blockers = append(plan.Blockers, "another change is unresolved")
	}
	if entries, err := os.ReadDir(dir); err == nil && len(entries) > 0 {
		plan.Blockers = append(plan.Blockers, dir+" is not empty")
	}
	plan.Ready = len(plan.Blockers) == 0
	return plan, export, nil
}

// StartDetach returns the installation to Tilecast Container. It writes the
// canonical Compose file and an environment file with the credentials to
// a root-only directory, stops the Managed services without removing a
// volume, and marks the installation detached so nothing reconciles. The
// operator then starts the Container installation. Only a local
// administrator may request it, because the export holds every
// credential of the host.
func (s *Supervisor) StartDetach(origin Origin, request DetachRequest) (state.Job, error) {
	if origin.Actor != nil || origin.Requester == RequesterServer {
		return state.Job{}, ErrLocalOnly
	}
	if len(request.Acknowledgements) > 8 {
		return state.Job{}, fmt.Errorf("%w: too many acknowledgements", deployment.ErrInvalid)
	}
	return s.jobs.Start(jobs.Request{Kind: JobDetach, Requester: origin.Requester}, func(ctx context.Context, report *jobs.Reporter) error {
		return s.runDetach(ctx, report, request)
	})
}

func (s *Supervisor) runDetach(ctx context.Context, report *jobs.Reporter, request DetachRequest) error {
	report.Phase("checking", 2)
	if err := s.pendingTransaction(); err != nil {
		return err
	}
	plan, export, err := s.planDetach(ctx)
	if err != nil {
		return err
	}
	if !plan.Ready {
		return &jobs.CodedError{Code: "detach_blocked", Message: "The installation cannot return to Tilecast Container: " + strings.Join(plan.Blockers, "; ")}
	}
	for _, needed := range plan.Acknowledgements {
		if !slices.Contains(request.Acknowledgements, needed) {
			return &jobs.CodedError{Code: "acknowledgement_required", Message: "Review and acknowledge the change: " + needed}
		}
	}
	installation, _ := s.store.Installation()
	generation, err := s.store.Desired()
	if err != nil {
		return err
	}
	record := &detachRecord{DetachTransaction{
		Header:  txn.Header{ID: report.JobID(), Kind: txnDetach, JobID: report.JobID()},
		Project: plan.Project, InstallationID: installation.ID, Generation: generation.Number,
		PreviousMethod: installation.Method, Directory: plan.Directory,
	}}
	journal := s.detachJournal()
	if err := journal.Begin(record, DetachExporting); err != nil {
		return err
	}
	report.Phase(DetachExporting, 10)
	if err := writeContainerFiles(plan.Directory, export.Env); err != nil {
		return s.rollbackDetach(ctx, report, record, &jobs.CodedError{Code: "export_failed", Message: "The Container files could not be written", Err: err})
	}
	if err := report.Checkpoint("container-exported"); err != nil {
		return s.rollbackDetach(ctx, report, record, err)
	}
	if err := journal.Advance(record, DetachStopping); err != nil {
		return s.rollbackDetach(ctx, report, record, err)
	}
	report.Phase(DetachStopping, 40)
	if err := s.stopManaged(ctx, generation); err != nil {
		return s.rollbackDetach(ctx, report, record, &jobs.CodedError{Code: "stop_failed", Message: "The Managed services did not stop", Err: err})
	}
	// The Managed services are gone; the decision is final.
	if err := journal.Decide(record, txn.Commit, DetachCommitted); err != nil {
		return s.rollbackDetach(ctx, report, record, err)
	}
	return s.finishDetach(report, record)
}

func (s *Supervisor) stopManaged(ctx context.Context, generation state.Generation) error {
	adopter := s.adopter()
	if adopter == nil {
		return errors.New("the container runtime cannot stop the project")
	}
	lifecycle, err := deployment.RenderLifecycle(ctx, generation.Desired, s.policy, s.paths.StateDir)
	if err != nil {
		return err
	}
	return adopter.Down(ctx, lifecycle, nil)
}

func (s *Supervisor) finishDetach(report *jobs.Reporter, record *detachRecord) error {
	if _, err := s.store.SetMethod(state.MethodDetached, state.MethodManaged, state.MethodAdopted, state.MethodDetached); err != nil {
		return &jobs.CodedError{Code: "commit_incomplete", Message: "The Managed services stopped but the installation could not be marked detached. Run tilecast-admin detach recover", Err: err}
	}
	entry := RecoveryResult{
		ID: record.ID, JobID: record.JobID, Kind: JobDetach, Result: ResultCommitted, InstallationID: record.InstallationID,
		PreviousMethod: record.PreviousMethod, Directory: record.Directory, Actor: record.Actor, StartedAt: record.CreatedAt, FinishedAt: time.Now().UTC(),
	}
	if err := s.store.FinishRecord(state.RecordDetachTransaction, state.RecordRecoveryHistory, entry, 20); err != nil {
		return &jobs.CodedError{Code: "commit_incomplete", Message: "The detach could not be recorded. Run tilecast-admin detach recover", Err: err}
	}
	if report != nil {
		return report.Checkpoint("detached")
	}
	return nil
}

// rollbackDetach starts the Managed services again and removes the
// generated export files, including the environment file that holds credentials.
func (s *Supervisor) rollbackDetach(ctx context.Context, report *jobs.Reporter, record *detachRecord, cause error) error {
	if !record.CanRollback() {
		return cause
	}
	ctx = context.WithoutCancel(ctx)
	_ = s.detachJournal().Decide(record, txn.Rollback, "rolling-back")
	var failures []error
	if err := removeContainerFiles(record.Directory); err != nil {
		failures = append(failures, err)
	}
	generation, err := s.store.Generation(record.Generation)
	if err == nil {
		err = s.reconcileWith(ctx, report, generation, true)
	}
	if err != nil {
		failures = append(failures, err)
	}
	if len(failures) > 0 {
		return &jobs.CodedError{Code: "rollback_failed", Message: "The Managed services could not be started again. Nothing was removed; run tilecast-admin detach recover", Err: errors.Join(append(failures, cause)...)}
	}
	code, message := updateFailure(cause)
	entry := RecoveryResult{
		ID: record.ID, JobID: record.JobID, Kind: JobDetach, Result: ResultRolledBack, InstallationID: record.InstallationID,
		PreviousMethod: record.PreviousMethod, Directory: record.Directory, Code: code, Message: message, Actor: record.Actor,
		StartedAt: record.CreatedAt, FinishedAt: time.Now().UTC(),
	}
	if err := s.store.FinishRecord(state.RecordDetachTransaction, state.RecordRecoveryHistory, entry, 20); err != nil {
		return errors.Join(cause, err)
	}
	return &jobs.CodedError{Code: code, Message: message + ". The Managed installation was started again", Err: cause}
}

// RecoverDetachNow finishes an interrupted detach: forward after the
// decision, back before it.
func (s *Supervisor) RecoverDetachNow(origin Origin) (state.Job, error) {
	if pending, err := s.detachJournal().Pending(); err != nil || !pending {
		if err == nil {
			err = ErrNoDetach
		}
		return state.Job{}, err
	}
	return s.jobs.Start(jobs.Request{Kind: JobDetach, Requester: origin.Requester}, func(ctx context.Context, report *jobs.Reporter) error {
		record, err := s.detachJournal().Load()
		if err != nil {
			return err
		}
		if record.Decision == txn.Commit {
			return s.finishDetach(report, record)
		}
		return s.rollbackDetach(ctx, report, record, &jobs.CodedError{Code: "interrupted", Message: "The detach was interrupted"})
	})
}

// ErrNoDetach answers a recovery when no detach is recorded.
var ErrNoDetach = errors.New("no detach is recorded")

// Attach returns a detached installation to the Supervisor without
// change. The Container installation must be stopped first: an
// installation that ran a different release while detached is adopted
// instead.
func (s *Supervisor) Attach(origin Origin) (state.Job, error) {
	if origin.Actor != nil || origin.Requester == RequesterServer {
		return state.Job{}, ErrLocalOnly
	}
	installation, err := s.store.Installation()
	if err != nil {
		return state.Job{}, err
	}
	if installation.Method != state.MethodDetached {
		return state.Job{}, ErrNotDetached
	}
	return s.jobs.Start(jobs.Request{Kind: JobAttach, Requester: origin.Requester}, func(ctx context.Context, report *jobs.Reporter) error {
		if err := s.pendingTransaction(txnInstalled); err != nil {
			return err
		}
		generation, err := s.store.Desired()
		if err != nil {
			return err
		}
		_, foreign, err := s.engine.ProjectContainers(ctx, generation.Desired.ProjectName)
		if err != nil {
			return &jobs.CodedError{Code: "docker_unavailable", Message: "The Docker Engine is not available", Err: err}
		}
		if len(foreign) > 0 {
			return &jobs.CodedError{Code: "container_present", Message: fmt.Sprintf("The Container installation still has %d container(s). Run docker compose down in %s first; volumes are kept", len(foreign), s.containerDir())}
		}
		if s.maint == nil {
			return &jobs.CodedError{Code: "attach_incompatible", Message: "The runtime cannot verify the database schema. The installation remains detached"}
		}
		// A stopped Container project may have migrated the volume since
		// detach. Start only PostgreSQL and inspect its actual schema with
		// the saved Server image's maintenance command before starting
		// the Server or changing installation method.
		project, err := s.project(ctx, generation)
		if err != nil {
			return err
		}
		database, err := project.WithSelectedServices([]string{deployment.ServicePostgres})
		if err != nil {
			return err
		}
		database.DisabledServices = nil
		database = database.WithoutUnnecessaryResources()
		report.Phase("checking-database", 10)
		checkErr := s.engine.Apply(ctx, database, progressReporter{report: report}, s.ApplyTimeout)
		var status struct {
			Current int64 `json:"currentSchemaVersion"`
			Binary  int64 `json:"binarySchemaVersion"`
		}
		if checkErr == nil {
			checkErr = s.runServerCommandInto(ctx, generation.Desired, project, deployment.DatabaseStatus(), &status)
		}
		if checkErr != nil || status.Current <= 0 || status.Binary <= 0 || status.Current > status.Binary {
			cleanupErr := s.stopManaged(context.WithoutCancel(ctx), generation)
			return &jobs.CodedError{Code: "attach_incompatible", Message: "The database schema could not be verified as compatible with the saved Managed release. The installation remains detached", Err: errors.Join(checkErr, cleanupErr)}
		}
		previous := state.MethodManaged
		history, _ := s.RecoveryHistory()
		for _, entry := range history {
			if entry.Kind == JobDetach && entry.Result == ResultCommitted {
				if entry.PreviousMethod != "" {
					previous = entry.PreviousMethod
				}
				break
			}
		}
		startedAt := time.Now().UTC()
		if _, err := s.store.SetMethod(previous, state.MethodDetached); err != nil {
			return err
		}
		reconcileErr := s.reconcileWith(ctx, report, generation, true)
		entry := RecoveryResult{ID: report.JobID(), JobID: report.JobID(), Kind: JobAttach, Result: ResultCommitted, InstallationID: installation.ID, PreviousMethod: state.MethodDetached, StartedAt: startedAt, FinishedAt: time.Now().UTC()}
		if reconcileErr != nil {
			entry.Code, entry.Message = updateFailure(reconcileErr)
		}
		if err := s.store.AppendRecord(state.RecordRecoveryHistory, entry, 20); err != nil {
			s.logger.Warn("record the attach", "error", err)
		}
		if reconcileErr != nil {
			return reconcileErr
		}
		// The environment file holds credentials the Supervisor keeps; it
		// is no longer needed.
		if err := removeContainerFiles(s.containerDir()); err != nil {
			s.logger.Warn("remove the Container export files", "error", err)
		}
		return report.Checkpoint("attached")
	})
}

// Remove the files owned by the detach export, including unfinished
// temporary files left by a crash. Never remove the directory itself.
func removeContainerFiles(dir string) error {
	var failures []error
	entries, err := os.ReadDir(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, entry := range entries {
		name := entry.Name()
		if name != ".env" && name != "compose.yml" && !strings.HasPrefix(name, "..env.") && !strings.HasPrefix(name, ".compose.yml.") {
			continue
		}
		if err := os.Remove(filepath.Join(dir, name)); err != nil && !errors.Is(err, os.ErrNotExist) {
			failures = append(failures, err)
		}
	}
	handle, err := os.Open(dir)
	if err != nil {
		return errors.Join(append(failures, err)...)
	}
	defer handle.Close()
	return errors.Join(append(failures, handle.Sync())...)
}

// writeContainerFiles writes the canonical Compose file and the
// environment file into a root-only directory. Each file is written to a
// temporary name, synced, and renamed, so no partial file is left.
func writeContainerFiles(dir string, env []byte) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		return err
	}
	write := func(name string, content []byte, mode os.FileMode) error {
		tmp, err := os.CreateTemp(dir, "."+name+".*")
		if err != nil {
			return err
		}
		defer os.Remove(tmp.Name())
		if err := tmp.Chmod(mode); err != nil {
			tmp.Close()
			return err
		}
		if _, err := tmp.Write(content); err != nil {
			tmp.Close()
			return err
		}
		if err := tmp.Sync(); err != nil {
			tmp.Close()
			return err
		}
		if err := tmp.Close(); err != nil {
			return err
		}
		return os.Rename(tmp.Name(), filepath.Join(dir, name))
	}
	if err := write(".env", env, 0o600); err != nil {
		return err
	}
	if err := write("compose.yml", deployment.ContainerCompose, 0o644); err != nil {
		return err
	}
	handle, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer handle.Close()
	return handle.Sync()
}
