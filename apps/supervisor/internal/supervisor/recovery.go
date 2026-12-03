package supervisor

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/restic"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
	"github.com/tilecast/tilecast/apps/supervisor/internal/txn"
)

// Restoring an installation onto this host. It is the first-run choice of
// a fresh Managed installation and the disaster recovery of a replacement
// host. The restored archive replaces the fresh installation's identity,
// which is the one restore that may: the Server refuses it unless the
// archive is of the expected installation and the current one has no
// accounts.
const (
	JobInstallationRestore = "installation-restore"

	RecoveryPrepared  = "prepared"
	RecoveryStaging   = "staging"
	RecoveryRestoring = "restoring"
	RecoveryRestored  = "restored"

	// RecoverySessionTTL is how long a first-run recovery session lasts.
	RecoverySessionTTL = 2 * time.Hour

	// RecoveryMaterialFormat is the format of the recovery document.
	RecoveryMaterialFormat = "tilecast-managed-recovery/1"

	// maxRecoveryMaterial bounds the recovery document read from a
	// repository.
	maxRecoveryMaterial = 1 << 20

	recoveryTokenPrefix = "tc_recovery_"
)

// Restore sources.
const (
	RestoreFromLocal   = "local"
	RestoreFromOffsite = "offsite"
)

// Errors of a first-run recovery.
var (
	// ErrRecoveryUnavailable answers a recovery on an installation that is
	// set up, changing, or not a fresh Managed installation.
	ErrRecoveryUnavailable = errors.New("restoring an installation is available only before first-run setup")
	// ErrRecoveryUnauthorized answers a missing, wrong, or expired
	// recovery session.
	ErrRecoveryUnauthorized = errors.New("the recovery session is not valid")
	// ErrNoRecovery answers a recovery when no restore is recorded.
	ErrNoRecovery = errors.New("no installation restore is recorded")
)

// RecoverySession authorizes a first-run restore from Studio. The token
// is returned once; the Supervisor keeps only its SHA-256 hash.
type RecoverySession struct {
	Token     string    `json:"token"`
	ExpiresAt time.Time `json:"expiresAt"`
}

type bootstrapRecovery struct {
	SHA256         string    `json:"sha256"`
	InstallationID string    `json:"installationId"`
	CreatedAt      time.Time `json:"createdAt"`
	ExpiresAt      time.Time `json:"expiresAt"`
}

// recoveryAvailable says whether this installation may be replaced by a
// restore: a fresh Managed installation, nothing unresolved, and the
// Server still waiting for first-run setup.
func (s *Supervisor) recoveryAvailable(ctx context.Context, except ...string) (state.Installation, state.Generation, error) {
	installation, err := s.store.Installation()
	if err != nil {
		return state.Installation{}, state.Generation{}, ErrRecoveryUnavailable
	}
	if installation.Method != state.MethodManaged {
		return state.Installation{}, state.Generation{}, ErrRecoveryUnavailable
	}
	if err := s.pendingTransaction(except...); err != nil {
		return state.Installation{}, state.Generation{}, err
	}
	generation, err := s.store.Desired()
	if err != nil {
		return state.Installation{}, state.Generation{}, ErrRecoveryUnavailable
	}
	required, err := s.setup(ctx, serverURL(generation.Desired))
	if err != nil || !required {
		return state.Installation{}, state.Generation{}, ErrRecoveryUnavailable
	}
	return installation, generation, nil
}

// IssueRecoverySession starts a first-run recovery session. The Server
// asks for it only after it verified the setup code, so the session is as
// strong as the code that a local administrator read from the host. A new
// session replaces the previous one.
func (s *Supervisor) IssueRecoverySession(ctx context.Context) (RecoverySession, error) {
	installation, _, err := s.recoveryAvailable(ctx)
	if err != nil {
		return RecoverySession{}, err
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return RecoverySession{}, err
	}
	token := recoveryTokenPrefix + hex.EncodeToString(raw)
	sum := sha256.Sum256([]byte(token))
	now := time.Now().UTC()
	record := bootstrapRecovery{SHA256: hex.EncodeToString(sum[:]), InstallationID: installation.ID, CreatedAt: now, ExpiresAt: now.Add(RecoverySessionTTL)}
	if err := s.store.PutRecord(state.RecordBootstrapRecovery, record); err != nil {
		return RecoverySession{}, err
	}
	return RecoverySession{Token: token, ExpiresAt: record.ExpiresAt}, nil
}

// AuthorizeRecovery checks a recovery session token.
func (s *Supervisor) AuthorizeRecovery(token string) error {
	return s.AuthorizeRecoveryRequest(context.Background(), token)
}

