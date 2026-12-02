package supervisor

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/compose-spec/compose-go/v2/types"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/jobs"
	"github.com/tilecast/tilecast/apps/supervisor/internal/restic"
	"github.com/tilecast/tilecast/apps/supervisor/internal/secrets"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
)

// Off-site backups store the verified archives of the Tilecast Server
// backup engine in a Restic repository. The Server keeps the only
// consistency mechanism; Restic adds encryption, deduplication,
// verification, retention, and a copy that survives the loss of this
// host. The Supervisor never backs up live database files.

// Job kinds of off-site backups.
const (
	JobBackupDestination = "backup-destination"
	JobBackupReplicate   = "backup-replicate"
	JobBackupCheck       = "backup-check"
	JobBackupStage       = "backup-stage"
	JobBackupRetention   = "backup-retention"
	JobBackupUnlock      = "backup-unlock"
)

// Snapshot tags. Every Tilecast snapshot carries the product tag and the
// installation tag; retention selects only these, so a repository shared
// with other software keeps its other snapshots.
const (
	tagProduct   = "tilecast"
	tagArchive   = "tilecast-archive"
	tagRecovery  = "tilecast-recovery"
	tagProtected = "tilecast-protected"
)

// ErrNoDestination answers an off-site operation before one is configured.
var ErrNoDestination = errors.New("no off-site backup destination is configured")

// ResticRunner is the part of the Restic runner the Supervisor uses.
type ResticRunner interface {
	Version(ctx context.Context) (string, error)
	RepositoryID(ctx context.Context, repo restic.Repository) (string, error)
	Init(ctx context.Context, repo restic.Repository) (string, error)
	Backup(ctx context.Context, repo restic.Repository, stdin io.Reader, name, host string, tags []string, progress func(restic.BackupStatus)) (restic.Summary, error)
	Snapshots(ctx context.Context, repo restic.Repository, host string, tags []string) ([]restic.Snapshot, error)
	Check(ctx context.Context, repo restic.Repository, readData bool) error
	Dump(ctx context.Context, repo restic.Repository, snapshot, name string, w io.Writer) error
	Forget(ctx context.Context, repo restic.Repository, host, tag, keepTag string, retention restic.Retention) (int, error)
	Prune(ctx context.Context, repo restic.Repository) error
	Unlock(ctx context.Context, repo restic.Repository) error
}

// SetRestic replaces the Restic runner. main and tests set it.
func (s *Supervisor) SetRestic(runner ResticRunner) { s.restic = runner }

// OffsiteConfig is the stored destination. It contains no secret.
type OffsiteConfig struct {
	Destination  restic.Destination `json:"destination"`
	RepositoryID string             `json:"repositoryId"`
	Retention    restic.Retention   `json:"retention"`
	// AutomaticCopies copies each scheduled Server backup when it finishes.
	AutomaticCopies bool      `json:"automaticCopies"`
	ConfiguredAt    time.Time `json:"configuredAt"`
}

// OffsiteStatus records the outcome of off-site operations.
type OffsiteStatus struct {
	LastCopy     *OffsiteCopy     `json:"lastCopy,omitempty"`
	LastCheck    *OffsiteCheck    `json:"lastCheck,omitempty"`
	LastRecovery *time.Time       `json:"lastRecoveryMaterial,omitempty"`
	LastFailure  *OffsiteFailure  `json:"lastFailure,omitempty"`
	LastPrune    *OffsiteRetained `json:"lastRetention,omitempty"`
}

// OffsiteCopy is one completed copy.
type OffsiteCopy struct {
	At         time.Time `json:"at"`
	Archive    string    `json:"archive"`
	SnapshotID string    `json:"snapshotId"`
	SizeBytes  int64     `json:"sizeBytes"`
	AddedBytes int64     `json:"addedBytes"`
}

// OffsiteCheck is one repository check.
type OffsiteCheck struct {
	At   time.Time `json:"at"`
	Full bool      `json:"full"`
	OK   bool      `json:"ok"`
	Code string    `json:"code,omitempty"`
}

// OffsiteFailure is the latest failure.
type OffsiteFailure struct {
	At        time.Time `json:"at"`
	Operation string    `json:"operation"`
	Code      string    `json:"code"`
	Message   string    `json:"message"`
}

// OffsiteRetained is the last retention run.
type OffsiteRetained struct {
	At      time.Time `json:"at"`
	Removed int       `json:"removed"`
}

// OffsiteView is what Studio and tilecast-admin show. It never contains a
// credential.
type OffsiteView struct {
	Configured  bool                `json:"configured"`
	Destination *restic.Destination `json:"destination,omitempty"`
	// Description names the destination for people.
	Description     string           `json:"description,omitempty"`
	RepositoryID    string           `json:"repositoryId,omitempty"`
	Retention       restic.Retention `json:"retention"`
	AutomaticCopies bool             `json:"automaticCopies"`
	PasswordSet     bool             `json:"passwordSet"`
	CredentialsSet  bool             `json:"credentialsSet"`
	// PublicKey is the SSH key to authorize on an SFTP server.
	PublicKey string `json:"publicKey,omitempty"`
	// HostKeyFingerprint is the confirmed SFTP host key.
	HostKeyFingerprint string        `json:"hostKeyFingerprint,omitempty"`
	ApprovedRoots      []string      `json:"approvedRoots"`
	ResticVersion      string        `json:"resticVersion,omitempty"`
	ResticAvailable    bool          `json:"resticAvailable"`
	Status             OffsiteStatus `json:"status"`
	// SameDisk is true when a local repository shares the disk of the
	// Docker data: it does not survive a disk failure.
	SameDisk bool `json:"sameDisk"`
}

// DefaultRetention keeps a week of daily, a month of weekly, and a year of
// monthly snapshots.
var DefaultRetention = restic.Retention{KeepDaily: 7, KeepWeekly: 4, KeepMonthly: 12}

func (s *Supervisor) offsiteConfig() (*OffsiteConfig, error) {
	var config OffsiteConfig
	err := s.store.Record(state.RecordBackupDestination, &config)
	if errors.Is(err, state.ErrNotFound) {
		return nil, nil
	}
	return &config, err
}

func (s *Supervisor) offsiteStatus() OffsiteStatus {
	var status OffsiteStatus
	_ = s.store.Record(state.RecordBackupStatus, &status)
	return status
}

