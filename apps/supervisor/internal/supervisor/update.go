package supervisor

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/compose-spec/compose-go/v2/types"
	"github.com/google/uuid"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/release"
	"github.com/tilecast/tilecast/apps/supervisor/internal/runtime"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/txn"
)

// A Server update is one durable transaction. Its record in the state file
// says what the host may hold at each point, so a restart, a crash, or a
// reboot resumes from evidence instead of assuming. The record is written
// before each consequential step. The previous deployment is restored by
// restoring the database and media from a recovery point that the previous
// Server created and verified, because restarting an older container
// cannot reverse a database migration.

// Job kinds of updates.
const (
	JobServerUpdate  = "server-update"
	JobUpdateRecover = "update-recover"
)

// Update transaction phases, in order. A phase is written before the step
// it names starts, so after a crash the phase says what may have happened.
const (
	UpdatePrepared          = "prepared"
	UpdateStoppingServer    = "stopping-server"
	UpdateBackupRunning     = "backup-running"
	UpdateBackupCreated     = "backup-created"
	UpdateBackupProtected   = "backup-protected"
	UpdateCandidateApplying = "candidate-applying"
	UpdateCandidateVerified = "candidate-verified"
	UpdateCommitting        = "committing"
	UpdateRollingBack       = "rolling-back"
	UpdateRestoring         = "restoring"
	UpdateRestored          = "restored"
	UpdateReapplying        = "reapplying-previous"
	UpdateRollbackFailed    = "rollback-failed"
)

// Update results in the history.
const (
	ResultCommitted      = "committed"
	ResultRolledBack     = "rolled-back"
	ResultFailed         = "failed"
	ResultInterrupted    = "interrupted"
	ResultRollbackFailed = "rollback-failed"
)

// Studio stages. A job reports one of these as its phase; the Server
// translates them. They are not percentages.
const (
	StageChecking   = "checking-compatibility"
	StageDownload   = "downloading-update"
	StageVerify     = "verifying-release"
	StageBackup     = "creating-backup"
	StageBackupTest = "verifying-backup"
	StageInstall    = "installing-update"
	StageHealth     = "checking-health"
	StageComplete   = "completing-update"
	StageRestore    = "restoring-previous-version"
)

// Checkpoints of an update job.
const (
	CheckpointUpdateResolved   = "release-verified"
	CheckpointUpdateImages     = "images-ready"
	CheckpointUpdatePrepared   = "transaction-stored"
	CheckpointUpdateBackup     = "recovery-point-created"
	CheckpointUpdateVerified   = "recovery-point-verified"
	CheckpointUpdateProtected  = "recovery-point-protected"
	CheckpointUpdateApplied    = "candidate-applied"
	CheckpointUpdateHealthy    = "candidate-healthy"
	CheckpointUpdateCommitted  = "update-committed"
	CheckpointUpdateRestored   = "recovery-point-restored"
	CheckpointUpdateRolledBack = "update-rolled-back"
)

// Errors of the update operations.
var (
	ErrUpdatePending  = errors.New("an update is in progress or needs recovery")
	ErrNoUpdate       = errors.New("no update is available")
	ErrUpdateChanged  = errors.New("the available update changed; check again")
	ErrNoUpdateRecord = errors.New("no interrupted update needs recovery")
)

// UpdatePolicy is the Owner's choice of releases. It contains no secret.
type UpdatePolicy struct {
	Channel string `json:"channel"`
	// PinnedVersion holds the installation at one listed release. It never
	// selects an older release than the installed one.
	PinnedVersion string `json:"pinnedVersion,omitempty"`
	// AutomaticChecks looks for releases every six hours. It never
	// installs anything.
	AutomaticChecks bool      `json:"automaticChecks"`
	UpdatedAt       time.Time `json:"updatedAt,omitzero"`
}

// InstalledRelease is the release the desired generation runs.
type InstalledRelease struct {
	Version       string `json:"version"`
	Channel       string `json:"channel"`
	ReleaseCommit string `json:"releaseCommit,omitempty"`
	ServerCommit  string `json:"serverCommit,omitempty"`
	Verified      bool   `json:"verified"`
	ServerImage   string `json:"serverImage"`
	Generation    uint64 `json:"generation"`
}

// AvailableRelease is a verified release that the policy selects.
type AvailableRelease struct {
	Version       string             `json:"version"`
	Channel       string             `json:"channel"`
	ReleaseCommit string             `json:"releaseCommit"`
	ServerCommit  string             `json:"serverCommit"`
	Inherited     bool               `json:"inheritedServer"`
	Notes         *release.Notes     `json:"notes,omitempty"`
	Assessment    release.Assessment `json:"assessment"`
	// Supervisor is the package of this release for the host platform.
	Supervisor *SupervisorPackage `json:"supervisor,omitempty"`
}

// SupervisorPackage is the Supervisor package of a release.
type SupervisorPackage struct {
	Version   string `json:"version"`
	Platform  string `json:"platform"`
	SizeBytes int64  `json:"sizeBytes"`
	SHA256    string `json:"sha256"`
	// Newer is true when the package is newer than the running Supervisor.
	Newer bool `json:"newer"`
}

// UpdateCheck is the result of the latest release check.
type UpdateCheck struct {
	CheckedAt     time.Time         `json:"checkedAt"`
	Succeeded     bool              `json:"succeeded"`
	Error         *ReleaseError     `json:"error,omitempty"`
	LastSuccessAt *time.Time        `json:"lastSuccessAt,omitempty"`
	Channel       string            `json:"channel"`
	PinnedVersion string            `json:"pinnedVersion,omitempty"`
	Available     *AvailableRelease `json:"available,omitempty"`
}

// RecoveryPoint is the verified archive an update can restore.
type RecoveryPoint struct {
	Archive        string    `json:"archive"`
	SHA256         string    `json:"sha256"`
	SizeBytes      int64     `json:"sizeBytes"`
	SchemaVersion  int64     `json:"schemaVersion"`
	InstallationID string    `json:"installationId"`
	ServerVersion  string    `json:"serverVersion"`
	CreatedAt      time.Time `json:"createdAt"`
	VerifiedAt     time.Time `json:"verifiedAt,omitzero"`
	// Protected is true when the Supervisor holds its own verified copy
	// outside the Server volume.
	Protected bool `json:"protected"`
}

// ServerBuild is what a Server image reports about itself.
type ServerBuild struct {
	Interface     int    `json:"interface"`
	Version       string `json:"version"`
	Channel       string `json:"channel"`
	Commit        string `json:"commit"`
	SchemaVersion int64  `json:"schemaVersion"`
	// Features are additions to the interface the image supports.
	Features []string `json:"features,omitempty"`
}

// UpdateTransaction is the public state of a Server update. It contains
// no secret.
type UpdateTransaction struct {
	// Header holds the identity, phase, and commit decision. After a
	// commit decision, recovery rolls forward and never restores the
	// recovery point.
	txn.Header
	// From and To are coordinated release versions.
	From                string         `json:"from"`
	To                  string         `json:"to"`
	PreviousGeneration  uint64         `json:"previousGeneration"`
	CandidateGeneration uint64         `json:"candidateGeneration,omitempty"`
	FinalGeneration     uint64         `json:"finalGeneration,omitempty"`
	InstallationID      string         `json:"installationId"`
	PreviousBuild       *ServerBuild   `json:"previousBuild,omitempty"`
	CandidateBuild      *ServerBuild   `json:"candidateBuild,omitempty"`
	RecoveryPoint       *RecoveryPoint `json:"recoveryPoint,omitempty"`
	Changes             []string       `json:"changes"`
	Failure             *ReleaseError  `json:"failure,omitempty"`
	Actor               *state.Actor   `json:"actor,omitempty"`
}

// updateRecord is the durable record: the public view and the candidate
// desired state. The previous desired state is the stored previous
// generation, which this Supervisor authenticated when it was created.
type updateRecord struct {
	View      UpdateTransaction       `json:"view"`
	Candidate deployment.DesiredState `json:"candidate"`
}

// Head makes the record a txn.Record.
func (r *updateRecord) Head() *txn.Header { return &r.View.Header }

func (s *Supervisor) updateJournal() *txn.Journal[*updateRecord] {
	return txn.NewJournal(txn.StateRecord(s.store, state.RecordUpdateTransaction), func() *updateRecord { return &updateRecord{} })
}

// UpdateResult is one entry of the update history.
type UpdateResult struct {
	ID            string         `json:"id"`
	JobID         string         `json:"jobId"`
	From          string         `json:"from"`
	To            string         `json:"to"`
	Result        string         `json:"result"`
	Code          string         `json:"code,omitempty"`
	Message       string         `json:"message,omitempty"`
	RecoveryPoint *RecoveryPoint `json:"recoveryPoint,omitempty"`
	Actor         *state.Actor   `json:"actor,omitempty"`
	StartedAt     time.Time      `json:"startedAt"`
	FinishedAt    time.Time      `json:"finishedAt"`
}