// AuthorizeRecoveryRequest gates configuration and restore operations on
// first-run setup still being required. Job polling only uses the token
// check because the Server can be stopped during a restore.
func (s *Supervisor) AuthorizeRecoveryRequest(ctx context.Context, token string) error {
	return s.authorizeRecoveryRequest(ctx, token)
}

// authorizeRecoveryRequest ignores the transaction kinds in except, so an
// operation can recheck the session while its own transaction is open.
func (s *Supervisor) authorizeRecoveryRequest(ctx context.Context, token string, except ...string) error {
	if err := s.AuthorizeRecoveryJob(token); err != nil {
		return err
	}
	if _, _, err := s.recoveryAvailable(ctx, except...); err != nil {
		return ErrRecoveryUnauthorized
	}
	return nil
}

func (s *Supervisor) AuthorizeRecoveryJob(token string) error {
	if !strings.HasPrefix(token, recoveryTokenPrefix) || len(token) != len(recoveryTokenPrefix)+64 {
		return ErrRecoveryUnauthorized
	}
	var record bootstrapRecovery
	if err := s.store.Record(state.RecordBootstrapRecovery, &record); err != nil {
		return ErrRecoveryUnauthorized
	}
	sum := sha256.Sum256([]byte(token))
	presented := hex.EncodeToString(sum[:])
	if subtle.ConstantTimeCompare([]byte(presented), []byte(record.SHA256)) != 1 {
		return ErrRecoveryUnauthorized
	}
	installation, err := s.store.Installation()
	if err != nil || installation.ID != record.InstallationID || !time.Now().Before(record.ExpiresAt) {
		return ErrRecoveryUnauthorized
	}
	return nil
}

// EndRecoverySession revokes the first-run recovery session.
func (s *Supervisor) EndRecoverySession() error {
	err := s.store.DeleteRecord(state.RecordBootstrapRecovery)
	if errors.Is(err, state.ErrNotFound) {
		return nil
	}
	return err
}

var hexKeyPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

// ReenterPluginSecrets names, in a finished recovery, the plugin secrets
// whose keys stayed on the old host.
const ReenterPluginSecrets = "plugin-secrets"

// ParseRecoveryMaterial reads a recovery document from a repository. The
// document is untrusted until it parses completely: its identities are
// UUIDs, its key is 32 bytes of hex, its archive name is valid, and its
// deployment passes validation.
func ParseRecoveryMaterial(raw []byte) (RecoveryMaterial, error) {
	if len(raw) > maxRecoveryMaterial {
		return RecoveryMaterial{}, errors.New("the recovery document is too large")
	}
	var material RecoveryMaterial
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&material); err != nil {
		return RecoveryMaterial{}, fmt.Errorf("the recovery document is not readable: %w", err)
	}
	if decoder.More() {
		return RecoveryMaterial{}, errors.New("the recovery document has trailing data")
	}
	var problems []string
	if material.Format != RecoveryMaterialFormat {
		problems = append(problems, "format")
	}
	if _, err := uuid.Parse(material.Installation.ID); err != nil || len(material.Installation.ID) != 36 {
		problems = append(problems, "installation")
	}
	if _, err := uuid.Parse(material.ServerInstallation); err != nil || len(material.ServerInstallation) != 36 {
		problems = append(problems, "server installation")
	}
	if !hexKeyPattern.MatchString(material.PresentationNetwork) {
		problems = append(problems, "key")
	}
	if !deployment.ValidArchiveName(material.Archive) {
		problems = append(problems, "archive")
	}
	if err := material.Deployment.Validate(); err != nil {
		problems = append(problems, "deployment")
	}
	for _, credential := range material.ReenterCredentials {
		if credential != "smtp-password" && credential != "cloudflare-tunnel-token" {
			problems = append(problems, "credential")
		}
	}
	if len(problems) > 0 {
		return RecoveryMaterial{}, fmt.Errorf("the recovery document is not valid: %s", strings.Join(problems, ", "))
	}
	return material, nil
}

// RecoverableInstallation is one installation an off-site repository can
// restore. It never carries the recovery document's key.
type RecoverableInstallation struct {
	InstallationID       string    `json:"installationId"`
	ServerInstallationID string    `json:"serverInstallationId"`
	Host                 string    `json:"host"`
	RecordedAt           time.Time `json:"recordedAt"`
	ServerVersion        string    `json:"serverVersion"`
	PublicURL            string    `json:"publicUrl"`
	Archive              string    `json:"archive"`
	ArchiveSnapshot      string    `json:"archiveSnapshot"`
	ArchiveTime          time.Time `json:"archiveTime"`
	SizeBytes            int64     `json:"sizeBytes,omitempty"`
	ReenterCredentials   []string  `json:"reenterCredentials"`
}