func (s *Supervisor) updateOffsiteStatus(change func(*OffsiteStatus)) {
	s.backupMu.Lock()
	defer s.backupMu.Unlock()
	status := s.offsiteStatus()
	change(&status)
	if err := s.store.PutRecord(state.RecordBackupStatus, status); err != nil {
		s.logger.Error("store off-site backup status", "error", err)
	}
}

func (s *Supervisor) recordOffsiteFailure(operation string, err error) {
	code, message := resticFailure(err)
	s.updateOffsiteStatus(func(status *OffsiteStatus) {
		status.LastFailure = &OffsiteFailure{At: time.Now().UTC(), Operation: operation, Code: code, Message: message}
	})
}

// ApprovedRoots returns the host directories a local administrator
// approved for local repositories.
func (s *Supervisor) ApprovedRoots() []string {
	var roots []string
	_ = s.store.Record(state.RecordBackupRoots, &roots)
	return roots
}

// ApproveRoot adds a host directory for local repositories. Only the local
// management socket offers it: a browser never grants the Supervisor
// access to a host path.
func (s *Supervisor) ApproveRoot(root string) ([]string, error) {
	if err := restic.CheckRoot(root); err != nil {
		return nil, err
	}
	info, err := os.Lstat(root)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", restic.ErrInvalid, err)
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, fmt.Errorf("%w: %s is not a directory", restic.ErrInvalid, root)
	}
	if info.Mode().Perm()&0o022 != 0 {
		return nil, fmt.Errorf("%w: %s must not be writable by other accounts", restic.ErrInvalid, root)
	}
	// Approval must be usable inside the installed service's mount
	// namespace. A local administrator can grant an additional exact
	// ReadWritePaths entry; do not loosen the Supervisor sandbox here.
	probe, err := os.CreateTemp(root, ".tilecast-write-check-")
	if err != nil {
		return nil, fmt.Errorf("%w: %s is not writable by the Supervisor; check the mount and systemd ReadWritePaths: %v", restic.ErrInvalid, root, err)
	}
	closeErr := probe.Close()
	removeErr := os.Remove(probe.Name())
	if err := errors.Join(closeErr, removeErr); err != nil {
		return nil, fmt.Errorf("check backup root: %w", err)
	}
	roots := s.ApprovedRoots()
	if !slices.Contains(roots, root) {
		roots = append(roots, root)
		slices.Sort(roots)
	}
	return roots, s.store.PutRecord(state.RecordBackupRoots, roots)
}

// RemoveRoot withdraws an approval. A root that the configured destination
// uses cannot be removed.
func (s *Supervisor) RemoveRoot(root string) ([]string, error) {
	if config, err := s.offsiteConfig(); err == nil && config != nil && config.Destination.Local != nil && config.Destination.Local.Root == root {
		return nil, fmt.Errorf("%w: the configured destination uses %s", restic.ErrInvalid, root)
	}
	roots := slices.DeleteFunc(s.ApprovedRoots(), func(value string) bool { return value == root })
	return roots, s.store.PutRecord(state.RecordBackupRoots, roots)
}

// Offsite returns the view of the off-site destination.
func (s *Supervisor) Offsite(ctx context.Context) (OffsiteView, error) {
	view := OffsiteView{Retention: DefaultRetention, ApprovedRoots: s.ApprovedRoots(), Status: s.offsiteStatus()}
	if view.ApprovedRoots == nil {
		view.ApprovedRoots = []string{}
	}
	if s.restic != nil {
		if version, err := s.restic.Version(ctx); err == nil {
			view.ResticVersion, view.ResticAvailable = version, true
		} else {
			view.ResticVersion = version
		}
	}
	view.PasswordSet = s.secrets.Exists(secrets.ResticPassword)
	if key, err := s.secrets.Read(secrets.ResticSSHKey); err == nil {
		view.PublicKey, _ = restic.PublicKeyOf(key, s.keyComment())
	}
	config, err := s.offsiteConfig()
	if err != nil || config == nil {
		return view, err
	}
	destination := config.Destination
	view.Configured = true
	view.Destination = &destination
	view.Description = describeDestination(destination)
	view.RepositoryID = config.RepositoryID
	view.Retention = config.Retention
	view.AutomaticCopies = config.AutomaticCopies
	switch destination.Type {
	case restic.BackendSFTP:
		view.CredentialsSet = s.secrets.Exists(secrets.ResticSSHKey) && s.secrets.Exists(secrets.ResticKnownHosts)
		view.HostKeyFingerprint = destination.SFTP.Fingerprint()
	case restic.BackendS3:
		view.CredentialsSet = s.secrets.Exists(secrets.ResticS3)
	case restic.BackendLocal:
		view.CredentialsSet = true
		if info, err := s.engine.Info(ctx); err == nil && info.RootDir != "" {
			view.SameDisk = sameFilesystem(destination.Local.Root, info.RootDir)
		}
	}
	return view, nil
}

func describeDestination(destination restic.Destination) string {
	switch destination.Type {
	case restic.BackendLocal:
		return destination.Local.Path()
	case restic.BackendSFTP:
		return fmt.Sprintf("sftp://%s@%s:%d/%s", destination.SFTP.User, destination.SFTP.Host, destination.SFTP.Port, strings.TrimPrefix(destination.SFTP.Path, "/"))
	case restic.BackendS3:
		location := strings.TrimSuffix(destination.S3.Endpoint, "/") + "/" + destination.S3.Bucket
		if destination.S3.Prefix != "" {
			location += "/" + destination.S3.Prefix
		}
		return location
	}
	return ""
}

func (s *Supervisor) keyComment() string {
	if installation, err := s.store.Installation(); err == nil {
		return "tilecast-" + shortID(installation.ID)
	}
	return "tilecast"
}

func shortID(id string) string {
	id = strings.ReplaceAll(id, "-", "")
	if len(id) > 12 {
		return id[:12]
	}
	return id
}

// snapshotHost is the Restic host name of this installation. Retention
// and listings select only it.
func (s *Supervisor) snapshotHost() (string, error) {
	installation, err := s.store.Installation()
	if err != nil {
		return "", err
	}
	return "tilecast-" + shortID(installation.ID), nil
}

func (s *Supervisor) installationTag() (string, error) {
	installation, err := s.store.Installation()
	if err != nil {
		return "", err
	}
	return "tilecast-installation:" + shortID(installation.ID), nil
}

