package managed

import (
	"context"
	"net/http"
	"net/url"
	"time"
)

// The update and off-site backup contract of the Server socket. The
// Supervisor resolves every image, package, and repository itself; the
// Server names only a release version, an archive file name from its own
// catalog, or a snapshot ID.

// longRequest bounds operations that refresh signed metadata or measure
// the host: a release check, an update plan, a host key scan.
const longRequest = 6 * time.Minute

// InstalledRelease is the release the deployment runs.
type InstalledRelease struct {
	Version       string `json:"version"`
	Channel       string `json:"channel"`
	ReleaseCommit string `json:"releaseCommit,omitempty"`
	ServerCommit  string `json:"serverCommit,omitempty"`
	Verified      bool   `json:"verified"`
	Generation    uint64 `json:"generation"`
}

// UpdatePolicy is the release channel, pin, and automatic checks.
type UpdatePolicy struct {
	Channel         string    `json:"channel"`
	PinnedVersion   string    `json:"pinnedVersion,omitempty"`
	AutomaticChecks bool      `json:"automaticChecks"`
	UpdatedAt       time.Time `json:"updatedAt,omitzero"`
}

// ReleaseNotes describe a release.
type ReleaseNotes struct {
	Summary string `json:"summary"`
	URL     string `json:"url"`
}

// Requirement is a blocker or a warning of a release.
type Requirement struct {
	Code   string `json:"code"`
	Detail string `json:"detail"`
}

// Assessment says whether a release can replace the installed one.
type Assessment struct {
	Version            string        `json:"version"`
	Channel            string        `json:"channel"`
	Newer              bool          `json:"newer"`
	Installable        bool          `json:"installable"`
	RequiresSupervisor bool          `json:"requiresSupervisor"`
	Blockers           []Requirement `json:"blockers"`
	Warnings           []Requirement `json:"warnings"`
	Changes            []string      `json:"changes"`
}

// SupervisorPackage is the Supervisor package of a release.
type SupervisorPackage struct {
	Version   string `json:"version"`
	Platform  string `json:"platform"`
	SizeBytes int64  `json:"sizeBytes"`
	Newer     bool   `json:"newer"`
}

// AvailableRelease is a verified release the policy selects.
type AvailableRelease struct {
	Version         string             `json:"version"`
	Channel         string             `json:"channel"`
	ReleaseCommit   string             `json:"releaseCommit"`
	ServerCommit    string             `json:"serverCommit"`
	InheritedServer bool               `json:"inheritedServer"`
	Notes           *ReleaseNotes      `json:"notes,omitempty"`
	Assessment      Assessment         `json:"assessment"`
	Supervisor      *SupervisorPackage `json:"supervisor,omitempty"`
}

// ReleaseError is a stable release check failure.
type ReleaseError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// UpdateCheck is the latest release check.
type UpdateCheck struct {
	CheckedAt     time.Time         `json:"checkedAt"`
	Succeeded     bool              `json:"succeeded"`
	Error         *ReleaseError     `json:"error,omitempty"`
	LastSuccessAt *time.Time        `json:"lastSuccessAt,omitempty"`
	Channel       string            `json:"channel"`
	PinnedVersion string            `json:"pinnedVersion,omitempty"`
	Available     *AvailableRelease `json:"available,omitempty"`
}

// RecoveryPoint is the archive an update can restore.
type RecoveryPoint struct {
	Archive       string    `json:"archive"`
	SizeBytes     int64     `json:"sizeBytes"`
	SchemaVersion int64     `json:"schemaVersion"`
	ServerVersion string    `json:"serverVersion"`
	CreatedAt     time.Time `json:"createdAt"`
	VerifiedAt    time.Time `json:"verifiedAt,omitzero"`
	Protected     bool      `json:"protected"`
}

// UpdateTransaction is an update that has not finished.
type UpdateTransaction struct {
	ID            string         `json:"id"`
	JobID         string         `json:"jobId"`
	Phase         string         `json:"phase"`
	From          string         `json:"from"`
	To            string         `json:"to"`
	RecoveryPoint *RecoveryPoint `json:"recoveryPoint,omitempty"`
	Changes       []string       `json:"changes"`
	Failure       *ReleaseError  `json:"failure,omitempty"`
	Actor         *Actor         `json:"actor,omitempty"`
	CreatedAt     time.Time      `json:"createdAt"`
	UpdatedAt     time.Time      `json:"updatedAt"`
}