const maxUpdateHistory = 20

// Maintenance is the part of the Docker runtime that updates and backups
// use besides the life cycle.
type Maintenance interface {
	Pull(ctx context.Context, project *types.Project, progress runtime.Progress) error
	RunMaintenance(ctx context.Context, project *types.Project, desired deployment.DesiredState, policy deployment.Policy, line func([]byte)) (runtime.MaintenanceResult, error)
	ImagePresent(ctx context.Context, reference string) (bool, error)
	VolumeSizes(ctx context.Context, projectName string, names []string) (map[string]int64, error)
	CopyArchiveFrom(ctx context.Context, projectName, archive string) (io.ReadCloser, int64, error)
	CopyArchiveTo(ctx context.Context, projectName, archive string, size int64, content io.Reader) error
}

// SetMaintenance replaces the maintenance runtime. Tests use it.
func (s *Supervisor) SetMaintenance(m Maintenance) { s.maint = m }

// UpdatePolicy returns the stored policy, or the default: the channel of
// the desired generation, no pin, automatic checks on.
func (s *Supervisor) UpdatePolicy() (UpdatePolicy, error) {
	var policy UpdatePolicy
	err := s.store.Record(state.RecordUpdatePolicy, &policy)
	if err == nil {
		return policy, nil
	}
	if !errors.Is(err, state.ErrNotFound) {
		return UpdatePolicy{}, err
	}
	generation, err := s.store.Desired()
	if err != nil {
		return UpdatePolicy{Channel: deployment.ChannelStable, AutomaticChecks: true}, nil
	}
	return UpdatePolicy{Channel: generation.Desired.Channel, AutomaticChecks: true}, nil
}

// SetUpdatePolicy changes the channel, the pin, and automatic checks. A pin
// must name a release that is not older than the installed one, so a
// policy change can never downgrade the Server. Changing the policy
// installs nothing.
func (s *Supervisor) SetUpdatePolicy(ctx context.Context, policy UpdatePolicy) (UpdatePolicy, error) {
	if policy.Channel != deployment.ChannelStable && policy.Channel != deployment.ChannelBeta {
		return UpdatePolicy{}, fmt.Errorf("%w: channel must be stable or beta", deployment.ErrInvalid)
	}
	generation, err := s.store.Desired()
	if errors.Is(err, state.ErrNotFound) {
		return UpdatePolicy{}, ErrNoDeployment
	}
	if err != nil {
		return UpdatePolicy{}, err
	}
	if pinned := policy.PinnedVersion; pinned != "" {
		if !deployment.ValidVersion(pinned) {
			return UpdatePolicy{}, fmt.Errorf("%w: %q is not a release version", deployment.ErrInvalid, pinned)
		}
		if policy.Channel == deployment.ChannelStable && release.IsBeta(pinned) {
			return UpdatePolicy{}, fmt.Errorf("%w: the stable channel cannot pin a beta release", deployment.ErrInvalid)
		}
		if release.Compare(pinned, generation.Desired.ServerVersion) < 0 {
			return UpdatePolicy{}, fmt.Errorf("%w: %s is older than the installed %s; Managed never downgrades", deployment.ErrInvalid, pinned, generation.Desired.ServerVersion)
		}
		// The pin must be a listed release. The metadata is refreshed to
		// answer, which also proves the release is authentic.
		if _, err := s.releases.Resolve(ctx, policy.Channel, pinned); err != nil {
			return UpdatePolicy{}, err
		}
	}
	policy.UpdatedAt = time.Now().UTC()
	if err := s.store.PutRecord(state.RecordUpdatePolicy, policy); err != nil {
		return UpdatePolicy{}, err
	}
	return policy, nil
}

// installed describes the desired generation for release assessment.
func installedRelease(generation state.Generation) InstalledRelease {
	desired := generation.Desired
	return InstalledRelease{
		Version: desired.ServerVersion, Channel: desired.Channel, ReleaseCommit: desired.Release.Commit,
		ServerCommit: desired.Release.ServerCommit, Verified: desired.Release.Verified,
		ServerImage: desired.Images.Server, Generation: generation.Number,
	}
}

func (s *Supervisor) assessmentInput(generation state.Generation) (release.Installed, release.Host) {
	desired := generation.Desired
	network, _ := desired.EffectiveNetwork()
	platform := desired.Platform
	if platform == "" {
		platform = s.hostPlatform
	}
	return release.Installed{
		Version: desired.ServerVersion, Platform: platform, Images: desired.Images,
		UsesProxy:  network.Remote.Mode == deployment.RemoteManagedHTTPS,
		UsesTunnel: network.Remote.Mode == deployment.RemoteCloudflareTunnel,
	}, release.Host{
		DeploymentSchemaMin: deployment.MinSchemaVersion, DeploymentSchemaMax: deployment.SchemaVersion,
		SupervisorProtocol: state.ProtocolVersion,
	}
}

// CheckUpdates refreshes the signed metadata and stores what the policy
// selects. It installs nothing.
func (s *Supervisor) CheckUpdates(ctx context.Context) (UpdateCheck, error) {
	s.checkMu.Lock()
	defer s.checkMu.Unlock()
	generation, err := s.store.Desired()
	if errors.Is(err, state.ErrNotFound) {
		return UpdateCheck{}, ErrNoDeployment
	}
	if err != nil {
		return UpdateCheck{}, err
	}
	policy, err := s.UpdatePolicy()
	if err != nil {
		return UpdateCheck{}, err
	}
	var previous UpdateCheck
	_ = s.store.Record(state.RecordUpdateCheck, &previous)
	now := time.Now().UTC()
	check := UpdateCheck{CheckedAt: now, Channel: policy.Channel, PinnedVersion: policy.PinnedVersion, LastSuccessAt: previous.LastSuccessAt}

	inventory, err := s.releases.Resolve(ctx, policy.Channel, policy.PinnedVersion)
	if err != nil {
		failure := classifyRelease(err)
		check.Error = &failure
		s.logger.Warn("release check failed", "code", failure.Code, "error", err)
		if storeErr := s.store.PutRecord(state.RecordUpdateCheck, check); storeErr != nil {
			return check, storeErr
		}
		return check, nil
	}
	check.Succeeded = true
	check.LastSuccessAt = &now
	check.Available = s.available(generation, inventory)
	if err := s.store.PutRecord(state.RecordUpdateCheck, check); err != nil {
		return check, err
	}
	return check, nil
}

func (s *Supervisor) available(generation state.Generation, inventory release.Inventory) *AvailableRelease {
	installed, host := s.assessmentInput(generation)
	available := &AvailableRelease{
		Version: inventory.Version, Channel: inventory.Channel, ReleaseCommit: inventory.Commit,
		ServerCommit: inventory.ServerCommit, Inherited: inventory.ServerCommit != inventory.Commit,
		Notes: inventory.Notes, Assessment: release.Assess(installed, inventory, host),
	}
	if pkg := inventory.Package(installed.Platform); pkg != nil {
		available.Supervisor = &SupervisorPackage{
			Version: inventory.Version, Platform: pkg.Platform, SizeBytes: pkg.SizeBytes, SHA256: pkg.SHA256,
			Newer: deployment.ValidVersion(Version) && release.Compare(inventory.Version, Version) > 0,
		}
	}
	return available
}

// LastUpdateCheck returns the stored release check, if any.
func (s *Supervisor) LastUpdateCheck() (*UpdateCheck, error) {
	var check UpdateCheck
	err := s.store.Record(state.RecordUpdateCheck, &check)
	if errors.Is(err, state.ErrNotFound) {
		return nil, nil
	}
	return &check, err
}

// UpdateHistory returns recent update results, newest first.
func (s *Supervisor) UpdateHistory() ([]UpdateResult, error) {
	var history []UpdateResult
	err := s.store.Record(state.RecordUpdateHistory, &history)
	if errors.Is(err, state.ErrNotFound) {
		return []UpdateResult{}, nil
	}
	return history, err
}

func (s *Supervisor) appendHistory(result UpdateResult) {
	history, err := s.UpdateHistory()
	if err != nil {
		history = nil
	}
	history = append([]UpdateResult{result}, history...)
	if len(history) > maxUpdateHistory {
		history = history[:maxUpdateHistory]
	}
	if err := s.store.PutRecord(state.RecordUpdateHistory, history); err != nil {
		s.logger.Error("store update history", "error", err)
	}
}

// finishUpdate stores the terminal outcome and clears the transaction in
// one durable state operation. The maintenance job serializes history writes.
func (s *Supervisor) finishUpdate(result UpdateResult) error {
	history, err := s.UpdateHistory()
	if err != nil {
		return err
	}
	history = slices.DeleteFunc(history, func(entry UpdateResult) bool { return entry.ID == result.ID })
	history = append([]UpdateResult{result}, history...)
	if len(history) > maxUpdateHistory {
		history = history[:maxUpdateHistory]
	}
	return s.store.PutRecordAndDelete(state.RecordUpdateHistory, history, state.RecordUpdateTransaction)
}