// repository assembles the repository of a configuration from the
// protected secret files.
func (s *Supervisor) repository(config OffsiteConfig) (restic.Repository, error) {
	if !s.secrets.Exists(secrets.ResticPassword) {
		return restic.Repository{}, &jobs.CodedError{Code: "credentials_missing", Message: "The repository password is not stored"}
	}
	repo := restic.Repository{Destination: config.Destination, PasswordFile: filepath.Join(s.paths.SecretsDir, secrets.ResticPassword)}
	switch config.Destination.Type {
	case restic.BackendSFTP:
		repo.SSHKeyFile = filepath.Join(s.paths.SecretsDir, secrets.ResticSSHKey)
		repo.KnownHostsFile = filepath.Join(s.paths.SecretsDir, secrets.ResticKnownHosts)
	case restic.BackendS3:
		raw, err := s.secrets.Read(secrets.ResticS3)
		if err != nil {
			return restic.Repository{}, &jobs.CodedError{Code: "credentials_missing", Message: "The S3 access key is not stored", Err: err}
		}
		var key s3Key
		if err := json.Unmarshal(raw, &key); err != nil {
			return restic.Repository{}, &jobs.CodedError{Code: "credentials_missing", Message: "The S3 access key is not readable"}
		}
		repo.S3AccessKeyID, repo.S3SecretAccessKey = key.AccessKeyID, key.SecretAccessKey
	}
	return repo, nil
}

type s3Key struct {
	AccessKeyID     string `json:"accessKeyId"`
	SecretAccessKey string `json:"secretAccessKey"`
}

// CredentialAction says what happens to a stored credential.
type CredentialAction string

// Credential actions.
const (
	CredentialKeep    CredentialAction = "keep"
	CredentialReplace CredentialAction = "replace"
	CredentialClear   CredentialAction = "clear"
)

// OffsiteChange configures the destination. Credentials are write-only:
// they are accepted with the replace action and never returned.
type OffsiteChange struct {
	Destination     restic.Destination
	Retention       restic.Retention
	AutomaticCopies bool
	// Create initializes a new repository when the location has none.
	Create        bool
	Password      CredentialAction
	NewPassword   string
	S3Key         CredentialAction
	S3AccessKeyID string
	S3SecretKey   string
}

// ScanHostKey reads the host key of an SFTP server for confirmation.
func (s *Supervisor) ScanHostKey(ctx context.Context, host string, port int) (restic.HostKey, error) {
	return restic.ScanHostKey(ctx, host, port, s.resolver(), s.allowLoopbackDestinations())
}

func (s *Supervisor) resolver() restic.Resolver {
	if runner, ok := s.restic.(*restic.Runner); ok && runner.Resolve != nil {
		return runner.Resolve
	}
	return restic.DefaultResolver
}

func (s *Supervisor) allowLoopbackDestinations() bool {
	runner, ok := s.restic.(*restic.Runner)
	return ok && runner.AllowLoopback
}

// EnsureClientKey creates the SFTP client key when none exists and returns
// its public key.
func (s *Supervisor) EnsureClientKey() (string, error) {
	if key, err := s.secrets.Read(secrets.ResticSSHKey); err == nil {
		return restic.PublicKeyOf(key, s.keyComment())
	}
	private, public, err := restic.GenerateClientKey(s.keyComment())
	if err != nil {
		return "", err
	}
	if err := s.secrets.Put(secrets.ResticSSHKey, private); err != nil {
		if errors.Is(err, os.ErrExist) {
			key, readErr := s.secrets.Read(secrets.ResticSSHKey)
			if readErr != nil {
				return "", readErr
			}
			return restic.PublicKeyOf(key, s.keyComment())
		}
		return "", err
	}
	return public, nil
}

// ConfigureOffsite validates a destination, stores its credentials,
// connects to the repository or creates one, and stores the
// configuration. A failure restores the previous credentials.
func (s *Supervisor) ConfigureOffsite(origin Origin, change OffsiteChange) (state.Job, error) {
	return s.configureOffsite(origin, change, "")
}

// ConfigureRecoveryOffsite rechecks the recovery session at the job
// boundary and before committing the destination.
func (s *Supervisor) ConfigureRecoveryOffsite(origin Origin, change OffsiteChange, token string) (state.Job, error) {
	if change.Create || token == "" {
		return state.Job{}, ErrRecoveryUnauthorized
	}
	// The recovery form connects to an existing repository, not a backup
	// policy. Keep the normal defaults and never activate automatic copies.
	change.Retention = DefaultRetention
	change.AutomaticCopies = false
	return s.configureOffsite(origin, change, token)
}