// UpdateResult is one finished update.
type UpdateResult struct {
	ID            string         `json:"id"`
	JobID         string         `json:"jobId"`
	From          string         `json:"from"`
	To            string         `json:"to"`
	Result        string         `json:"result"`
	Code          string         `json:"code,omitempty"`
	Message       string         `json:"message,omitempty"`
	RecoveryPoint *RecoveryPoint `json:"recoveryPoint,omitempty"`
	Actor         *Actor         `json:"actor,omitempty"`
	StartedAt     time.Time      `json:"startedAt"`
	FinishedAt    time.Time      `json:"finishedAt"`
}

// SupervisorResult is the outcome of the last Supervisor package update.
type SupervisorResult struct {
	From       string    `json:"from"`
	To         string    `json:"to"`
	Result     string    `json:"result"`
	Code       string    `json:"code,omitempty"`
	Message    string    `json:"message,omitempty"`
	FinishedAt time.Time `json:"finishedAt"`
}

// SupervisorUpdate is the update state of the Supervisor itself.
type SupervisorUpdate struct {
	Version     string             `json:"version"`
	Protocol    int                `json:"protocol"`
	Available   *SupervisorPackage `json:"available,omitempty"`
	Pending     bool               `json:"pending"`
	Last        *SupervisorResult  `json:"last,omitempty"`
	Development bool               `json:"development"`
}

// Updates is the update overview.
type Updates struct {
	Installed  *InstalledRelease  `json:"installed,omitempty"`
	Policy     UpdatePolicy       `json:"policy"`
	Check      *UpdateCheck       `json:"check,omitempty"`
	Pending    *UpdateTransaction `json:"pending,omitempty"`
	History    []UpdateResult     `json:"history"`
	Supervisor SupervisorUpdate   `json:"supervisor"`
	Configured bool               `json:"configured"`
}

// PlanItem is one preflight result.
type PlanItem struct {
	ID     string `json:"id"`
	Status string `json:"status"`
	Code   string `json:"code,omitempty"`
	Detail string `json:"detail,omitempty"`
}

// UpdatePlan is what an update would do.
type UpdatePlan struct {
	Installed             InstalledRelease  `json:"installed"`
	Target                *AvailableRelease `json:"target,omitempty"`
	Installable           bool              `json:"installable"`
	Checks                []PlanItem        `json:"checks"`
	RecoveryEstimateBytes int64             `json:"recoveryEstimateBytes"`
	Restarts              []string          `json:"restarts"`
}

// VersionRequest names a release version.
type VersionRequest struct {
	Version string        `json:"version"`
	Actor   *ActorRequest `json:"actor,omitempty"`
}

// PolicyRequest changes the update policy.
type PolicyRequest struct {
	Channel         string        `json:"channel"`
	PinnedVersion   string        `json:"pinnedVersion"`
	AutomaticChecks bool          `json:"automaticChecks"`
	Actor           *ActorRequest `json:"actor,omitempty"`
}

// Destination is a Restic repository location. It contains no credential.
type Destination struct {
	Type  string            `json:"type"`
	Local *LocalDestination `json:"local,omitempty"`
	SFTP  *SFTPDestination  `json:"sftp,omitempty"`
	S3    *S3Destination    `json:"s3,omitempty"`
}

// LocalDestination is a directory below an approved host root.
type LocalDestination struct {
	Root      string `json:"root"`
	Directory string `json:"directory"`
}

// SFTPDestination is an SSH server with a confirmed host key.
type SFTPDestination struct {
	Host    string `json:"host"`
	Port    int    `json:"port"`
	User    string `json:"user"`
	Path    string `json:"path"`
	HostKey string `json:"hostKey"`
}

// S3Destination is an S3-compatible bucket.
type S3Destination struct {
	Endpoint string `json:"endpoint"`
	Bucket   string `json:"bucket"`
	Prefix   string `json:"prefix,omitempty"`
	Region   string `json:"region,omitempty"`
}

// Retention keeps snapshots by age.
type Retention struct {
	KeepDaily   int `json:"keepDaily"`
	KeepWeekly  int `json:"keepWeekly"`
	KeepMonthly int `json:"keepMonthly"`
}

// OffsiteStatus is the outcome of the last off-site operations.
type OffsiteStatus struct {
	LastCopy *struct {
		At         time.Time `json:"at"`
		Archive    string    `json:"archive"`
		SnapshotID string    `json:"snapshotId"`
		SizeBytes  int64     `json:"sizeBytes"`
		AddedBytes int64     `json:"addedBytes"`
	} `json:"lastCopy,omitempty"`
	LastCheck *struct {
		At   time.Time `json:"at"`
		Full bool      `json:"full"`
		OK   bool      `json:"ok"`
		Code string    `json:"code,omitempty"`
	} `json:"lastCheck,omitempty"`
	LastRecoveryMaterial *time.Time `json:"lastRecoveryMaterial,omitempty"`
	LastFailure          *struct {
		At        time.Time `json:"at"`
		Operation string    `json:"operation"`
		Code      string    `json:"code"`
		Message   string    `json:"message"`
	} `json:"lastFailure,omitempty"`
	LastRetention *struct {
		At      time.Time `json:"at"`
		Removed int       `json:"removed"`
	} `json:"lastRetention,omitempty"`
}