// PendingUpdate returns the uncommitted update, if any.
func (s *Supervisor) PendingUpdate() (*UpdateTransaction, error) {
	record, err := s.readUpdate()
	if err != nil || record == nil {
		return nil, err
	}
	view := record.View
	return &view, nil
}

func (s *Supervisor) readUpdate() (*updateRecord, error) {
	record, err := s.updateJournal().Load()
	if errors.Is(err, txn.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read the update transaction: %w", err)
	}
	return record, nil
}

// writeUpdate durably stores the record before the step its phase names.
func (s *Supervisor) writeUpdate(record *updateRecord, phase string) error {
	journal := s.updateJournal()
	var err error
	if record.View.Phase == "" {
		err = journal.Begin(record, phase)
	} else {
		err = journal.Advance(record, phase)
	}
	if err != nil {
		return &jobs.CodedError{Code: "state_write_failed", Message: "The update transaction could not be recorded", Err: err}
	}
	return nil
}

// pendingUpdate refuses other host changes while an update is not
// resolved. Restarting the previous Server against a database that the
// candidate may have migrated would be unsafe.
func (s *Supervisor) pendingUpdate() error {
	if err := s.pendingSupervisorUpdate(); err != nil {
		return err
	}
	record, err := s.readUpdate()
	if err != nil {
		return &jobs.CodedError{Code: "update_pending", Message: "The update transaction cannot be read. Run tilecast-admin update recover", Err: err}
	}
	if record != nil {
		return &jobs.CodedError{Code: "update_pending", Message: "A Server update is in progress or needs recovery. Wait for it, or run tilecast-admin update recover"}
	}
	return nil
}

// pendingSupervisorUpdate blocks host changes while the package executor
// owns the Supervisor state, including while its new process answers health probes.
func (s *Supervisor) pendingSupervisorUpdate() error {
	request, err := s.packageDir().ReadRequest()
	if err != nil || request != nil {
		return &jobs.CodedError{Code: "update_pending", Message: "A Supervisor package update is in progress or needs recovery. Check tilecast-supervisor-update.service", Err: err}
	}
	return nil
}

// UpdateCheckItem is one preflight result.
type UpdateCheckItem struct {
	ID     string `json:"id"`
	Status string `json:"status"` // pass, warn, fail
	Code   string `json:"code,omitempty"`
	Detail string `json:"detail,omitempty"`
}

// UpdatePlan is what an update would do, before it starts.
type UpdatePlan struct {
	Installed InstalledRelease  `json:"installed"`
	Target    *AvailableRelease `json:"target,omitempty"`
	// Installable is true when no check failed.
	Installable bool              `json:"installable"`
	Checks      []UpdateCheckItem `json:"checks"`
	// RecoveryEstimateBytes approximates the recovery point size.
	RecoveryEstimateBytes int64 `json:"recoveryEstimateBytes"`
	// Restarts names the services the update restarts.
	Restarts []string `json:"restarts"`
	// DatabaseMigration is true when the candidate has a newer schema. It
	// is known only after the candidate image is downloaded.
	DatabaseMigration *bool `json:"databaseMigration,omitempty"`
}

// PlanUpdate checks what installing version would do. It changes nothing.
func (s *Supervisor) PlanUpdate(ctx context.Context, version string) (UpdatePlan, error) {
	generation, err := s.store.Desired()
	if errors.Is(err, state.ErrNotFound) {
		return UpdatePlan{}, ErrNoDeployment
	}
	if err != nil {
		return UpdatePlan{}, err
	}
	plan, _, err := s.planUpdate(ctx, generation, version, false)
	return plan, err
}

// planUpdate evaluates an update. inJob is true when the update job itself
// runs the plan and therefore holds the maintenance slot.
func (s *Supervisor) planUpdate(ctx context.Context, generation state.Generation, version string, inJob bool) (UpdatePlan, release.Inventory, error) {
	plan := UpdatePlan{Installed: installedRelease(generation), Checks: []UpdateCheckItem{}, Restarts: []string{}}
	add := func(id, status, code, detail string) {
		plan.Checks = append(plan.Checks, UpdateCheckItem{ID: id, Status: status, Code: code, Detail: detail})
	}
	policy, err := s.UpdatePolicy()
	if err != nil {
		return plan, release.Inventory{}, err
	}
	inventory, err := s.releases.Resolve(ctx, policy.Channel, policy.PinnedVersion)
	if err != nil {
		failure := classifyRelease(err)
		add("release", "fail", failure.Code, failure.Message)
		return plan, release.Inventory{}, nil
	}
	if version != "" && inventory.Version != version {
		return plan, release.Inventory{}, ErrUpdateChanged
	}
	plan.Target = s.available(generation, inventory)
	assessment := plan.Target.Assessment
	if !assessment.Newer && len(assessment.Blockers) == 1 && assessment.Blockers[0].Code == "installed" {
		add("release", "fail", "installed", assessment.Blockers[0].Detail)
		return plan, inventory, nil
	}
	add("release", "pass", "metadata_verified", fmt.Sprintf("Tilecast %s is listed in the signed release metadata.", inventory.Version))
	for _, blocker := range assessment.Blockers {
		add("compatibility", "fail", blocker.Code, blocker.Detail)
	}
	for _, warning := range assessment.Warnings {
		add("compatibility", "warn", warning.Code, warning.Detail)
	}
	if _, err := s.releases.VerifyServer(ctx, inventory); err != nil {
		failure := classifyRelease(err)
		add("provenance", "fail", failure.Code, failure.Message)
	} else {
		add("provenance", "pass", "provenance_verified", "The Server image attestation names the Tilecast release workflow and build "+shortCommit(inventory.ServerCommit)+".")
	}
	s.hostPreflight(ctx, generation, add, &plan, inJob)
	plan.Restarts = append(plan.Restarts, assessment.Changes...)
	if !slices.Contains(plan.Restarts, deployment.ServiceServer) {
		plan.Restarts = append(plan.Restarts, deployment.ServiceServer)
	}
	plan.Installable = true
	for _, item := range plan.Checks {
		if item.Status == "fail" {
			plan.Installable = false
		}
	}
	return plan, inventory, nil
}

func shortCommit(commit string) string {
	if len(commit) > 12 {
		return commit[:12]
	}
	return commit
}

// hostPreflight checks the installation and the host for an update.
func (s *Supervisor) hostPreflight(ctx context.Context, generation state.Generation, add func(id, status, code, detail string), plan *UpdatePlan, inJob bool) {
	if s.maint == nil {
		add("runtime", "fail", "maintenance_unavailable", "The container runtime cannot run maintenance commands.")
		return
	}
	if running := s.jobs.Running(); running != "" && !inJob {
		add("jobs", "fail", "operation_in_progress", "Another maintenance operation is running.")
	}
	if err := s.pendingUpdate(); err != nil {
		add("transactions", "fail", "update_pending", "An earlier update needs recovery first.")
	} else if record, err := s.readTransaction(); err != nil || record != nil {
		add("transactions", "fail", "network_change_pending", "A network change is not finished. Confirm or cancel it first.")
	} else if _, err := s.secrets.Read("settings_rollback"); err == nil {
		add("transactions", "fail", "settings_recovery_pending", "An earlier settings change needs recovery. Run repair first.")
	} else if err := s.pendingTransaction(txnUpdate, txnNetwork, txnSettings); err != nil {
		var coded *jobs.CodedError
		if errors.As(err, &coded) {
			add("transactions", "fail", coded.Code, coded.Message+".")
		} else {
			add("transactions", "fail", "transaction_pending", "Another host change needs recovery first.")
		}
	} else {
		add("transactions", "pass", "", "")
	}
	pointers, _ := s.store.Pointers()
	if pointers.KnownGood != generation.Number {
		add("deployment", "fail", "deployment_not_converged", "The current configuration has not passed its health check. Run repair first.")
	} else {
		add("deployment", "pass", "", fmt.Sprintf("generation %d", generation.Number))
	}
	if err := s.probe(ctx, probeURL(generation.Desired)); err != nil {
		add("server", "fail", "server_not_ready", "Tilecast Server is not ready, so the recovery point cannot be trusted: "+err.Error())
	} else if s.loopbackIdentity(ctx, generation.Desired) == "" {
		add("server", "fail", "identity_unavailable", "Tilecast Server did not report its installation identity.")
	} else {
		add("server", "pass", "", "")
	}
	if present, err := s.maint.ImagePresent(ctx, generation.Desired.Images.Server); err != nil || !present {
		add("rollback-image", "warn", "rollback_image_download", "The current Server image is not on this host. It is downloaded again before the update stops anything.")
	} else {
		add("rollback-image", "pass", "", "")
	}
	sizes, err := s.maint.VolumeSizes(ctx, generation.Desired.ProjectName, []string{"tilecast_data", "postgres_data"})
	if err != nil {
		add("storage", "warn", "storage_unknown", "The size of the Tilecast data could not be measured.")
		return
	}
	estimate := sizes["tilecast_data"] + sizes["postgres_data"]
	plan.RecoveryEstimateBytes = estimate
	// The archive lands in the Docker volume and the protected copy in the
	// Supervisor state directory. One gibibyte is kept for the candidate
	// image and two more as a reserve.
	const reserve = 3 << 30
	var dockerRoot string
	if info, err := s.engine.Info(ctx); err == nil {
		dockerRoot = info.RootDir
	}
	stateFree, _, stateErr := space(s.paths.StateDir)
	if dockerRoot == "" || stateErr != nil {
		add("storage", "warn", "storage_unknown", "Free space could not be measured.")
		return
	}
	dockerFree, _, dockerErr := space(dockerRoot)
	if dockerErr != nil {
		add("storage", "warn", "storage_unknown", "Free space could not be measured.")
		return
	}
	need := map[string]uint64{dockerRoot: uint64(estimate) + reserve}
	if sameFilesystem(dockerRoot, s.paths.StateDir) {
		need[dockerRoot] += uint64(estimate)
	} else {
		need[s.paths.StateDir] = uint64(estimate) + 1<<30
	}
	free := map[string]uint64{dockerRoot: dockerFree, s.paths.StateDir: stateFree}
	for path, required := range need {
		if free[path] < required {
			add("storage", "fail", "insufficient_storage", fmt.Sprintf("%s has %s free; the recovery point and the update need about %s. Free space first. Tilecast does not delete media to make room.", path, humanBytes(free[path]), humanBytes(required)))
			return
		}
	}
	add("storage", "pass", "", fmt.Sprintf("about %s for the recovery point", humanBytes(uint64(estimate))))
}