func (s *Supervisor) configureOffsite(origin Origin, change OffsiteChange, recoveryToken string) (state.Job, error) {
	if err := change.validate(s.ApprovedRoots()); err != nil {
		return state.Job{}, err
	}
	if s.restic == nil {
		return state.Job{}, restic.ErrUnavailable
	}
	return s.jobs.Start(jobs.Request{Kind: JobBackupDestination, Requester: origin.Requester, Actor: origin.Actor}, func(ctx context.Context, report *jobs.Reporter) error {
		if recoveryToken != "" {
			if err := s.AuthorizeRecoveryRequest(ctx, recoveryToken); err != nil {
				return err
			}
		}
		if err := s.pendingTransaction(txnNetwork, txnSettings); err != nil {
			return err
		}
		report.Phase("validating", 5)
		if _, err := s.restic.Version(ctx); err != nil {
			return resticError("restic_unavailable", "Restic is not installed or is too old", err)
		}
		if err := change.Destination.CheckNetwork(s.resolver(), s.allowLoopbackDestinations()); err != nil {
			return resticError("destination_refused", "The destination address is not allowed", err)
		}
		if change.Destination.Type == restic.BackendSFTP {
			scanned, err := s.ScanHostKey(ctx, change.Destination.SFTP.Host, change.Destination.SFTP.Port)
			if err != nil {
				return resticError("repository_unreachable", "The SFTP server could not be reached", err)
			}
			if scanned.Fingerprint != change.Destination.SFTP.Fingerprint() {
				return &jobs.CodedError{Code: "host_key_mismatch", Message: "The SFTP server presented a host key other than the one you confirmed. Nothing was changed"}
			}
		}
		if change.Destination.Type == restic.BackendLocal {
			if err := prepareLocalRepository(change.Destination.Local); err != nil {
				return resticError("destination_refused", "The local repository directory could not be prepared", err)
			}
		}
		previous := s.snapshotSecrets(secrets.ResticPassword, secrets.ResticKnownHosts, secrets.ResticS3)
		configuredAt := time.Now().UTC()
		// The previous credentials go to a protected record before any
		// of them changes, so a crash cannot leave the old repository
		// with the new password. Startup recovery restores them.
		if err := s.beginOffsiteChange(previous, configuredAt); err != nil {
			return err
		}
		restore := func() {
			if err := s.restoreOffsiteSecrets(previous); err != nil {
				s.logger.Error("restore the off-site credentials", "error", err)
				return
			}
			if err := s.secrets.Remove(secrets.OffsiteRollback); err != nil {
				s.logger.Error("remove the off-site recovery record", "error", err)
			}
		}
		if err := s.storeOffsiteSecrets(change); err != nil {
			restore()
			return err
		}
		config := OffsiteConfig{Destination: change.Destination, Retention: change.Retention, AutomaticCopies: change.AutomaticCopies, ConfiguredAt: configuredAt}
		repo, err := s.repository(config)
		if err != nil {
			restore()
			return err
		}
		report.Phase("connecting", 40)
		id, err := s.restic.RepositoryID(ctx, repo)
		if errors.Is(err, restic.ErrNoRepository) && change.Create {
			report.Phase("creating-repository", 60)
			id, err = s.restic.Init(ctx, repo)
		}
		if err != nil {
			restore()
			s.recordOffsiteFailure("configure", err)
			if errors.Is(err, restic.ErrNoRepository) {
				return &jobs.CodedError{Code: "repository_missing", Message: "No repository exists at the destination. Choose to create one, or check the location", Err: err}
			}
			return resticError("repository_unavailable", "The repository could not be opened", err)
		}
		config.RepositoryID = id
		if recoveryToken != "" {
			if err := s.AuthorizeRecoveryRequest(ctx, recoveryToken); err != nil {
				restore()
				return err
			}
		}
		if err := s.store.PutRecord(state.RecordBackupDestination, config); err != nil {
			restore()
			return err
		}
		// Removing the record commits the change. A failure here is safe:
		// recovery sees that the stored destination is the new one.
		if err := s.secrets.Remove(secrets.OffsiteRollback); err != nil {
			s.logger.Error("remove the off-site recovery record", "error", err)
		}
		s.updateOffsiteStatus(func(status *OffsiteStatus) { status.LastFailure = nil })
		return report.Checkpoint("destination-configured")
	})
}

func (c OffsiteChange) validate(roots []string) error {
	if err := c.Destination.Validate(roots); err != nil {
		return err
	}
	if err := c.Retention.Validate(); err != nil {
		return err
	}
	switch c.Password {
	case CredentialKeep:
	case CredentialReplace:
		if len(c.NewPassword) < 16 || len(c.NewPassword) > 1024 || strings.ContainsAny(c.NewPassword, "\r\n\x00") {
			return fmt.Errorf("%w: the repository password must be 16 to 1024 characters on one line", restic.ErrInvalid)
		}
	default:
		return fmt.Errorf("%w: password.action must be keep or replace", restic.ErrInvalid)
	}
	if c.Destination.Type == restic.BackendS3 {
		switch c.S3Key {
		case CredentialKeep:
		case CredentialReplace:
			if len(c.S3AccessKeyID) < 3 || len(c.S3AccessKeyID) > 128 || len(c.S3SecretKey) < 8 || len(c.S3SecretKey) > 256 ||
				strings.ContainsAny(c.S3AccessKeyID+c.S3SecretKey, " \t\r\n\x00") {
				return fmt.Errorf("%w: the S3 access key is not valid", restic.ErrInvalid)
			}
		default:
			return fmt.Errorf("%w: s3Key.action must be keep or replace", restic.ErrInvalid)
		}
	}
	return nil
}

func (s *Supervisor) snapshotSecrets(names ...string) map[string][]byte {
	out := map[string][]byte{}
	for _, name := range names {
		value, err := s.secrets.Read(name)
		if err == nil {
			out[name] = value
		} else {
			out[name] = nil
		}
	}
	return out
}

// offsiteRollback is the protected record of a destination change that is
// not committed: the credentials it replaces and the time stamp of the
// destination it stores.
type offsiteRollback struct {
	ConfiguredAt time.Time         `json:"configuredAt"`
	Previous     map[string][]byte `json:"previous"`
}

var offsiteSecretNames = []string{secrets.ResticPassword, secrets.ResticKnownHosts, secrets.ResticS3}

func (s *Supervisor) beginOffsiteChange(previous map[string][]byte, configuredAt time.Time) error {
	raw, err := json.Marshal(offsiteRollback{ConfiguredAt: configuredAt, Previous: previous})
	if err != nil {
		return err
	}
	if err := s.secrets.Put(secrets.OffsiteRollback, raw); err != nil {
		if errors.Is(err, fs.ErrExist) {
			return &jobs.CodedError{Code: "rollback_failed", Message: "A previous change of the off-site destination needs recovery. Run repair before making another change", Err: err}
		}
		return &jobs.CodedError{Code: "secret_write_failed", Message: "The recovery record could not be stored", Err: err}
	}
	return nil
}

// restoreOffsiteSecrets puts the previous credentials back. A name with no
// previous value is removed.
func (s *Supervisor) restoreOffsiteSecrets(previous map[string][]byte) error {
	var failures []error
	for name, value := range previous {
		if !slices.Contains(offsiteSecretNames, name) {
			failures = append(failures, fmt.Errorf("secret %s is not an off-site credential", name))
			continue
		}
		var err error
		if len(value) == 0 {
			err = s.secrets.Remove(name)
		} else {
			err = s.secrets.Replace(name, value)
		}
		if err != nil {
			failures = append(failures, fmt.Errorf("%s: %w", name, err))
		}
	}
	return errors.Join(failures...)
}