// Offsite is the off-site destination.
type Offsite struct {
	Configured         bool          `json:"configured"`
	Destination        *Destination  `json:"destination,omitempty"`
	Description        string        `json:"description,omitempty"`
	RepositoryID       string        `json:"repositoryId,omitempty"`
	Retention          Retention     `json:"retention"`
	AutomaticCopies    bool          `json:"automaticCopies"`
	PasswordSet        bool          `json:"passwordSet"`
	CredentialsSet     bool          `json:"credentialsSet"`
	PublicKey          string        `json:"publicKey,omitempty"`
	HostKeyFingerprint string        `json:"hostKeyFingerprint,omitempty"`
	ApprovedRoots      []string      `json:"approvedRoots"`
	ResticVersion      string        `json:"resticVersion,omitempty"`
	ResticAvailable    bool          `json:"resticAvailable"`
	Status             OffsiteStatus `json:"status"`
	SameDisk           bool          `json:"sameDisk"`
}

// OffsiteChange configures the destination. Credentials are write-only.
type OffsiteChange struct {
	Destination     Destination    `json:"destination"`
	Retention       Retention      `json:"retention"`
	AutomaticCopies bool           `json:"automaticCopies"`
	Create          bool           `json:"create"`
	Password        PasswordChange `json:"password"`
	S3Key           S3KeyChange    `json:"s3Key"`
	Actor           *ActorRequest  `json:"actor,omitempty"`
}

// S3KeyChange says what happens to the stored S3 access key.
type S3KeyChange struct {
	Action          string `json:"action"`
	AccessKeyID     string `json:"accessKeyId,omitempty"`
	SecretAccessKey string `json:"secretAccessKey,omitempty"`
}