type recoverable struct {
	view     RecoverableInstallation
	material RecoveryMaterial
}

// RecoverableInstallations lists the installations whose recovery
// documents the configured repository holds, newest document first.
func (s *Supervisor) RecoverableInstallations(ctx context.Context) ([]RecoverableInstallation, error) {
	found, err := s.recoverables(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]RecoverableInstallation, 0, len(found))
	for _, entry := range found {
		out = append(out, entry.view)
	}
	return out, nil
}

func (s *Supervisor) recoverables(ctx context.Context) ([]recoverable, error) {
	config, err := s.offsiteConfig()
	if err != nil {
		return nil, err
	}
	if config == nil {
		return nil, ErrNoDestination
	}
	repo, err := s.repository(*config)
	if err != nil {
		return nil, err
	}
	documents, err := s.restic.Snapshots(ctx, repo, "", []string{tagProduct, tagRecovery})
	if err != nil {
		return nil, resticError("repository_unavailable", "The repository could not be listed", err)
	}
	// The newest document of each installation.
	latest := map[string]restic.Snapshot{}
	for _, snapshot := range documents {
		tag := installationTagOf(snapshot.Tags)
		if tag == "" || len(snapshot.Paths) != 1 || strings.TrimPrefix(snapshot.Paths[0], "/") != "tilecast-recovery.json" {
			continue
		}
		if current, ok := latest[tag]; !ok || snapshot.Time.After(current.Time) {
			latest[tag] = snapshot
		}
	}
	var out []recoverable
	for _, tag := range slices.Sorted(maps.Keys(latest)) {
		snapshot := latest[tag]
		var buffer limitedWriter
		buffer.limit = maxRecoveryMaterial
		if err := s.restic.Dump(ctx, repo, snapshot.ID, "tilecast-recovery.json", &buffer); err != nil {
			s.logger.Warn("read a recovery document", "snapshot", snapshot.ShortID, "error", err)
			continue
		}
		material, err := ParseRecoveryMaterial(buffer.Bytes())
		if err != nil || "tilecast-installation:"+shortID(material.Installation.ID) != tag {
			s.logger.Warn("skip a recovery document that is not valid", "snapshot", snapshot.ShortID)
			continue
		}
		archives, err := s.restic.Snapshots(ctx, repo, snapshot.Hostname, []string{tagArchive, tag})
		if err != nil {
			return nil, resticError("repository_unavailable", "The repository could not be listed", err)
		}
		index := slices.IndexFunc(archives, func(candidate restic.Snapshot) bool { return archiveOf(candidate) == material.Archive })
		if index < 0 {
			continue
		}
		view := RecoverableInstallation{
			InstallationID: material.Installation.ID, ServerInstallationID: material.ServerInstallation, Host: snapshot.Hostname,
			RecordedAt: snapshot.Time, ServerVersion: material.Deployment.ServerVersion, PublicURL: material.Deployment.PublicURL,
			Archive: material.Archive, ArchiveSnapshot: archives[index].ID, ArchiveTime: archives[index].Time,
			ReenterCredentials: slices.Clone(material.ReenterCredentials),
		}
		if archives[index].Summary != nil {
			view.SizeBytes = archives[index].Summary.TotalBytesProcessed
		}
		if view.ReenterCredentials == nil {
			view.ReenterCredentials = []string{}
		}
		out = append(out, recoverable{view: view, material: material})
	}
	slices.SortFunc(out, func(a, b recoverable) int { return b.view.RecordedAt.Compare(a.view.RecordedAt) })
	return out, nil
}

func installationTagOf(tags []string) string {
	for _, tag := range tags {
		if strings.HasPrefix(tag, "tilecast-installation:") {
			return tag
		}
	}
	return ""
}

type limitedWriter struct {
	bytes.Buffer
	limit int
}

func (w *limitedWriter) Write(p []byte) (int, error) {
	if w.Len()+len(p) > w.limit {
		return 0, errors.New("the recovery document is too large")
	}
	return w.Buffer.Write(p)
}

// InstallationRestoreRequest restores an installation onto this fresh
// installation: an archive already in the Server backup root, or the
// newest archive of an installation in the off-site repository.
type InstallationRestoreRequest struct {
	Source string `json:"source"`
	// Archive names a local archive.
	Archive string `json:"archive,omitempty"`
	// InstallationID names an installation the repository holds.
	InstallationID string `json:"installationId,omitempty"`
	// PresentationNetworkKey is the key of a local archive's installation,
	// from its Container .env file. Without it, stored Wi-Fi credentials
	// must be entered again. An off-site restore takes the key from the
	// recovery document.
	PresentationNetworkKey string `json:"presentationNetworkKey,omitempty"`
}