// recoverOffsite settles an interrupted destination change. When the new
// destination was stored, the change committed and only the record is
// removed; otherwise the previous credentials return.
func (s *Supervisor) recoverOffsite() error {
	raw, err := s.secrets.Read(secrets.OffsiteRollback)
	if errors.Is(err, secrets.ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	var rollback offsiteRollback
	if err := json.Unmarshal(raw, &rollback); err != nil {
		return errors.New("invalid off-site recovery record")
	}
	var stored OffsiteConfig
	if err := s.store.Record(state.RecordBackupDestination, &stored); err != nil || !stored.ConfiguredAt.Equal(rollback.ConfiguredAt) {
		if err := s.restoreOffsiteSecrets(rollback.Previous); err != nil {
			return err
		}
	}
	return s.secrets.Remove(secrets.OffsiteRollback)
}

func (s *Supervisor) storeOffsiteSecrets(change OffsiteChange) error {
	write := func(name string, value []byte) error {
		if err := s.secrets.Replace(name, value); err != nil {
			return &jobs.CodedError{Code: "secret_write_failed", Message: "A backup credential could not be stored", Err: err}
		}
		return nil
	}
	if change.Password == CredentialReplace {
		if err := write(secrets.ResticPassword, []byte(change.NewPassword)); err != nil {
			return err
		}
	} else if !s.secrets.Exists(secrets.ResticPassword) {
		return &jobs.CodedError{Code: "credentials_missing", Message: "Enter the repository password"}
	}
	switch change.Destination.Type {
	case restic.BackendSFTP:
		if _, err := s.EnsureClientKey(); err != nil {
			return &jobs.CodedError{Code: "secret_write_failed", Message: "The SSH key could not be created", Err: err}
		}
		line, err := change.Destination.SFTP.KnownHosts()
		if err != nil {
			return err
		}
		if err := write(secrets.ResticKnownHosts, []byte(line)); err != nil {
			return err
		}
	case restic.BackendS3:
		if change.S3Key == CredentialReplace {
			raw, _ := json.Marshal(s3Key{AccessKeyID: change.S3AccessKeyID, SecretAccessKey: change.S3SecretKey})
			if err := write(secrets.ResticS3, raw); err != nil {
				return err
			}
		} else if !s.secrets.Exists(secrets.ResticS3) {
			return &jobs.CodedError{Code: "credentials_missing", Message: "Enter the S3 access key"}
		}
	}
	return nil
}

// prepareLocalRepository creates the repository directory below its
// approved root. It refuses a root that became a symbolic link.
func prepareLocalRepository(local *restic.Local) error {
	info, err := os.Lstat(local.Root)
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("%s is not a directory", local.Root)
	}
	path := local.Path()
	if err := os.Mkdir(path, 0o700); err != nil && !errors.Is(err, os.ErrExist) {
		return err
	}
	info, err = os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("%s is not a directory", path)
	}
	return nil
}

// RemoveOffsite forgets the destination and its credentials. The
// repository and its snapshots are not touched.
func (s *Supervisor) RemoveOffsite() error {
	if s.jobs.Running() != "" {
		return jobs.ErrBusy
	}
	for _, name := range []string{secrets.ResticKnownHosts, secrets.ResticS3} {
		if err := s.secrets.Remove(name); err != nil && !errors.Is(err, secrets.ErrNotFound) {
			return err
		}
	}
	return s.store.DeleteRecord(state.RecordBackupDestination)
}

// Replicate copies one Server archive to the off-site repository and then
// the recovery material, and applies retention. The archive name is
// checked against the Server's naming; the content is streamed from the
// Server volume into Restic without a host path.
func (s *Supervisor) Replicate(origin Origin, archive string) (state.Job, error) {
	if !deployment.ValidArchiveName(archive) {
		return state.Job{}, fmt.Errorf("%w: archive name", deployment.ErrInvalid)
	}
	config, err := s.offsiteConfig()
	if err != nil {
		return state.Job{}, err
	}
	if config == nil {
		return state.Job{}, ErrNoDestination
	}
	return s.jobs.Start(jobs.Request{Kind: JobBackupReplicate, Requester: origin.Requester, Actor: origin.Actor}, func(ctx context.Context, report *jobs.Reporter) error {
		if err := s.pendingTransaction(txnNetwork, txnSettings); err != nil {
			return err
		}
		err := s.replicate(ctx, report, *config, archive, strings.HasSuffix(archive, "-pre-update.tar"))
		if err != nil {
			s.recordOffsiteFailure("copy", err)
		}
		return err
	})
}

func (s *Supervisor) replicate(ctx context.Context, report *jobs.Reporter, config OffsiteConfig, archive string, protect bool) error {
	generation, err := s.store.Desired()
	if err != nil {
		return err
	}
	repo, err := s.repository(config)
	if err != nil {
		return err
	}
	host, err := s.snapshotHost()
	if err != nil {
		return err
	}
	installationTag, err := s.installationTag()
	if err != nil {
		return err
	}
	report.Phase("copying-archive", 10)
	source, size, err := s.maint.CopyArchiveFrom(ctx, generation.Desired.ProjectName, archive)
	if err != nil {
		return &jobs.CodedError{Code: "archive_unavailable", Message: "The archive could not be read from the Server volume", Err: err}
	}
	defer source.Close()
	hash := sha256.New()
	counted := &countingReader{reader: io.TeeReader(io.LimitReader(source, size), hash)}
	tags := []string{tagProduct, tagArchive, installationTag}
	if protect {
		tags = append(tags, tagProtected)
	}
	summary, err := s.restic.Backup(ctx, repo, counted, archive, host, tags, func(status restic.BackupStatus) {
		report.Resource(state.Resource{ID: "restic", Text: "uploading", State: "Working", Percent: int(status.PercentDone * 100)})
	})
	if err != nil {
		return resticError("copy_failed", "The archive could not be copied to the off-site repository", err)
	}
	if counted.n != size || summary.TotalBytesProcessed != size {
		return &jobs.CodedError{Code: "copy_incomplete", Message: fmt.Sprintf("Restic stored %d of %d bytes. The copy is not complete", summary.TotalBytesProcessed, size)}
	}
	report.Phase("confirming-snapshot", 80)
	snapshots, err := s.restic.Snapshots(ctx, repo, host, []string{tagProduct, installationTag})
	if err != nil {
		return resticError("copy_unconfirmed", "The new snapshot could not be listed", err)
	}
	if !slices.ContainsFunc(snapshots, func(snapshot restic.Snapshot) bool { return snapshot.ID == summary.SnapshotID }) {
		return &jobs.CodedError{Code: "copy_unconfirmed", Message: "The repository does not list the new snapshot"}
	}
	if err := report.Checkpoint("archive-copied"); err != nil {
		return err
	}
	now := time.Now().UTC()
	s.updateOffsiteStatus(func(status *OffsiteStatus) {
		status.LastCopy = &OffsiteCopy{At: now, Archive: archive, SnapshotID: summary.SnapshotID, SizeBytes: size, AddedBytes: summary.DataAdded}
		status.LastFailure = nil
	})
	s.logger.Info("copied an archive off-site", "archive", archive, "snapshot", summary.SnapshotID, "sha256", hex.EncodeToString(hash.Sum(nil)))

	report.Phase("recovery-material", 88)
	if err := s.storeRecoveryMaterial(ctx, repo, host, installationTag, archive); err != nil {
		return err
	}
	report.Phase("retention", 94)
	removed, err := s.restic.Forget(ctx, repo, host, installationTag, tagProtected, config.Retention)
	if err != nil {
		s.logger.Warn("off-site retention failed", "error", err)
	} else {
		s.updateOffsiteStatus(func(status *OffsiteStatus) {
			status.LastPrune = &OffsiteRetained{At: time.Now().UTC(), Removed: removed}
		})
	}
	return report.Checkpoint("off-site-complete")
}