// StartUpdate starts a Server update to version, which must be the release
// that the policy selects now. The Supervisor resolves every image from
// the signed metadata again in the job; a caller names only the version.
func (s *Supervisor) StartUpdate(origin Origin, version string) (state.Job, error) {
	if !deployment.ValidVersion(version) {
		return state.Job{}, fmt.Errorf("%w: %q is not a release version", deployment.ErrInvalid, version)
	}
	generation, err := s.store.Desired()
	if errors.Is(err, state.ErrNotFound) {
		return state.Job{}, ErrNoDeployment
	}
	if err != nil {
		return state.Job{}, err
	}
	if record, err := s.readUpdate(); err != nil || record != nil {
		return state.Job{}, ErrUpdatePending
	}
	if record, err := s.readTransaction(); err != nil || record != nil {
		return state.Job{}, ErrNetworkPending
	}
	if s.maint == nil {
		return state.Job{}, errors.New("the container runtime cannot run maintenance commands")
	}
	return s.jobs.Start(jobs.Request{Kind: JobServerUpdate, Requester: origin.Requester, Actor: origin.Actor, Generation: generation.Number}, func(ctx context.Context, report *jobs.Reporter) error {
		return s.runUpdate(ctx, report, origin, version)
	})
}

func (s *Supervisor) runUpdate(ctx context.Context, report *jobs.Reporter, origin Origin, version string) error {
	if err := s.requireRecoveredSettings(); err != nil {
		return err
	}
	current, err := s.store.Desired()
	if err != nil {
		return err
	}
	report.Phase(StageChecking, 2)
	plan, inventory, err := s.planUpdate(ctx, current, version, true)
	if errors.Is(err, ErrUpdateChanged) {
		return &jobs.CodedError{Code: "update_changed", Message: "The available update changed. Check for updates again", Err: err}
	}
	if err != nil {
		return err
	}
	for _, item := range plan.Checks {
		if item.Status == "fail" {
			return &jobs.CodedError{Code: item.Code, Message: item.Detail}
		}
	}
	report.Phase(StageVerify, 6)
	provenance, err := s.releases.VerifyServer(ctx, inventory)
	if err != nil {
		failure := classifyRelease(err)
		return &jobs.CodedError{Code: failure.Code, Message: failure.Message, Err: err}
	}
	if err := report.Checkpoint(CheckpointUpdateResolved); err != nil {
		return err
	}
	policy, _ := s.UpdatePolicy()
	candidate := s.candidateState(current.Desired, inventory, provenance, policy)
	if err := candidate.Validate(); err != nil {
		return &jobs.CodedError{Code: "invalid_release", Message: "The release cannot be expressed as a managed deployment", Err: err}
	}

	report.Phase(StageDownload, 10)
	currentProject, err := s.project(ctx, current)
	if err != nil {
		return &jobs.CodedError{Code: "render_failed", Message: "The current deployment could not be prepared", Err: err}
	}
	candidateProject, err := s.project(ctx, state.Generation{Number: current.Number, Desired: candidate})
	if err != nil {
		return &jobs.CodedError{Code: "render_failed", Message: "The update could not be prepared", Err: err}
	}
	progress := progressReporter{report: report}
	// Both sets of images are on the host before anything stops: the
	// candidate to start, and the current one to roll back to.
	if err := s.maint.Pull(ctx, currentProject, progress); err != nil {
		return &jobs.CodedError{Code: "rollback_image_unavailable", Message: "The current images could not be confirmed on this host, so the update did not start", Err: err}
	}
	if err := s.maint.Pull(ctx, candidateProject, progress); err != nil {
		return &jobs.CodedError{Code: "download_failed", Message: "The update could not be downloaded. Nothing was changed", Err: err}
	}
	if err := report.Checkpoint(CheckpointUpdateImages); err != nil {
		return err
	}
	previousBuild, err := s.serverBuild(ctx, current.Desired, currentProject)
	if err != nil {
		return &jobs.CodedError{Code: "maintenance_unsupported", Message: "The installed Server cannot create a recovery point. Update it with a release that supports Tilecast Managed updates", Err: err}
	}
	candidateBuild, err := s.serverBuild(ctx, candidate, candidateProject)
	if err != nil {
		return &jobs.CodedError{Code: "maintenance_unsupported", Message: "The new Server image does not answer the maintenance interface", Err: err}
	}
	if candidateBuild.Commit != inventory.ServerCommit {
		return &jobs.CodedError{Code: "build_identity_mismatch", Message: fmt.Sprintf("The new Server image reports build %s, but the signed release names %s", shortCommit(candidateBuild.Commit), shortCommit(inventory.ServerCommit))}
	}
	if candidateBuild.SchemaVersion < previousBuild.SchemaVersion {
		return &jobs.CodedError{Code: "downgrade", Message: "The new Server has an older database schema than the installed one"}
	}

	expected := s.loopbackIdentity(ctx, current.Desired)
	if expected == "" {
		return &jobs.CodedError{Code: "identity_unavailable", Message: "Tilecast Server did not report its installation identity, so the update did not start"}
	}
	now := time.Now().UTC()
	record := &updateRecord{
		View: UpdateTransaction{
			Header: txn.Header{ID: uuid.NewString(), Kind: JobServerUpdate, JobID: report.JobID(), CreatedAt: now},
			From:   current.Desired.ServerVersion, To: inventory.Version,
			PreviousGeneration: current.Number, InstallationID: expected,
			PreviousBuild: &previousBuild, CandidateBuild: &candidateBuild,
			Changes: plan.Target.Assessment.Changes, Actor: origin.Actor,
		},
		Candidate: candidate,
	}
	if err := s.writeUpdate(record, UpdatePrepared); err != nil {
		return err
	}
	if err := report.Checkpoint(CheckpointUpdatePrepared); err != nil {
		return s.abortUpdate(ctx, report, record, err)
	}

	// From here the Server stops. A failure before the candidate starts
	// restarts the previous Server; the database is unchanged.
	report.Phase(StageBackup, 20)
	if err := s.writeUpdate(record, UpdateStoppingServer); err != nil {
		return s.abortUpdate(ctx, report, record, err)
	}
	lifecycle, err := deployment.RenderLifecycle(ctx, current.Desired, s.policy, s.paths.StateDir)
	if err != nil {
		return s.abortUpdate(ctx, report, record, err)
	}
	if err := s.engine.Stop(ctx, lifecycle, []string{deployment.ServiceServer}, progress); err != nil {
		return s.abortUpdate(ctx, report, record, &jobs.CodedError{Code: "stop_failed", Message: "The Server could not be stopped for the recovery point", Err: err})
	}
	if err := s.writeUpdate(record, UpdateBackupRunning); err != nil {
		return s.abortUpdate(ctx, report, record, err)
	}
	point, err := s.createRecoveryPoint(ctx, report, current, currentProject, expected)
	if err != nil {
		return s.abortUpdate(ctx, report, record, err)
	}
	record.View.RecoveryPoint = point
	if err := s.writeUpdate(record, UpdateBackupCreated); err != nil {
		return s.abortUpdate(ctx, report, record, err)
	}
	if err := report.Checkpoint(CheckpointUpdateBackup); err != nil {
		return s.abortUpdate(ctx, report, record, err)
	}
	report.Phase(StageBackupTest, 45)
	if err := s.verifyRecoveryPoint(ctx, current, currentProject, point); err != nil {
		return s.abortUpdate(ctx, report, record, err)
	}
	if err := report.Checkpoint(CheckpointUpdateVerified); err != nil {
		return s.abortUpdate(ctx, report, record, err)
	}
	if err := s.protectRecoveryPoint(ctx, record.View.ID, current.Desired.ProjectName, point); err != nil {
		return s.abortUpdate(ctx, report, record, err)
	}
	if err := s.writeUpdate(record, UpdateBackupProtected); err != nil {
		return s.abortUpdate(ctx, report, record, err)
	}
	if err := report.Checkpoint(CheckpointUpdateProtected); err != nil {
		return s.abortUpdate(ctx, report, record, err)
	}

	// The candidate generation and the phase that says the database may
	// now change are stored in one transaction.
	report.Phase(StageInstall, 55)
	record.View.Phase = UpdateCandidateApplying
	record.View.UpdatedAt = time.Now().UTC()
	candidateGeneration, err := s.store.PutDesiredAndRecord(current.Number, candidate, "update to "+inventory.Version, state.RecordUpdateTransaction, func(generation state.Generation) any {
		record.View.CandidateGeneration = generation.Number
		return record
	})
	if err != nil {
		return s.abortUpdate(ctx, report, record, &jobs.CodedError{Code: "state_write_failed", Message: "The update could not be recorded", Err: err})
	}
	if err := report.Generation(candidateGeneration.Number); err != nil {
		s.logger.Warn("record job generation", "error", err)
	}
	return s.completeUpdate(ctx, report, record, candidateGeneration)
}