func (r InstallationRestoreRequest) validate() error {
	switch r.Source {
	case RestoreFromLocal:
		if !deployment.ValidArchiveName(r.Archive) || r.InstallationID != "" {
			return fmt.Errorf("%w: a local restore names one archive", deployment.ErrInvalid)
		}
		if r.PresentationNetworkKey != "" && !hexKeyPattern.MatchString(r.PresentationNetworkKey) {
			return fmt.Errorf("%w: the Presentation Network key is 64 lowercase hexadecimal characters", deployment.ErrInvalid)
		}
	case RestoreFromOffsite:
		if _, err := uuid.Parse(r.InstallationID); err != nil || r.Archive != "" || r.PresentationNetworkKey != "" {
			return fmt.Errorf("%w: an off-site restore names one installation", deployment.ErrInvalid)
		}
	default:
		return fmt.Errorf("%w: source", deployment.ErrInvalid)
	}
	return nil
}

// RecoveryTransaction is the durable record of an installation restore.
// It contains no secret; the previous key is in the protected vault.
type RecoveryTransaction struct {
	txn.Header
	Source string `json:"source"`
	// Archive is the archive in the Server backup root.
	Archive string `json:"archive"`
	// ArchiveInstallationID is the Server identity the archive restores.
	ArchiveInstallationID string `json:"archiveInstallationId"`
	// SupervisorInstallationID is the Supervisor identity of the restored
	// installation, so off-site copies continue its snapshots.
	SupervisorInstallationID  string       `json:"supervisorInstallationId,omitempty"`
	FreshInstallationID       string       `json:"freshInstallationId"`
	FreshServerInstallationID string       `json:"freshServerInstallationId,omitempty"`
	Generation                uint64       `json:"generation"`
	ReplaceKey                bool         `json:"replaceKey"`
	ReenterCredentials        []string     `json:"reenterCredentials,omitempty"`
	Actor                     *state.Actor `json:"actor,omitempty"`
}

type recoveryRecord struct{ RecoveryTransaction }

func (r *recoveryRecord) Head() *txn.Header { return &r.Header }

// recoveryVault holds the key the restore replaces and the key it
// installs, so a crash between the two can finish either way.
type recoveryVault struct {
	PreviousKey string `json:"previousKey"`
	Key         string `json:"key,omitempty"`
}

func (s *Supervisor) recoveryJournal() *txn.Journal[*recoveryRecord] {
	return txn.NewJournal(txn.StateRecord(s.store, state.RecordRecoveryTransaction), func() *recoveryRecord { return &recoveryRecord{} })
}

func (s *Supervisor) recoveryVault() *txn.Vault[recoveryVault] {
	return txn.NewVault[recoveryVault](s.secrets, secrets.RecoveryVault)
}