// HostKey is the key an SFTP server presented.
type HostKey struct {
	AuthorizedKey string `json:"authorizedKey"`
	Fingerprint   string `json:"fingerprint"`
	Type          string `json:"type"`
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

// Updates returns the update overview.
func (l *Link) Updates(ctx context.Context) (Updates, error) {
	return call(ctx, l, func(c *Client) (Updates, error) {
		var value Updates
		err := c.do(ctx, http.MethodGet, "/v1/updates", nil, &value, true)
		return value, err
	})
}

// CheckUpdates refreshes the signed release metadata.
func (l *Link) CheckUpdates(ctx context.Context, actor *ActorRequest) (UpdateCheck, error) {
	return call(ctx, l, func(c *Client) (UpdateCheck, error) {
		var value UpdateCheck
		err := c.long(ctx, http.MethodPost, "/v1/updates/check", map[string]any{"actor": actor}, &value)
		return value, err
	})
}

// PlanUpdate checks what installing version would do.
func (l *Link) PlanUpdate(ctx context.Context, version string) (UpdatePlan, error) {
	return call(ctx, l, func(c *Client) (UpdatePlan, error) {
		var value UpdatePlan
		err := c.long(ctx, http.MethodPost, "/v1/updates/plan", VersionRequest{Version: version}, &value)
		return value, err
	})
}

// InstallUpdate starts a Server update.
func (l *Link) InstallUpdate(ctx context.Context, version string, actor *ActorRequest) (Job, error) {
	defer l.ForgetStatus()
	return call(ctx, l, func(c *Client) (Job, error) {
		var job Job
		err := c.do(ctx, http.MethodPost, "/v1/updates/install", VersionRequest{Version: version, Actor: actor}, &job, true)
		return job, err
	})
}

// SetUpdatePolicy changes the release channel, pin, and automatic checks.
func (l *Link) SetUpdatePolicy(ctx context.Context, request PolicyRequest) (UpdatePolicy, error) {
	return call(ctx, l, func(c *Client) (UpdatePolicy, error) {
		var value UpdatePolicy
		err := c.long(ctx, http.MethodPut, "/v1/updates/policy", request, &value)
		return value, err
	})
}

// RecoverUpdate resumes the recovery of an interrupted update.
func (l *Link) RecoverUpdate(ctx context.Context, actor *ActorRequest) (Job, error) {
	defer l.ForgetStatus()
	return call(ctx, l, func(c *Client) (Job, error) {
		var job Job
		err := c.do(ctx, http.MethodPost, "/v1/updates/recover", map[string]any{"actor": actor}, &job, true)
		return job, err
	})
}

// UpdateSupervisor starts a Supervisor package update.
func (l *Link) UpdateSupervisor(ctx context.Context, version string, actor *ActorRequest) (Job, error) {
	return call(ctx, l, func(c *Client) (Job, error) {
		var job Job
		err := c.do(ctx, http.MethodPost, "/v1/supervisor-update", VersionRequest{Version: version, Actor: actor}, &job, true)
		return job, err
	})
}

// RecoveryPoints lists the update recovery points the Supervisor protects.
func (l *Link) RecoveryPoints(ctx context.Context) ([]UpdateResult, error) {
	return call(ctx, l, func(c *Client) ([]UpdateResult, error) {
		var value []UpdateResult
		err := c.do(ctx, http.MethodGet, "/v1/backups/recovery-points", nil, &value, true)
		return value, err
	})
}

// Offsite returns the off-site destination.
func (l *Link) Offsite(ctx context.Context) (Offsite, error) {
	return call(ctx, l, func(c *Client) (Offsite, error) {
		var value Offsite
		err := c.do(ctx, http.MethodGet, "/v1/backups/offsite", nil, &value, true)
		return value, err
	})
}

// ConfigureOffsite starts a job that configures the destination.
func (l *Link) ConfigureOffsite(ctx context.Context, change OffsiteChange) (Job, error) {
	return call(ctx, l, func(c *Client) (Job, error) {
		var job Job
		err := c.do(ctx, http.MethodPut, "/v1/backups/offsite", change, &job, true)
		return job, err
	})
}

// ScanHostKey reads the host key of an SFTP server.
func (l *Link) ScanHostKey(ctx context.Context, host string, port int) (HostKey, error) {
	return call(ctx, l, func(c *Client) (HostKey, error) {
		var value HostKey
		err := c.long(ctx, http.MethodPost, "/v1/backups/offsite/host-key", map[string]any{"host": host, "port": port}, &value)
		return value, err
	})
}

// CopyOffsite copies one archive of the Server catalog off-site.
func (l *Link) CopyOffsite(ctx context.Context, archive string, actor *ActorRequest) (Job, error) {
	return call(ctx, l, func(c *Client) (Job, error) {
		var job Job
		err := c.do(ctx, http.MethodPost, "/v1/backups/offsite/copy", map[string]any{"archive": archive, "actor": actor}, &job, true)
		return job, err
	})
}

// CheckOffsite verifies the repository.
func (l *Link) CheckOffsite(ctx context.Context, full bool, actor *ActorRequest) (Job, error) {
	return call(ctx, l, func(c *Client) (Job, error) {
		var job Job
		err := c.do(ctx, http.MethodPost, "/v1/backups/offsite/check", map[string]any{"full": full, "actor": actor}, &job, true)
		return job, err
	})
}

// Snapshots lists the archive snapshots of this installation.
func (l *Link) Snapshots(ctx context.Context) ([]OffsiteSnapshot, error) {
	return call(ctx, l, func(c *Client) ([]OffsiteSnapshot, error) {
		var value []OffsiteSnapshot
		err := c.long(ctx, http.MethodGet, "/v1/backups/offsite/snapshots", nil, &value)
		return value, err
	})
}

// StageSnapshot restores a snapshot into the Server backup root.
func (l *Link) StageSnapshot(ctx context.Context, id string, actor *ActorRequest) (Job, error) {
	return call(ctx, l, func(c *Client) (Job, error) {
		var job Job
		err := c.do(ctx, http.MethodPost, "/v1/backups/offsite/snapshots/"+url.PathEscape(id)+"/stage", map[string]any{"actor": actor}, &job, true)
		return job, err
	})
}

// PruneOffsite applies retention and removes unreferenced data.
func (l *Link) PruneOffsite(ctx context.Context, actor *ActorRequest) (Job, error) {
	return call(ctx, l, func(c *Client) (Job, error) {
		var job Job
		err := c.do(ctx, http.MethodPost, "/v1/backups/offsite/prune", map[string]any{"actor": actor}, &job, true)
		return job, err
	})
}

// ReplicateScheduled copies a finished scheduled backup off-site when the
// destination asks for automatic copies. It is best effort: a refusal is
// logged and the next scheduled backup tries again.
func (l *Link) ReplicateScheduled(ctx context.Context, archive string) error {
	if !l.Supports("backup-offsite-copy") {
		return nil
	}
	offsite, err := l.Offsite(ctx)
	if err != nil || !offsite.Configured || !offsite.AutomaticCopies {
		return err
	}
	_, err = l.CopyOffsite(ctx, archive, nil)
	return err
}