// candidateState is the current desired state with the images and
// release evidence of the inventory, fenced until the update commits.
// Every other setting is kept.
func (s *Supervisor) candidateState(current deployment.DesiredState, inventory release.Inventory, provenance release.Provenance, policy UpdatePolicy) deployment.DesiredState {
	candidate := current
	candidate.ServerVersion = inventory.Version
	candidate.Channel = policy.Channel
	if candidate.Channel == deployment.ChannelStable && release.IsBeta(inventory.Version) {
		candidate.Channel = deployment.ChannelBeta
	}
	platform := current.Platform
	if platform == "" {
		platform = s.hostPlatform
	}
	candidate.Images = deployment.Images{Server: inventory.Server.Image, Postgres: inventory.Services.Postgres.Image}
	if proxy := inventory.Services.Proxy; proxy != nil && slices.Contains(proxy.Platforms, platform) {
		candidate.Images.Proxy = proxy.Image
	}
	if tunnel := inventory.Services.Tunnel; tunnel != nil && slices.Contains(tunnel.Platforms, platform) {
		candidate.Images.Tunnel = tunnel.Image
	}
	candidate.Release = deployment.ReleaseRecord{
		Verified: true, Commit: inventory.Commit, ServerSigner: provenance.Signer,
		VerifiedAt: time.Now().UTC().Truncate(time.Second), ServerCommit: inventory.ServerCommit,
	}
	candidate.Maintenance = deployment.MaintenanceUpdate
	return candidate
}

// completeUpdate applies and verifies the candidate, then commits. A
// resumed transaction after a restart enters here too.
func (s *Supervisor) completeUpdate(ctx context.Context, report *jobs.Reporter, record *updateRecord, candidate state.Generation) error {
	if err := s.reconcileWith(ctx, report, candidate, false); err != nil {
		code := "candidate_not_ready"
		var coded *jobs.CodedError
		if errors.As(err, &coded) && coded.Code == "apply_failed" {
			code = "candidate_start_failed"
		}
		return s.rollbackUpdate(ctx, report, record, &jobs.CodedError{Code: code, Message: "The new version did not become ready, which can mean its database migration failed", Err: err})
	}
	if err := report.Checkpoint(CheckpointUpdateApplied); err != nil {
		return s.rollbackUpdate(ctx, report, record, err)
	}
	report.Phase(StageHealth, 85)
	if err := s.verifyCandidate(ctx, candidate.Desired, record.View.InstallationID); err != nil {
		return s.rollbackUpdate(ctx, report, record, err)
	}
	if err := s.writeUpdate(record, UpdateCandidateVerified); err != nil {
		return s.rollbackUpdate(ctx, report, record, err)
	}
	if err := report.Checkpoint(CheckpointUpdateHealthy); err != nil {
		return s.rollbackUpdate(ctx, report, record, err)
	}
	return s.commitUpdate(ctx, report, record, candidate)
}

// verifyCandidate checks the identity, the build, and every route of a
// running candidate.
func (s *Supervisor) verifyCandidate(ctx context.Context, desired deployment.DesiredState, installationID string) error {
	if got := s.loopbackIdentity(ctx, desired); got != installationID {
		return &jobs.CodedError{Code: "identity_mismatch", Message: "The new version reports a different installation identity"}
	}
	services, err := s.engine.Services(ctx, desired.ProjectName)
	if err != nil {
		return &jobs.CodedError{Code: "verify_failed", Message: "The running services could not be inspected", Err: err}
	}
	if err := checkRunningServer(services, desired); err != nil {
		return err
	}
	if desired.Network != nil {
		if _, err := s.verifyRoutes(ctx, desired, installationID); err != nil {
			code, message := failureOf(err)
			return &jobs.CodedError{Code: "route_" + strings.TrimPrefix(code, "route_"), Message: message, Err: err}
		}
	}
	return nil
}

// checkRunningServer requires exactly one Server service, running the
// Server image of desired. A missing service or a missing image digest is
// a failure, not a pass: the check is evidence that the signed release
// runs.
func checkRunningServer(services []runtime.ServiceStatus, desired deployment.DesiredState) error {
	want := deployment.Digest(desired.Images.Server)
	found := false
	for _, service := range services {
		if service.Service != deployment.ServiceServer {
			continue
		}
		if found || service.ImageDigest == "" || service.ImageDigest != want {
			return &jobs.CodedError{Code: "build_identity_mismatch", Message: "The running Server is not the image of the signed release"}
		}
		found = true
	}
	if !found {
		return &jobs.CodedError{Code: "build_identity_mismatch", Message: "The running Server image could not be confirmed"}
	}
	return nil
}

// commitUpdate records the irreversible decision to keep the candidate
// data before it removes the maintenance fence. The transaction stays
// until the unfenced deployment passes every check of the candidate;
// recovery after the decision only rolls forward.
func (s *Supervisor) commitUpdate(ctx context.Context, report *jobs.Reporter, record *updateRecord, candidate state.Generation) error {
	report.Phase(StageComplete, 92)
	final := candidate.Desired
	final.Maintenance = ""
	record.View.Phase = UpdateCommitting
	record.View.UpdatedAt = time.Now().UTC()
	finalGeneration := candidate
	if record.View.FinalGeneration != 0 {
		stored, err := s.store.Generation(record.View.FinalGeneration)
		if err != nil {
			return &jobs.CodedError{Code: "commit_failed", Message: "The committed deployment is not readable. Run tilecast-admin update recover", Err: err}
		}
		finalGeneration = stored
	}
	if record.View.FinalGeneration == 0 {
		// The commit decision is stored with the unfenced generation, before
		// the fence comes off. From here the Server accepts administrative
		// changes, so restoring the recovery point would lose acknowledged
		// work: recovery only rolls forward.
		if err := record.View.Decide(txn.Commit); err != nil {
			return err
		}
		stored, err := s.store.PutDesiredAndRecord(candidate.Number, final, "commit update to "+record.View.To, state.RecordUpdateTransaction, func(generation state.Generation) any {
			record.View.FinalGeneration = generation.Number
			return record
		})
		if err != nil {
			record.View.Decision = txn.Undecided
			record.View.FinalGeneration = 0
			return s.rollbackUpdate(ctx, report, record, &jobs.CodedError{Code: "state_write_failed", Message: "The update could not be committed", Err: err})
		}
		finalGeneration = stored
	}
	// The final generation and committing phase are the durable decision
	// to keep the candidate data. The unfenced Server can acknowledge
	// writes as soon as it starts. Recovery must only move forward now.
	if err := s.reconcileWith(ctx, report, finalGeneration, true); err != nil {
		return commitIncomplete("The new version did not restart after its checks", err)
	}
	if err := s.verifyCandidate(ctx, finalGeneration.Desired, record.View.InstallationID); err != nil {
		return commitIncomplete("The new version did not pass its final checks", err)
	}
	return s.finishCommit(report, record)
}