type countingReader struct {
	reader io.Reader
	n      int64
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.reader.Read(p)
	c.n += int64(n)
	return n, err
}

// RecoveryMaterial is the disaster-recovery document stored in the
// encrypted repository next to the archives. With the repository password,
// which the Owner keeps elsewhere, it is enough to rebuild the installation
// on a new host. It holds the one secret that cannot be recreated: the
// Presentation Network key that encrypts stored Wi-Fi credentials. The
// database password, the Server credential, and the setup code are
// generated again; the mail and tunnel credentials are entered again.
type RecoveryMaterial struct {
	Format              string                  `json:"format"`
	CreatedAt           time.Time               `json:"createdAt"`
	Installation        state.Installation      `json:"installation"`
	ServerInstallation  string                  `json:"serverInstallationId,omitempty"`
	Generation          uint64                  `json:"generation"`
	Deployment          deployment.DesiredState `json:"deployment"`
	Archive             string                  `json:"archive"`
	PresentationNetwork string                  `json:"presentationNetworkKey"`
	ReenterCredentials  []string                `json:"reenterCredentials"`
}

func (s *Supervisor) recoveryMaterial(archive string) ([]byte, error) {
	installation, err := s.store.Installation()
	if err != nil {
		return nil, err
	}
	generation, err := s.store.Desired()
	if err != nil {
		return nil, err
	}
	key, err := s.secrets.Read(secrets.PresentationNetworkKey)
	if err != nil {
		return nil, err
	}
	desired := generation.Desired
	desired.Maintenance = ""
	material := RecoveryMaterial{
		Format: "tilecast-managed-recovery/1", CreatedAt: time.Now().UTC(), Installation: installation,
		ServerInstallation: s.loopbackIdentity(context.Background(), desired),
		Generation:         generation.Number, Deployment: desired, Archive: archive,
		PresentationNetwork: strings.TrimSpace(string(key)), ReenterCredentials: []string{},
	}
	if desired.Email != nil && desired.Email.PasswordSet {
		material.ReenterCredentials = append(material.ReenterCredentials, "smtp-password")
	}
	if desired.Network != nil && desired.Network.Remote.Mode == deployment.RemoteCloudflareTunnel {
		material.ReenterCredentials = append(material.ReenterCredentials, "cloudflare-tunnel-token")
	}
	return json.MarshalIndent(material, "", "  ")
}

func (s *Supervisor) storeRecoveryMaterial(ctx context.Context, repo restic.Repository, host, installationTag, archive string) error {
	material, err := s.recoveryMaterial(archive)
	if err != nil {
		return &jobs.CodedError{Code: "recovery_material_unavailable", Message: "The recovery material could not be prepared", Err: err}
	}
	if _, err := s.restic.Backup(ctx, repo, bytes.NewReader(material), "tilecast-recovery.json", host, []string{tagProduct, tagRecovery, installationTag}, nil); err != nil {
		return resticError("recovery_material_failed", "The recovery material could not be stored off-site", err)
	}
	now := time.Now().UTC()
	s.updateOffsiteStatus(func(status *OffsiteStatus) { status.LastRecovery = &now })
	return nil
}

// OffsiteSnapshot is one archive snapshot of this installation.
type OffsiteSnapshot struct {
	ID        string    `json:"id"`
	ShortID   string    `json:"shortId"`
	Time      time.Time `json:"time"`
	Archive   string    `json:"archive"`
	SizeBytes int64     `json:"sizeBytes,omitempty"`
	Protected bool      `json:"protected"`
}

// OffsiteSnapshots lists the archive snapshots of this installation.
func (s *Supervisor) OffsiteSnapshots(ctx context.Context) ([]OffsiteSnapshot, error) {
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
	host, err := s.snapshotHost()
	if err != nil {
		return nil, err
	}
	installationTag, err := s.installationTag()
	if err != nil {
		return nil, err
	}
	snapshots, err := s.restic.Snapshots(ctx, repo, host, []string{tagArchive, installationTag})
	if err != nil {
		return nil, err
	}
	out := make([]OffsiteSnapshot, 0, len(snapshots))
	for _, snapshot := range snapshots {
		archive := archiveOf(snapshot)
		if archive == "" {
			continue
		}
		view := OffsiteSnapshot{ID: snapshot.ID, ShortID: snapshot.ShortID, Time: snapshot.Time, Archive: archive, Protected: slices.Contains(snapshot.Tags, tagProtected)}
		if snapshot.Summary != nil {
			view.SizeBytes = snapshot.Summary.TotalBytesProcessed
		}
		out = append(out, view)
	}
	slices.SortFunc(out, func(a, b OffsiteSnapshot) int { return b.Time.Compare(a.Time) })
	return out, nil
}

// archiveOf returns the archive name of a stdin snapshot, or "".
func archiveOf(snapshot restic.Snapshot) string {
	if len(snapshot.Paths) != 1 {
		return ""
	}
	name := strings.TrimPrefix(snapshot.Paths[0], "/")
	if !deployment.ValidArchiveName(name) {
		return ""
	}
	return name
}