// PendingRecovery returns the unresolved installation restore, or nil.
func (s *Supervisor) PendingRecovery() (*RecoveryTransaction, error) {
	record, err := s.recoveryJournal().Load()
	if errors.Is(err, txn.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &record.RecoveryTransaction, nil
}

// StartInstallationRestore restores an installation onto this fresh
// installation. A local administrator may start it at any time before
// setup; Studio needs a recovery session, which the caller checks.
func (s *Supervisor) StartInstallationRestore(origin Origin, request InstallationRestoreRequest) (state.Job, error) {
	if err := request.validate(); err != nil {
		return state.Job{}, err
	}
	return s.jobs.Start(jobs.Request{Kind: JobInstallationRestore, Requester: origin.Requester, Actor: origin.Actor}, func(ctx context.Context, report *jobs.Reporter) error {
		return s.runInstallationRestore(ctx, report, origin, request)
	})
}

func (s *Supervisor) runInstallationRestore(ctx context.Context, report *jobs.Reporter, origin Origin, request InstallationRestoreRequest) error {
	report.Phase("checking", 2)
	installation, generation, err := s.recoveryAvailable(ctx)
	if err != nil {
		return &jobs.CodedError{Code: "recovery_unavailable", Message: "This installation is set up or changing; only a fresh installation can take a restored one", Err: err}
	}
	project, err := s.project(ctx, generation)
	if err != nil {
		return err
	}
	build, err := s.serverBuild(ctx, generation.Desired, project)
	if err != nil {
		return &jobs.CodedError{Code: "maintenance_unsupported", Message: "The Server image does not answer the maintenance interface", Err: err}
	}
	if !slices.Contains(build.Features, deployment.FeatureExpectedIdentity) || !slices.Contains(build.Features, deployment.FeatureRestoreOutcome) {
		return &jobs.CodedError{Code: "server_update_required", Message: "This Server release cannot restore another installation's identity. Install the current release first"}
	}
	record := &recoveryRecord{RecoveryTransaction{
		Header: txn.Header{ID: report.JobID(), Kind: txnRecovery, JobID: report.JobID()},
		Source: request.Source, Archive: request.Archive, FreshInstallationID: installation.ID,
		Generation: generation.Number, Actor: origin.Actor,
	}}
	key := request.PresentationNetworkKey
	expectedServer := ""
	if request.Source == RestoreFromOffsite {
		report.Phase(RecoveryStaging, 5)
		found, err := s.recoverables(ctx)
		if err != nil {
			return err
		}
		index := slices.IndexFunc(found, func(entry recoverable) bool { return entry.view.InstallationID == request.InstallationID })
		if index < 0 {
			return &jobs.CodedError{Code: "installation_not_found", Message: "The repository holds no recovery document of that installation"}
		}
		entry := found[index]
		config, _ := s.offsiteConfig()
		repo, err := s.repository(*config)
		if err != nil {
			return err
		}
		if _, err := s.stageArchive(ctx, report, repo, entry.view.ArchiveSnapshot, entry.view.Archive, entry.view.SizeBytes, generation.Desired, project, false); err != nil {
			return err
		}
		record.Archive = entry.view.Archive
		record.SupervisorInstallationID = entry.material.Installation.ID
		record.ReenterCredentials = entry.view.ReenterCredentials
		key = entry.material.PresentationNetwork
		expectedServer = entry.view.ServerInstallationID
	}

	report.Phase("verifying", 30)
	plan, err := s.restorePlan(ctx, generation, project, record.Archive)
	if err != nil {
		return err
	}
	record.ArchiveInstallationID = plan.InstallationID
	// Distinct identities let us distinguish a completed restore from a
	// rollback using the Server's durable database state after a crash.
	if _, err := uuid.Parse(plan.CurrentInstallationID); (plan.CurrentInstallationID != "" && err != nil) || plan.CurrentInstallationID == plan.InstallationID {
		return &jobs.CodedError{Code: "recovery_unavailable", Message: "A first-run restore requires a distinct fresh installation identity"}
	}
	record.FreshServerInstallationID = plan.CurrentInstallationID
	if plan.SchemaVersion > plan.BinarySchemaVersion && plan.BinarySchemaVersion > 0 {
		return &jobs.CodedError{Code: "server_update_required", Message: "The archive is from a newer Tilecast release. Install that release first"}
	}
	if expectedServer != "" && plan.InstallationID != expectedServer {
		return &jobs.CodedError{Code: "archive_identity_mismatch", Message: "The archive is not of the installation its recovery document names"}
	}
	// Plugin secret keys never leave the old host, like the database
	// password. A replacement host restores the secrets as values to enter
	// again, the way the SMTP password is.
	acceptUnreadableSecrets := len(plan.MissingSecretKeys) > 0
	if acceptUnreadableSecrets {
		if !slices.Contains(build.Features, deployment.FeatureUnreadableSecrets) {
			return &jobs.CodedError{Code: "server_update_required", Message: "This Server release cannot restore plugin secrets onto another host. Install the current release first"}
		}
		record.ReenterCredentials = append(record.ReenterCredentials, ReenterPluginSecrets)
	}

	previous, err := s.secrets.Read(secrets.PresentationNetworkKey)
	if err != nil {
		return err
	}
	vault := recoveryVault{PreviousKey: strings.TrimSpace(string(previous)), Key: key}
	record.ReplaceKey = key != "" && key != vault.PreviousKey
	if err := s.recoveryVault().Discard(); err != nil && !s.secrets.IsNotFound(err) {
		return err
	}
	if err := s.recoveryVault().Seal(vault); err != nil {
		return err
	}
	journal := s.recoveryJournal()
	if err := journal.Begin(record, RecoveryPrepared); err != nil {
		_ = s.recoveryVault().Discard()
		return err
	}
	report.Phase("stopping-server", 40)
	_, err = s.stopServerFor(ctx, report, generation)
	if err != nil {
		return s.rollbackRecovery(ctx, report, record, err)
	}
	report.Phase(RecoveryRestoring, 50)
	command, err := deployment.RestoreOntoFresh(record.Archive, record.ArchiveInstallationID, acceptUnreadableSecrets)
	if err != nil {
		return s.rollbackRecovery(ctx, report, record, err)
	}
	if err := journal.Advance(record, RecoveryRestoring); err != nil {
		return s.rollbackRecovery(ctx, report, record, err)
	}
	if _, err := s.runServerCommand(ctx, generation.Desired, project, command, func(phase string, percent int) {
		report.Resource(state.Resource{ID: "restore", Text: phase, State: "Working", Percent: percent})
	}); err != nil {
		// An exit error or lost response does not establish whether the
		// Server committed the restore. Inspect its durable outcome.
		return s.settleRecovery(ctx, report, record, err)
	}
	// The fresh database is gone: the restore only goes forward now.
	if err := journal.Decide(record, txn.Commit, RecoveryRestored); err != nil {
		return recoveryIncomplete("The restore could not be recorded", err)
	}
	return s.finishRecovery(ctx, report, record)
}

func (s *Supervisor) restorePlan(ctx context.Context, generation state.Generation, project *typesProject, archive string) (RestorePlanView, error) {
	command, err := deployment.RestorePlan(archive)
	if err != nil {
		return RestorePlanView{}, err
	}
	var event struct {
		Archive               archiveSummary `json:"archive"`
		CurrentInstallationID string         `json:"currentInstallationId"`
		CurrentSchemaVersion  int64          `json:"currentSchemaVersion"`
		BinarySchemaVersion   int64          `json:"binarySchemaVersion"`
		PluginSecrets         struct {
			MissingKEKIDs []string `json:"missingKekIds"`
		} `json:"pluginSecrets"`
	}
	if err := s.runServerCommandInto(ctx, generation.Desired, project, command, &event); err != nil {
		return RestorePlanView{}, &jobs.CodedError{Code: "archive_corrupt", Message: "The archive did not pass verification", Err: err}
	}
	if _, err := uuid.Parse(event.Archive.InstallationID); err != nil {
		return RestorePlanView{}, &jobs.CodedError{Code: "archive_corrupt", Message: "The archive does not name its installation"}
	}
	return RestorePlanView{
		Archive: archive, SizeBytes: event.Archive.SizeBytes, TilecastVersion: event.Archive.TilecastVersion,
		SchemaVersion: event.Archive.SchemaVersion, InstallationID: event.Archive.InstallationID,
		CurrentSchemaVersion: event.CurrentSchemaVersion, BinarySchemaVersion: event.BinarySchemaVersion, CreatedAt: event.Archive.CreatedAt,
		CurrentInstallationID: event.CurrentInstallationID,
		MissingSecretKeys:     event.PluginSecrets.MissingKEKIDs,
	}, nil
}

// finishRecovery installs the restored installation's key and identity,
// ends the recovery session, and starts the Server. It runs after the
// commit decision and is safe to repeat.
func (s *Supervisor) finishRecovery(ctx context.Context, report *jobs.Reporter, record *recoveryRecord) error {
	ctx = context.WithoutCancel(ctx)
	vault, err := s.recoveryVault().Open()
	if err != nil {
		return recoveryIncomplete("The recovery record could not be read", err)
	}
	if record.ReplaceKey {
		current, err := s.secrets.Read(secrets.PresentationNetworkKey)
		if err != nil {
			return recoveryIncomplete("The Presentation Network key could not be read", err)
		}
		if strings.TrimSpace(string(current)) != vault.Key {
			if err := s.secrets.ReplaceExpected(secrets.PresentationNetworkKey, current, []byte(vault.Key)); err != nil {
				return recoveryIncomplete("The Presentation Network key could not be installed", err)
			}
		}
	}
	if record.SupervisorInstallationID != "" {
		if installation, err := s.store.Installation(); err == nil && installation.ID != record.SupervisorInstallationID {
			if _, err := s.store.SetInstallationID(record.SupervisorInstallationID); err != nil {
				return recoveryIncomplete("The installation identity could not be recorded", err)
			}
		}
	}
	// The session authorized a restore of a fresh installation; the
	// installation now has accounts.
	if err := s.EndRecoverySession(); err != nil {
		return recoveryIncomplete("The recovery session could not be ended", err)
	}
	generation, err := s.store.Generation(record.Generation)
	if err != nil {
		return recoveryIncomplete("The deployment could not be read", err)
	}
	report.Phase("starting-server", 80)
	if err := s.reconcileWith(ctx, report, generation, true); err != nil {
		return recoveryIncomplete("The Server did not start with the restored installation", err)
	}
	if got := s.loopbackIdentity(ctx, generation.Desired); got != "" && got != record.ArchiveInstallationID {
		return recoveryIncomplete("The Server reports an identity other than the archive's", fmt.Errorf("identity %q", got))
	}
	entry := RecoveryResult{
		ID: record.ID, JobID: record.JobID, Kind: JobInstallationRestore, Result: ResultCommitted,
		InstallationID: record.ArchiveInstallationID, Actor: record.Actor, StartedAt: record.CreatedAt, FinishedAt: time.Now().UTC(),
	}
	if len(record.ReenterCredentials) > 0 {
		entry.Message = "Enter again: " + strings.Join(record.ReenterCredentials, ", ")
	}
	if err := s.store.FinishRecord(state.RecordRecoveryTransaction, state.RecordRecoveryHistory, entry, 20); err != nil {
		return recoveryIncomplete("The restore could not be recorded as finished", err)
	}
	if err := s.recoveryVault().Discard(); err != nil && !s.secrets.IsNotFound(err) {
		s.logger.Warn("remove the recovery vault", "error", err)
	}
	return report.Checkpoint("installation-restored")
}

func recoveryIncomplete(message string, err error) error {
	return &jobs.CodedError{Code: "commit_incomplete", Message: message + ". The recovery record is kept; run tilecast-admin recovery recover to finish", Err: err}
}

// settleRecovery resolves the command's ambiguous outcome without starting
// a Server with the wrong key. Failed probes leave both journal and vault
// intact for another recovery attempt.
func (s *Supervisor) settleRecovery(ctx context.Context, report *jobs.Reporter, record *recoveryRecord, cause error) error {
	ctx = context.WithoutCancel(ctx)
	generation, err := s.store.Generation(record.Generation)
	if err != nil {
		return recoveryIncomplete("The deployment could not be read", err)
	}
	project, err := s.project(ctx, generation)
	if err != nil {
		return recoveryIncomplete("The deployment could not be rendered", err)
	}
	var status struct {
		InstallationID *string `json:"currentInstallationId"`
	}
	if err := s.runServerCommandInto(ctx, generation.Desired, project, deployment.RecoverRestore(), &status); err != nil {
		return recoveryIncomplete("The restore outcome could not be determined", err)
	}
	if status.InstallationID == nil {
		return recoveryIncomplete("The restore outcome could not be determined", cause)
	}
	switch *status.InstallationID {
	case record.ArchiveInstallationID:
		if err := s.recoveryJournal().Decide(record, txn.Commit, RecoveryRestored); err != nil {
			return recoveryIncomplete("The restore could not be recorded", err)
		}
		return s.finishRecovery(ctx, report, record)
	case record.FreshServerInstallationID:
		return s.rollbackRecovery(ctx, report, record, &jobs.CodedError{Code: "restore_failed", Message: "The restore failed and the fresh installation was kept", Err: cause})
	default:
		return recoveryIncomplete("The restore outcome could not be determined", cause)
	}
}

// rollbackRecovery ends a restore that did not replace the fresh
// database: the Server starts again with its own installation.
func (s *Supervisor) rollbackRecovery(ctx context.Context, report *jobs.Reporter, record *recoveryRecord, cause error) error {
	if !record.CanRollback() {
		return cause
	}
	ctx = context.WithoutCancel(ctx)
	if err := s.recoveryJournal().Decide(record, txn.Rollback, "rolling-back"); err != nil {
		return recoveryIncomplete("The rollback decision could not be recorded", err)
	}
	generation, err := s.store.Generation(record.Generation)
	if err == nil {
		err = s.reconcileWith(ctx, report, generation, true)
	}
	if err != nil {
		return &jobs.CodedError{Code: "rollback_failed", Message: "The fresh installation did not start again. Nothing was removed; run tilecast-admin recovery recover", Err: errors.Join(err, cause)}
	}
	code, message := updateFailure(cause)
	entry := RecoveryResult{
		ID: record.ID, JobID: record.JobID, Kind: JobInstallationRestore, Result: ResultRolledBack, InstallationID: record.ArchiveInstallationID,
		Code: code, Message: message, Actor: record.Actor, StartedAt: record.CreatedAt, FinishedAt: time.Now().UTC(),
	}
	if err := s.store.FinishRecord(state.RecordRecoveryTransaction, state.RecordRecoveryHistory, entry, 20); err != nil {
		return errors.Join(cause, err)
	}
	if err := s.recoveryVault().Discard(); err != nil && !s.secrets.IsNotFound(err) {
		s.logger.Warn("remove the recovery vault", "error", err)
	}
	return &jobs.CodedError{Code: code, Message: message, Err: cause}
}

// RecoverInstallationRestoreNow finishes an interrupted restore: forward
// after the decision, back before it.
func (s *Supervisor) RecoverInstallationRestoreNow(origin Origin) (state.Job, error) {
	if pending, err := s.recoveryJournal().Pending(); err != nil || !pending {
		if err == nil {
			err = ErrNoRecovery
		}
		return state.Job{}, err
	}
	return s.jobs.Start(jobs.Request{Kind: JobInstallationRestore, Requester: origin.Requester, Actor: origin.Actor}, func(ctx context.Context, report *jobs.Reporter) error {
		record, err := s.recoveryJournal().Load()
		if err != nil {
			return err
		}
		if record.Decision == txn.Commit {
			return s.finishRecovery(ctx, report, record)
		}
		if record.Decision == txn.Undecided && record.Phase == RecoveryRestoring {
			return s.settleRecovery(ctx, report, record, errors.New("restore was interrupted"))
		}
		return s.rollbackRecovery(ctx, report, record, &jobs.CodedError{Code: "interrupted", Message: "The restore was interrupted before it replaced the fresh installation"})
	})
}

// JobArchiveImport places an archive from the host in the Server backup
// root.
const JobArchiveImport = "archive-import"

// ImportArchive stores an archive that a local administrator streams from
// a file of the host, before first-run setup, so a fresh installation can
// restore it. The content passes through a root-only staging directory,
// is verified by the Server, and never names a host path.
func (s *Supervisor) ImportArchive(ctx context.Context, origin Origin, name string, size int64, content io.Reader) (state.Job, error) {
	if origin.Actor != nil || origin.Requester == RequesterServer {
		return state.Job{}, ErrLocalOnly
	}
	if !deployment.ValidArchiveName(name) {
		return state.Job{}, fmt.Errorf("%w: archive name %q", deployment.ErrInvalid, name)
	}
	if size <= 0 {
		return state.Job{}, fmt.Errorf("%w: archive size", deployment.ErrInvalid)
	}
	if _, _, err := s.recoveryAvailable(ctx); err != nil {
		return state.Job{}, err
	}
	if free := freeBytes(s.paths.StateDir); free >= 0 && free < size {
		return state.Job{}, &jobs.CodedError{Code: "insufficient_space", Message: "The Supervisor state directory has no room for the archive"}
	}
	dir, err := os.MkdirTemp(filepath.Join(s.paths.StateDir), "import-")
	if err != nil {
		return state.Job{}, err
	}
	path := filepath.Join(dir, name)
	written, err := writeStaged(path, io.LimitReader(content, size+1))
	if err == nil && written != size {
		err = &jobs.CodedError{Code: "upload_incomplete", Message: "The archive did not have the announced size"}
	}
	if err != nil {
		os.RemoveAll(dir)
		return state.Job{}, err
	}
	job, err := s.jobs.Start(jobs.Request{Kind: JobArchiveImport, Requester: origin.Requester}, func(ctx context.Context, report *jobs.Reporter) error {
		defer os.RemoveAll(dir)
		_, generation, err := s.recoveryAvailable(ctx)
		if err != nil {
			return err
		}
		staged, err := os.Open(path)
		if err != nil {
			return err
		}
		defer staged.Close()
		project, err := s.project(ctx, generation)
		if err != nil {
			return err
		}
		build, err := s.serverBuild(ctx, generation.Desired, project)
		if err != nil {
			return err
		}
		if !slices.Contains(build.Features, deployment.FeatureStagedImport) {
			return &jobs.CodedError{Code: "server_incompatible", Message: "The Server image does not support safe archive import"}
		}
		stage := deployment.ImportStageName()
		command, err := deployment.BackupImport(name, stage)
		if err != nil {
			return err
		}
		report.Phase("staging", 20)
		if err := s.maint.CopyArchiveTo(ctx, generation.Desired.ProjectName, stage, size, staged); err != nil {
			return &jobs.CodedError{Code: "stage_failed", Message: "The archive could not be staged in the Server backup workspace", Err: err}
		}
		report.Phase("verifying", 60)
		if _, err := s.runServerCommand(ctx, generation.Desired, project, command, nil); err != nil {
			return err
		}
		return report.Checkpoint("archive-imported")
	})
	if err != nil {
		os.RemoveAll(dir)
	}
	return job, err
}

func writeStaged(path string, content io.Reader) (int64, error) {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return 0, err
	}
	written, err := io.Copy(file, content)
	if syncErr := file.Sync(); err == nil {
		err = syncErr
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	return written, err
}