// commitIncomplete ends a job after the commit decision without a
// rollback. The record stays, so repair and startup finish the commit.
func commitIncomplete(message string, err error) error {
	return &jobs.CodedError{Code: "commit_incomplete", Message: message + ". The update is committed and its data is kept; run repair or tilecast-admin update recover to finish it", Err: err}
}

func (s *Supervisor) finishCommit(report *jobs.Reporter, record *updateRecord) error {
	if err := s.finishUpdate(UpdateResult{
		ID: record.View.ID, JobID: record.View.JobID, From: record.View.From, To: record.View.To,
		Result: ResultCommitted, RecoveryPoint: record.View.RecoveryPoint, Actor: record.View.Actor,
		StartedAt: record.View.CreatedAt, FinishedAt: time.Now().UTC(),
	}); err != nil {
		return &jobs.CodedError{Code: "commit_failed", Message: "The update works, but it could not be recorded as committed. Run tilecast-admin update recover", Err: err}
	}
	s.pruneRecoveryPoints(record.View.ID)
	if report != nil {
		return report.Checkpoint(CheckpointUpdateCommitted)
	}
	return nil
}

// abortUpdate ends a transaction that failed before the candidate could
// change the database: it restarts the previous Server and keeps the
// recovery point.
func (s *Supervisor) abortUpdate(ctx context.Context, report *jobs.Reporter, record *updateRecord, cause error) error {
	code, message := updateFailure(cause)
	applyCtx := context.WithoutCancel(ctx)
	previous, err := s.store.Generation(record.View.PreviousGeneration)
	if err == nil {
		err = s.reconcileWith(applyCtx, report, previous, true)
	}
	result := UpdateResult{
		ID: record.View.ID, JobID: record.View.JobID, From: record.View.From, To: record.View.To,
		Result: ResultFailed, Code: code, Message: message, RecoveryPoint: record.View.RecoveryPoint,
		Actor: record.View.Actor, StartedAt: record.View.CreatedAt, FinishedAt: time.Now().UTC(),
	}
	if err != nil {
		// The database was not changed. Startup reconcile or repair can
		// start the previous Server later.
		s.logger.Error("restart the previous Server after a failed update", "error", err)
	}
	if finishErr := s.finishUpdate(result); finishErr != nil {
		return &jobs.CodedError{Code: "state_write_failed", Message: "The failed update outcome could not be recorded", Err: errors.Join(cause, err, finishErr)}
	}
	if err != nil {
		return &jobs.CodedError{Code: code, Message: message + " The previous version could not be restarted yet. Run repair", Err: errors.Join(cause, err)}
	}
	return &jobs.CodedError{Code: code, Message: message + " The previous version is running again.", Err: cause}
}

// rollbackUpdate restores the recovery point with the previous Server and
// applies the previous generation. It is idempotent: a resumed rollback
// enters with the phase it reached.
func (s *Supervisor) rollbackUpdate(ctx context.Context, report *jobs.Reporter, record *updateRecord, cause error) error {
	if !record.View.CanRollback() || record.View.FinalGeneration != 0 {
		// A committed update never restores its recovery point. A record
		// from an earlier Supervisor marks the decision with the final
		// generation only.
		return commitIncomplete("The update could not finish", cause)
	}
	code, message := updateFailure(cause)
	if record.View.Failure == nil {
		record.View.Failure = &ReleaseError{Code: code, Message: message}
	} else {
		code, message = record.View.Failure.Code, record.View.Failure.Message
	}
	// A rollback must finish even when the request that started it ends.
	ctx = context.WithoutCancel(ctx)
	if report != nil {
		report.Phase(StageRestore, 95)
	}
	fail := func(step string, err error) error {
		_ = s.writeUpdate(record, UpdateRollbackFailed)
		if report != nil {
			_ = report.Checkpoint("rollback-failed")
		}
		s.appendHistory(UpdateResult{
			ID: record.View.ID, JobID: record.View.JobID, From: record.View.From, To: record.View.To,
			Result: ResultRollbackFailed, Code: code, Message: step, RecoveryPoint: record.View.RecoveryPoint,
			Actor: record.View.Actor, StartedAt: record.View.CreatedAt, FinishedAt: time.Now().UTC(),
		})
		s.logger.Error("update rollback failed", "transaction", record.View.ID, "step", step, "error", err)
		return &jobs.CodedError{Code: "rollback_failed", Message: "The update failed and the previous version could not be restored: " + step + ". The recovery point, images, and secrets are kept. Run tilecast-admin update recover on the host", Err: errors.Join(cause, err)}
	}
	previous, err := s.store.Generation(record.View.PreviousGeneration)
	if err != nil {
		return fail("the previous deployment is not readable", err)
	}
	point := record.View.RecoveryPoint
	if point == nil || point.Archive == "" {
		return fail("the transaction has no recovery point", errors.New("missing recovery point"))
	}
	if record.View.Phase != UpdateRestored && record.View.Phase != UpdateReapplying {
		if err := s.writeUpdate(record, UpdateRollingBack); err != nil {
			return fail("the rollback could not be recorded", err)
		}
		// Stop the candidate, which may be running with the fence.
		current, err := s.store.Desired()
		if err == nil {
			var lifecycle *types.Project
			lifecycle, err = deployment.RenderLifecycle(ctx, current.Desired, s.policy, s.paths.StateDir)
			if err == nil {
				err = s.engine.Stop(ctx, lifecycle, []string{deployment.ServiceServer}, nil)
			}
		}
		if err != nil {
			return fail("the new version could not be stopped", err)
		}
		previousProject, err := s.project(ctx, previous)
		if err != nil {
			return fail("the previous deployment could not be prepared", err)
		}
		if err := s.ensureRecoveryPoint(ctx, record.View.ID, previous, previousProject, point); err != nil {
			return fail("the recovery point is not usable", err)
		}
		if err := s.writeUpdate(record, UpdateRestoring); err != nil {
			return fail("the restore could not be recorded", err)
		}
		if err := s.restoreRecoveryPoint(ctx, report, previous, previousProject, point); err != nil {
			return fail("the database and media restore failed", err)
		}
		if err := s.writeUpdate(record, UpdateRestored); err != nil {
			return fail("the restore could not be recorded", err)
		}
		if report != nil {
			_ = report.Checkpoint(CheckpointUpdateRestored)
		}
	}
	// The restored data matches the previous Server. Store the previous
	// desired state again as the newest generation and apply it.
	current, err := s.store.Desired()
	if err != nil {
		return fail("the deployment state is not readable", err)
	}
	reapply := current
	if current.Number != record.View.PreviousGeneration && !sameRelease(current.Desired, previous.Desired) {
		record.View.Phase = UpdateReapplying
		stored, err := s.store.PutDesiredAndRecord(current.Number, previous.Desired, fmt.Sprintf("rollback of update %s", record.View.ID), state.RecordUpdateTransaction, func(state.Generation) any { return record })
		if err != nil {
			return fail("the previous deployment could not be stored", err)
		}
		reapply = stored
	}
	if err := s.reconcileWith(ctx, report, reapply, true); err != nil {
		return fail("the previous version did not become ready", err)
	}
	if got := s.loopbackIdentity(ctx, reapply.Desired); got != record.View.InstallationID {
		return fail("the previous version reports a different installation identity", fmt.Errorf("identity %q", got))
	}
	if err := s.finishUpdate(UpdateResult{
		ID: record.View.ID, JobID: record.View.JobID, From: record.View.From, To: record.View.To,
		Result: ResultRolledBack, Code: code, Message: message, RecoveryPoint: record.View.RecoveryPoint,
		Actor: record.View.Actor, StartedAt: record.View.CreatedAt, FinishedAt: time.Now().UTC(),
	}); err != nil {
		return &jobs.CodedError{Code: "state_write_failed", Message: "The rollback outcome could not be recorded", Err: errors.Join(cause, err)}
	}
	if report != nil {
		_ = report.Checkpoint(CheckpointUpdateRolledBack)
	}
	return &jobs.CodedError{Code: code, Message: message + " The previous version and its data were restored.", Err: cause}
}

// sameRelease compares the parts of two desired states that a rollback
// restores.
func sameRelease(a, b deployment.DesiredState) bool {
	return a.ServerVersion == b.ServerVersion && a.Images == b.Images && a.Maintenance == b.Maintenance
}

func updateFailure(err error) (string, string) {
	var coded *jobs.CodedError
	switch {
	case errors.As(err, &coded):
		return coded.Code, coded.Message
	case errors.Is(err, context.Canceled):
		return "interrupted", "The Supervisor stopped during the update."
	default:
		return "update_failed", "The update failed."
	}
}