// CheckOffsite verifies the repository. A metadata check reads the
// structure; a full check also downloads and verifies every data blob.
func (s *Supervisor) CheckOffsite(origin Origin, full bool) (state.Job, error) {
	config, err := s.offsiteConfig()
	if err != nil {
		return state.Job{}, err
	}
	if config == nil {
		return state.Job{}, ErrNoDestination
	}
	return s.jobs.Start(jobs.Request{Kind: JobBackupCheck, Requester: origin.Requester, Actor: origin.Actor}, func(ctx context.Context, report *jobs.Reporter) error {
		repo, err := s.repository(*config)
		if err != nil {
			return err
		}
		report.Phase("checking-repository", 10)
		err = s.restic.Check(ctx, repo, full)
		code := ""
		if err != nil {
			code, _ = resticFailure(err)
		}
		s.updateOffsiteStatus(func(status *OffsiteStatus) {
			status.LastCheck = &OffsiteCheck{At: time.Now().UTC(), Full: full, OK: err == nil, Code: code}
		})
		if err != nil {
			s.recordOffsiteFailure("check", err)
			return resticError("check_failed", "The repository check failed", err)
		}
		return report.Checkpoint("repository-checked")
	})
}

// StageSnapshot restores one archive snapshot into the Server backup root,
// where the Server lists it as an imported archive. It never restores the
// archive into the installation: the Owner verifies and restores it with
// the existing restore controls. The content passes through a root-only
// staging directory so a partial download never appears in the Server.
func (s *Supervisor) StageSnapshot(origin Origin, snapshotID string) (state.Job, error) {
	if !restic.ValidSnapshotID(snapshotID) {
		return state.Job{}, fmt.Errorf("%w: snapshot", restic.ErrInvalid)
	}
	config, err := s.offsiteConfig()
	if err != nil {
		return state.Job{}, err
	}
	if config == nil {
		return state.Job{}, ErrNoDestination
	}
	return s.jobs.Start(jobs.Request{Kind: JobBackupStage, Requester: origin.Requester, Actor: origin.Actor}, func(ctx context.Context, report *jobs.Reporter) error {
		if err := s.pendingTransaction(txnNetwork, txnSettings); err != nil {
			return err
		}
		snapshots, err := s.OffsiteSnapshots(ctx)
		if err != nil {
			return resticError("repository_unavailable", "The snapshots could not be listed", err)
		}
		index := slices.IndexFunc(snapshots, func(snapshot OffsiteSnapshot) bool { return snapshot.ID == snapshotID })
		if index < 0 {
			return &jobs.CodedError{Code: "snapshot_not_found", Message: "The snapshot is not an archive of this installation"}
		}
		archive := snapshots[index].Archive
		repo, err := s.repository(*config)
		if err != nil {
			return err
		}
		generation, err := s.store.Desired()
		if err != nil {
			return err
		}
		project, err := s.project(ctx, generation)
		if err != nil {
			return err
		}
		verified, err := s.stageArchive(ctx, report, repo, snapshotID, archive, snapshots[index].SizeBytes, generation.Desired, project, true)
		if err != nil {
			return err
		}
		if verified != nil {
			return report.Checkpoint("snapshot-staged")
		}
		report.Phase("verifying", 85)
		command, err := deployment.BackupVerify(archive)
		if err != nil {
			return err
		}
		if _, err := s.runServerCommand(ctx, generation.Desired, project, command, nil); err != nil {
			return &jobs.CodedError{Code: "archive_corrupt", Message: "The restored archive did not pass verification. It is listed in Studio as not verified", Err: err}
		}
		return report.Checkpoint("snapshot-staged")
	})
}

// placeArchive copies an archive into the Server backup root. A Server
// with FeatureArchiveFinalize receives it under its partial name, which the
// catalog ignores, and renames it only after every checksum passed; register
// also records it as a verified archive. placeArchive then returns the
// verification result. An older Server receives the archive name, and the
// result is nil: the caller verifies the archive as before.
func (s *Supervisor) placeArchive(ctx context.Context, desired deployment.DesiredState, project *types.Project, archive string, size int64, content io.Reader, register bool) (*archiveSummary, error) {
	build, err := s.serverBuild(ctx, desired, project)
	if err != nil {
		return nil, &jobs.CodedError{Code: "maintenance_unsupported", Message: "The Server image does not answer the maintenance interface", Err: err}
	}
	if !slices.Contains(build.Features, deployment.FeatureArchiveFinalize) {
		if err := s.maint.CopyArchiveTo(ctx, desired.ProjectName, archive, size, content); err != nil {
			return nil, &jobs.CodedError{Code: "stage_failed", Message: "The archive could not be placed in the Server backup root", Err: err}
		}
		return nil, nil
	}
	command, err := deployment.BackupFinalize(archive, register)
	if err != nil {
		return nil, err
	}
	if err := s.maint.CopyArchiveTo(ctx, desired.ProjectName, archive+deployment.PartialSuffix, size, content); err != nil {
		return nil, &jobs.CodedError{Code: "stage_failed", Message: "The archive could not be placed in the Server backup root", Err: err}
	}
	event, err := s.runServerCommand(ctx, desired, project, command, nil)
	if err != nil {
		return nil, &jobs.CodedError{Code: "archive_corrupt", Message: "The archive did not pass verification. It was not added to the backups", Err: err}
	}
	if event.Archive == nil || event.Archive.FileName != archive {
		return nil, &jobs.CodedError{Code: "archive_corrupt", Message: "The Server did not describe the verified archive"}
	}
	return event.Archive, nil
}

// stageArchive downloads one archive snapshot through a root-only staging
// directory and places it in the Server backup root (placeArchive), so a
// partial download never appears in the Server.
func (s *Supervisor) stageArchive(ctx context.Context, report *jobs.Reporter, repo restic.Repository, snapshotID, archive string, wantSize int64, desired deployment.DesiredState, project *types.Project, register bool) (*archiveSummary, error) {
	dir := filepath.Join(s.paths.StateDir, "staging", snapshotID[:16])
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, archive)
	file, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return nil, err
	}
	report.Phase("downloading", 20)
	err = s.restic.Dump(ctx, repo, snapshotID, archive, file)
	if syncErr := file.Sync(); err == nil {
		err = syncErr
	}
	file.Close()
	if err != nil {
		s.recordOffsiteFailure("restore", err)
		return nil, resticError("download_failed", "The snapshot could not be downloaded", err)
	}
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if wantSize > 0 && info.Size() != wantSize {
		return nil, &jobs.CodedError{Code: "download_incomplete", Message: "The downloaded archive does not have the size of the snapshot"}
	}
	report.Phase("staging", 70)
	staged, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer staged.Close()
	return s.placeArchive(ctx, desired, project, archive, info.Size(), staged, register)
}