// maintenanceEvent is one JSON line of a Server maintenance command.
type maintenanceEvent struct {
	Type    string          `json:"type"`
	Phase   string          `json:"phase"`
	Percent int             `json:"percent"`
	Code    string          `json:"code"`
	Message string          `json:"message"`
	Archive *archiveSummary `json:"archive"`
	// Maintenance info fields.
	Interface     int      `json:"interface"`
	Version       string   `json:"version"`
	Channel       string   `json:"channel"`
	Commit        string   `json:"commit"`
	SchemaVersion int64    `json:"schemaVersion"`
	Features      []string `json:"features"`
	// Restore plan fields.
	IdentityMismatch bool `json:"identityMismatch"`
}

type archiveSummary struct {
	FileName        string `json:"fileName"`
	SizeBytes       int64  `json:"sizeBytes"`
	ArchiveSHA256   string `json:"archiveSha256"`
	TilecastVersion string `json:"tilecastVersion"`
	BuildCommit     string `json:"buildCommit"`
	SchemaVersion   int64  `json:"schemaVersion"`
	InstallationID  string `json:"installationId"`
	CreatedAt       string `json:"createdAt"`
}

// runServerCommand runs one maintenance command with the image of desired
// and returns its result event. A missing result, an error event, or a
// non-zero exit is a failure with the command's code.
func (s *Supervisor) runServerCommand(ctx context.Context, desired deployment.DesiredState, project *types.Project, command deployment.MaintenanceCommand, progress func(phase string, percent int)) (maintenanceEvent, error) {
	derived, err := deployment.MaintenanceProject(project, desired, s.policy, command)
	if err != nil {
		return maintenanceEvent{}, err
	}
	var result, failure *maintenanceEvent
	outcome, err := s.maint.RunMaintenance(ctx, derived, desired, s.policy, func(line []byte) {
		var event maintenanceEvent
		if json.Unmarshal(line, &event) != nil {
			return
		}
		switch event.Type {
		case "progress":
			if progress != nil {
				progress(event.Phase, event.Percent)
			}
		case "result":
			result = &event
		case "error":
			failure = &event
		}
	})
	if len(outcome.Stderr) > 0 {
		s.logger.Debug("maintenance command output", "command", command.Name(), "stderr", string(redactOutput(outcome.Stderr)))
	}
	if err != nil {
		return maintenanceEvent{}, &jobs.CodedError{Code: "maintenance_failed", Message: "The " + command.Name() + " command could not run", Err: err}
	}
	if failure != nil {
		return maintenanceEvent{}, &jobs.CodedError{Code: failure.Code, Message: failure.Message}
	}
	if outcome.ExitCode != 0 || result == nil {
		return maintenanceEvent{}, &jobs.CodedError{Code: "maintenance_failed", Message: fmt.Sprintf("The %s command ended with status %d and no result", command.Name(), outcome.ExitCode)}
	}
	return *result, nil
}

// redactOutput removes credentials from command output before it reaches
// the journal.
func redactOutput(raw []byte) []byte {
	text := string(raw)
	for _, marker := range []string{"postgres://", "postgresql://"} {
		for {
			start := strings.Index(text, marker)
			if start < 0 {
				break
			}
			end := strings.IndexAny(text[start:], " \n\t\"'")
			if end < 0 {
				end = len(text) - start
			}
			text = text[:start] + "[redacted database URL]" + text[start+end:]
		}
	}
	return []byte(text)
}

// serverBuild reads the maintenance interface of the Server image of
// desired. Interface 1 is the one this Supervisor speaks.
func (s *Supervisor) serverBuild(ctx context.Context, desired deployment.DesiredState, project *types.Project) (ServerBuild, error) {
	event, err := s.runServerCommand(ctx, desired, project, deployment.MaintenanceInfo(), nil)
	if err != nil {
		return ServerBuild{}, err
	}
	if event.Interface != 1 {
		return ServerBuild{}, fmt.Errorf("maintenance interface %d is not supported", event.Interface)
	}
	return ServerBuild{Interface: event.Interface, Version: event.Version, Channel: event.Channel, Commit: event.Commit, SchemaVersion: event.SchemaVersion, Features: event.Features}, nil
}

// createRecoveryPoint runs the Server's backup engine with the stopped
// previous Server's image and returns the archive it created.
func (s *Supervisor) createRecoveryPoint(ctx context.Context, report *jobs.Reporter, generation state.Generation, project *types.Project, installationID string) (*RecoveryPoint, error) {
	command, _ := deployment.BackupCreate(deployment.ArchivePreUpdate)
	event, err := s.runServerCommand(ctx, generation.Desired, project, command, func(phase string, percent int) {
		report.Resource(state.Resource{ID: "recovery-point", Text: phase, State: "Working", Percent: percent})
	})
	if err != nil {
		var coded *jobs.CodedError
		if errors.As(err, &coded) && coded.Code == "insufficient_space" {
			return nil, &jobs.CodedError{Code: "insufficient_storage", Message: "There is not enough space for the recovery point. Nothing was changed", Err: err}
		}
		return nil, &jobs.CodedError{Code: "backup_failed", Message: "The recovery point could not be created. Nothing was changed", Err: err}
	}
	report.Resource(state.Resource{ID: "recovery-point", Text: "complete", State: "Done", Percent: 100})
	archive := event.Archive
	if archive == nil || !deployment.ValidArchiveName(archive.FileName) || len(archive.ArchiveSHA256) != 64 {
		return nil, &jobs.CodedError{Code: "backup_failed", Message: "The backup command did not describe its archive"}
	}
	if archive.InstallationID != installationID {
		return nil, &jobs.CodedError{Code: "identity_mismatch", Message: "The recovery point belongs to a different installation"}
	}
	created, _ := time.Parse(time.RFC3339, archive.CreatedAt)
	return &RecoveryPoint{
		Archive: archive.FileName, SHA256: archive.ArchiveSHA256, SizeBytes: archive.SizeBytes,
		SchemaVersion: archive.SchemaVersion, InstallationID: archive.InstallationID,
		ServerVersion: archive.TilecastVersion, CreatedAt: created,
	}, nil
}

// verifyRecoveryPoint checks every checksum of the archive again with the
// previous Server and compares the archive digest.
func (s *Supervisor) verifyRecoveryPoint(ctx context.Context, generation state.Generation, project *types.Project, point *RecoveryPoint) error {
	command, err := deployment.BackupVerify(point.Archive)
	if err != nil {
		return err
	}
	event, err := s.runServerCommand(ctx, generation.Desired, project, command, nil)
	if err != nil {
		return &jobs.CodedError{Code: "recovery_point_unverified", Message: "The recovery point did not pass verification. Nothing was changed", Err: err}
	}
	return checkRecoveryPoint(event.Archive, point)
}

// checkRecoveryPoint compares a verified archive with the recovery point.
func checkRecoveryPoint(archive *archiveSummary, point *RecoveryPoint) error {
	if archive == nil || archive.ArchiveSHA256 != point.SHA256 || archive.InstallationID != point.InstallationID {
		return &jobs.CodedError{Code: "recovery_point_unverified", Message: "The verified archive is not the recovery point that was created"}
	}
	point.VerifiedAt = time.Now().UTC()
	return nil
}

func (s *Supervisor) recoveryDir(id string) string {
	return filepath.Join(s.paths.StateDir, "recovery", id)
}

// protectRecoveryPoint copies the archive into a root-only directory of
// the Supervisor, outside the Server volume, so neither retention in the
// Server nor a compromised Server can remove it.
func (s *Supervisor) protectRecoveryPoint(ctx context.Context, id, projectName string, point *RecoveryPoint) error {
	dir := s.recoveryDir(id)
	if err := os.MkdirAll(filepath.Dir(dir), 0o700); err != nil {
		return &jobs.CodedError{Code: "recovery_point_unprotected", Message: "The protected recovery directory could not be created", Err: err}
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return &jobs.CodedError{Code: "recovery_point_unprotected", Message: "The protected recovery directory could not be created", Err: err}
	}
	source, size, err := s.maint.CopyArchiveFrom(ctx, projectName, point.Archive)
	if err != nil {
		return &jobs.CodedError{Code: "recovery_point_unprotected", Message: "The recovery point could not be copied", Err: err}
	}
	defer source.Close()
	if size != point.SizeBytes {
		return &jobs.CodedError{Code: "recovery_point_unprotected", Message: "The recovery point changed size before it was copied"}
	}
	target := filepath.Join(dir, point.Archive)
	partial := target + ".partial"
	file, err := os.OpenFile(partial, os.O_CREATE|os.O_WRONLY|os.O_TRUNC|os.O_EXCL, 0o600)
	if err != nil {
		return &jobs.CodedError{Code: "recovery_point_unprotected", Message: "The protected copy could not be created", Err: err}
	}
	hash := sha256.New()
	copied, err := io.Copy(io.MultiWriter(file, hash), io.LimitReader(source, size))
	if err == nil && copied != size {
		err = io.ErrUnexpectedEOF
	}
	if err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		os.Remove(partial)
		return &jobs.CodedError{Code: "recovery_point_unprotected", Message: "The protected copy could not be written. Check free space", Err: err}
	}
	if hex.EncodeToString(hash.Sum(nil)) != point.SHA256 {
		os.Remove(partial)
		return &jobs.CodedError{Code: "recovery_point_unprotected", Message: "The protected copy does not match the verified recovery point"}
	}
	if err := os.Rename(partial, target); err != nil {
		return &jobs.CodedError{Code: "recovery_point_unprotected", Message: "The protected copy could not be finished", Err: err}
	}
	if dirFile, err := os.Open(dir); err == nil {
		_ = dirFile.Sync()
		dirFile.Close()
	}
	point.Protected = true
	return nil
}