// UnlockOffsite removes stale repository locks. Restic keeps the lock of a
// live process. Only a local administrator can request it.
func (s *Supervisor) UnlockOffsite(origin Origin) (state.Job, error) {
	config, err := s.offsiteConfig()
	if err != nil {
		return state.Job{}, err
	}
	if config == nil {
		return state.Job{}, ErrNoDestination
	}
	return s.jobs.Start(jobs.Request{Kind: JobBackupUnlock, Requester: origin.Requester, Actor: origin.Actor}, func(ctx context.Context, report *jobs.Reporter) error {
		repo, err := s.repository(*config)
		if err != nil {
			return err
		}
		if err := s.restic.Unlock(ctx, repo); err != nil {
			return resticError("unlock_failed", "Stale locks could not be removed", err)
		}
		return report.Checkpoint("stale-locks-removed")
	})
}

// PruneOffsite applies retention and removes unreferenced data.
func (s *Supervisor) PruneOffsite(origin Origin) (state.Job, error) {
	config, err := s.offsiteConfig()
	if err != nil {
		return state.Job{}, err
	}
	if config == nil {
		return state.Job{}, ErrNoDestination
	}
	return s.jobs.Start(jobs.Request{Kind: JobBackupRetention, Requester: origin.Requester, Actor: origin.Actor}, func(ctx context.Context, report *jobs.Reporter) error {
		repo, err := s.repository(*config)
		if err != nil {
			return err
		}
		host, err := s.snapshotHost()
		if err != nil {
			return err
		}
		installationTag, err := s.installationTag()
		if err != nil {
			return err
		}
		report.Phase("forgetting", 20)
		removed, err := s.restic.Forget(ctx, repo, host, installationTag, tagProtected, config.Retention)
		if err != nil {
			s.recordOffsiteFailure("retention", err)
			return resticError("retention_failed", "Retention could not be applied", err)
		}
		report.Phase("pruning", 50)
		if err := s.restic.Prune(ctx, repo); err != nil {
			s.recordOffsiteFailure("retention", err)
			return resticError("prune_failed", "Unreferenced data could not be removed", err)
		}
		s.updateOffsiteStatus(func(status *OffsiteStatus) {
			status.LastPrune = &OffsiteRetained{At: time.Now().UTC(), Removed: removed}
		})
		return report.Checkpoint("retention-applied")
	})
}

// ResticFailure maps a Restic error to a stable code and message.
func ResticFailure(err error) (string, string) { return resticFailure(err) }

// resticFailure maps a Restic error to a stable code and a message for
// people. The message never contains output that could hold a credential.
func resticFailure(err error) (string, string) {
	var coded *jobs.CodedError
	switch {
	case errors.Is(err, restic.ErrUnavailable):
		return "restic_unavailable", "Restic is not installed or is too old."
	case errors.Is(err, restic.ErrWrongKey):
		return "wrong_password", "The repository password is not correct."
	case errors.Is(err, restic.ErrNoRepository):
		return "repository_missing", "No repository exists at the destination."
	case errors.Is(err, restic.ErrLocked):
		return "repository_locked", "Another process holds the repository lock. If no backup program runs, remove stale locks with tilecast-admin backup offsite unlock."
	case errors.Is(err, restic.ErrHostKey):
		return "host_key_mismatch", "The SFTP server presented a different host key."
	case errors.Is(err, restic.ErrUnreachable):
		return "repository_unreachable", "The repository could not be reached, or it refused the credentials."
	case errors.Is(err, restic.ErrIncomplete):
		return "copy_incomplete", "Restic did not finish the snapshot."
	case errors.Is(err, restic.ErrCorrupt):
		return "repository_corrupt", "The repository check found errors."
	case errors.Is(err, restic.ErrInvalid):
		return "destination_refused", strings.TrimPrefix(err.Error(), restic.ErrInvalid.Error()+": ")
	case errors.As(err, &coded):
		return coded.Code, coded.Message
	default:
		return "restic_failed", "Restic failed."
	}
}

func resticError(code, message string, err error) error {
	classified, detail := resticFailure(err)
	if classified != "restic_failed" {
		code = classified
	}
	return &jobs.CodedError{Code: code, Message: message + ": " + detail}
}

// offsiteIssues reports the health of the off-site destination.
func (s *Supervisor) offsiteIssues(ctx context.Context, issue func(string, Severity, string, string, ...string)) {
	config, err := s.offsiteConfig()
	if err != nil || config == nil {
		return
	}
	if s.restic == nil {
		issue("restic-unavailable", SeverityWarning, "Off-site backups cannot run", "Install the restic package (0.16 or later).")
		return
	}
	if _, err := s.restic.Version(ctx); err != nil {
		issue("restic-unavailable", SeverityWarning, "Off-site backups cannot run", "Install the restic package, version "+restic.MinimumVersion+" or later.")
	}
	status := s.offsiteStatus()
	if failure := status.LastFailure; failure != nil {
		switch failure.Code {
		case "repository_unreachable", "wrong_password", "repository_missing", "host_key_mismatch", "repository_locked", "credentials_missing":
			issue("restic-repository-inaccessible", SeverityWarning, "The off-site repository is not accessible", failure.Message)
		case "repository_corrupt", "check_failed":
			issue("backup-corrupted", SeverityCritical, "The off-site repository check found errors", failure.Message+" Run a full check, then replace the repository if errors remain.", "backup-check")
		default:
			issue("offsite-backup-failed", SeverityWarning, "The last off-site backup failed", failure.Message, "backup-replicate")
		}
	}
	if status.LastRecovery == nil || time.Since(*status.LastRecovery) > 8*24*time.Hour {
		issue("recovery-material-missing", SeverityWarning, "No current recovery material is stored off-site",
			"Copy a backup off-site. The repository then also holds the recovery material that a new host needs, except the repository password, which you keep yourself.")
	}
}