// ensureRecoveryPoint confirms that the archive in the Server volume is
// the verified recovery point, and copies the protected copy back when it
// is missing or changed.
func (s *Supervisor) ensureRecoveryPoint(ctx context.Context, id string, previous state.Generation, project *types.Project, point *RecoveryPoint) error {
	if err := s.verifyRecoveryPoint(ctx, previous, project, point); err == nil {
		return nil
	}
	if !point.Protected {
		return errors.New("the archive in the Server volume does not verify and no protected copy exists")
	}
	path := filepath.Join(s.recoveryDir(id), point.Archive)
	file, err := os.Open(path)
	if err != nil {
		return fmt.Errorf("open the protected copy: %w", err)
	}
	defer file.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, file); err != nil {
		return err
	}
	if hex.EncodeToString(hash.Sum(nil)) != point.SHA256 {
		return errors.New("the protected copy does not match the recovery point")
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return err
	}
	verified, err := s.placeArchive(ctx, previous.Desired, project, point.Archive, point.SizeBytes, file, false)
	if err != nil {
		return err
	}
	if verified == nil {
		return s.verifyRecoveryPoint(ctx, previous, project, point)
	}
	return checkRecoveryPoint(verified, point)
}

// restoreRecoveryPoint restores the archive with the previous Server's own
// restore command. The command takes the database advisory lock, so it
// refuses while any Server runs; the Supervisor never forces it and never
// confirms a different installation identity.
func (s *Supervisor) restoreRecoveryPoint(ctx context.Context, report *jobs.Reporter, previous state.Generation, project *types.Project, point *RecoveryPoint) error {
	command, err := deployment.RestoreApply(point.Archive, false)
	if err != nil {
		return err
	}
	_, err = s.runServerCommand(ctx, previous.Desired, project, command, func(phase string, percent int) {
		if report != nil {
			report.Resource(state.Resource{ID: "restore", Text: phase, State: "Working", Percent: percent})
		}
	})
	return err
}

// pruneRecoveryPoints keeps the protected copy of the newest committed
// update and every copy that a transaction still names.
func (s *Supervisor) pruneRecoveryPoints(keep string) {
	root := filepath.Join(s.paths.StateDir, "recovery")
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	record, _ := s.readUpdate()
	for _, entry := range entries {
		name := entry.Name()
		if name == keep || (record != nil && record.View.ID == name) {
			continue
		}
		if _, err := uuid.Parse(name); err != nil || !entry.IsDir() {
			continue
		}
		if err := os.RemoveAll(filepath.Join(root, name)); err != nil {
			s.logger.Warn("remove an old protected recovery point", "id", name, "error", err)
		}
	}
}

// RecoverUpdate resolves an interrupted update before the Supervisor
// accepts requests. A transaction that never let the candidate touch the
// database ends at once, and startup reconcile restarts the previous
// Server. A transaction that may have migrated the database is queued for
// a restore-based rollback, or for its commit when the candidate already
// passed every check. A failed rollback stays for an administrator.
func (s *Supervisor) RecoverUpdate() error {
	record, err := s.readUpdate()
	if err != nil || record == nil {
		return err
	}
	switch record.View.Phase {
	case UpdatePrepared, UpdateStoppingServer, UpdateBackupRunning, UpdateBackupCreated, UpdateBackupProtected:
		s.logger.Warn("an update was interrupted before the new version started", "transaction", record.View.ID, "phase", record.View.Phase)
		return s.finishUpdate(UpdateResult{
			ID: record.View.ID, JobID: record.View.JobID, From: record.View.From, To: record.View.To,
			Result: ResultInterrupted, Code: "interrupted", Message: "The Supervisor stopped before the new version started. The previous version starts again.",
			RecoveryPoint: record.View.RecoveryPoint, Actor: record.View.Actor, StartedAt: record.View.CreatedAt, FinishedAt: time.Now().UTC(),
		})
	case UpdateRollbackFailed:
		s.logger.Error("an update rollback failed earlier and waits for tilecast-admin update recover", "transaction", record.View.ID)
		return nil
	default:
		s.updateMu.Lock()
		s.updateResume = record
		s.updateMu.Unlock()
		s.logger.Warn("an interrupted update resumes after startup", "transaction", record.View.ID, "phase", record.View.Phase)
		return nil
	}
}

// resumeUpdate starts the job that continues a transaction found at
// startup. It reports whether a transaction exists, so startup reconcile
// never runs underneath it.
func (s *Supervisor) resumeUpdate() (bool, error) {
	s.updateMu.Lock()
	record := s.updateResume
	s.updateResume = nil
	s.updateMu.Unlock()
	if record == nil {
		pending, err := s.readUpdate()
		return pending != nil, err
	}
	_, err := s.startRecovery(Local(RequesterSupervisor), record)
	if err != nil {
		s.updateMu.Lock()
		s.updateResume = record
		s.updateMu.Unlock()
	}
	return true, err
}

// RecoverUpdateNow is the local and Studio repair of an interrupted or
// failed rollback. It accepts no target: it resumes the recorded
// transaction from the phase it reached.
func (s *Supervisor) RecoverUpdateNow(origin Origin) (state.Job, error) {
	record, err := s.readUpdate()
	if err != nil {
		return state.Job{}, err
	}
	if record == nil {
		return state.Job{}, ErrNoUpdateRecord
	}
	if record.View.Phase == UpdateRollbackFailed {
		record.View.Phase = UpdateRollingBack
	}
	return s.startRecovery(origin, record)
}

func (s *Supervisor) startRecovery(origin Origin, record *updateRecord) (state.Job, error) {
	return s.jobs.Start(jobs.Request{Kind: JobUpdateRecover, Requester: origin.Requester, Actor: origin.Actor, Generation: record.View.CandidateGeneration}, func(ctx context.Context, report *jobs.Reporter) error {
		record.View.JobID = report.JobID()
		if record.View.Decision == txn.Commit || record.View.Phase == UpdateCommitting && record.View.FinalGeneration != 0 {
			candidate, err := s.store.Generation(record.View.CandidateGeneration)
			if err != nil {
				return commitIncomplete("The committed deployment is not readable", err)
			}
			return s.commitUpdate(ctx, report, record, candidate)
		}
		cause := &jobs.CodedError{Code: "interrupted", Message: "The Supervisor stopped while the new version was being installed or checked."}
		return s.rollbackUpdate(ctx, report, record, cause)
	})
}

// sameFilesystem reports whether two paths are on one file system.
func sameFilesystem(a, b string) bool {
	return deviceOf(a) != 0 && deviceOf(a) == deviceOf(b)
}

// UpdatesView is the update overview of Studio and tilecast-admin.
type UpdatesView struct {
	Installed  *InstalledRelease    `json:"installed,omitempty"`
	Policy     UpdatePolicy         `json:"policy"`
	Check      *UpdateCheck         `json:"check,omitempty"`
	Pending    *UpdateTransaction   `json:"pending,omitempty"`
	History    []UpdateResult       `json:"history"`
	Supervisor SupervisorUpdateView `json:"supervisor"`
	// Configured is false for a build without a release trust anchor.
	Configured bool `json:"configured"`
}

// Updates returns the update overview.
func (s *Supervisor) Updates() (UpdatesView, error) {
	view := UpdatesView{History: []UpdateResult{}, Supervisor: s.SupervisorUpdate()}
	_, unconfigured := s.releases.(unconfiguredSource)
	view.Configured = !unconfigured
	if generation, err := s.store.Desired(); err == nil {
		installed := installedRelease(generation)
		view.Installed = &installed
	} else if !errors.Is(err, state.ErrNotFound) {
		return view, err
	}
	policy, err := s.UpdatePolicy()
	if err != nil {
		return view, err
	}
	view.Policy = policy
	if view.Check, err = s.LastUpdateCheck(); err != nil {
		return view, err
	}
	if view.Pending, err = s.PendingUpdate(); err != nil {
		return view, err
	}
	if view.History, err = s.UpdateHistory(); err != nil {
		return view, err
	}
	return view, nil
}
