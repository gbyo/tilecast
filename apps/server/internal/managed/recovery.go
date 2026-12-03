package managed

import (
	"context"
	"net/http"
	"net/url"
	"time"
)

// First-run recovery. Before setup there is no Studio account, so the
// Server proves a local administrator instead: it opens a recovery session
// only after it verified the setup code, which is read on the host. Every
// other recovery call carries the session token that the Supervisor
// issued; the Supervisor checks it. The Server never stores the token.

// RecoveryHeader carries the recovery session from Studio, through the
// Server, to the Supervisor.
const RecoveryHeader = "X-Tilecast-Recovery"

// RecoverySession is a first-run recovery session.
type RecoverySession struct {
	Token     string    `json:"token"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// LocalArchive is one archive of the Server backup catalog.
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

// RecoverableInstallation is an installation that a connected repository
// can restore. It never carries the installation's keys.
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

// InstallationRestore names what replaces the fresh installation: a local
// archive, or an installation that the repository holds.
type InstallationRestore struct {
	Source                 string `json:"source"`
	Archive                string `json:"archive,omitempty"`
	InstallationID         string `json:"installationId,omitempty"`
	PresentationNetworkKey string `json:"presentationNetworkKey,omitempty"`
}

// recovery is a copy of the client that sends the session token, with the
// long timeout when slow is set.
func (c *Client) recovery(token string, slow bool) *Client {
	copied := *c
	copied.header = http.Header{RecoveryHeader: {token}}
	if slow && c.slow != nil {
		copied.http = c.slow
	}
	return &copied
}

// OpenRecoverySession asks for a recovery session. Call it only after the
// setup code was verified.
func (l *Link) OpenRecoverySession(ctx context.Context) (RecoverySession, error) {
	return call(ctx, l, func(c *Client) (RecoverySession, error) {
		var value RecoverySession
		err := c.do(ctx, http.MethodPost, "/v1/recovery/session", map[string]bool{"setupCodeVerified": true}, &value, true)
		return value, err
	})
}

// EndRecoverySession revokes the recovery session.
func (l *Link) EndRecoverySession(ctx context.Context, token string) error {
	_, err := call(ctx, l, func(c *Client) (struct{}, error) {
		return struct{}{}, c.recovery(token, false).do(ctx, http.MethodDelete, "/v1/recovery/session", nil, nil, true)
	})
	return err
}

// RecoveryArchives lists the archives in the Server backup root.
func (l *Link) RecoveryArchives(ctx context.Context, token string) ([]LocalArchive, error) {
	return call(ctx, l, func(c *Client) ([]LocalArchive, error) {
		var value []LocalArchive
		err := c.recovery(token, true).do(ctx, http.MethodGet, "/v1/recovery/archives", nil, &value, true)
		return value, err
	})
}

// RecoveryOffsite returns the off-site destination, if one is connected.
func (l *Link) RecoveryOffsite(ctx context.Context, token string) (Offsite, error) {
	return call(ctx, l, func(c *Client) (Offsite, error) {
		var value Offsite
		err := c.recovery(token, false).do(ctx, http.MethodGet, "/v1/recovery/offsite", nil, &value, true)
		return value, err
	})
}

// ConnectRecoveryRepository starts a job that connects an existing
// repository. The Supervisor refuses to create one.
func (l *Link) ConnectRecoveryRepository(ctx context.Context, token string, change OffsiteChange) (Job, error) {
	return call(ctx, l, func(c *Client) (Job, error) {
		var job Job
		err := c.recovery(token, false).do(ctx, http.MethodPut, "/v1/recovery/offsite", change, &job, true)
		return job, err
	})
}

// RecoveryHostKey reads the host key of an SFTP server.
func (l *Link) RecoveryHostKey(ctx context.Context, token, host string, port int) (HostKey, error) {
	return call(ctx, l, func(c *Client) (HostKey, error) {
		var value HostKey
		err := c.recovery(token, true).do(ctx, http.MethodPost, "/v1/recovery/offsite/host-key", map[string]any{"host": host, "port": port}, &value, true)
		return value, err
	})
}

// RecoverableInstallations lists the installations that the connected
// repository can restore.
func (l *Link) RecoverableInstallations(ctx context.Context, token string) ([]RecoverableInstallation, error) {
	return call(ctx, l, func(c *Client) ([]RecoverableInstallation, error) {
		var value []RecoverableInstallation
		err := c.recovery(token, true).do(ctx, http.MethodGet, "/v1/recovery/installations", nil, &value, true)
		return value, err
	})
}

// RestoreInstallation starts the restore that replaces this fresh
// installation.
func (l *Link) RestoreInstallation(ctx context.Context, token string, request InstallationRestore) (Job, error) {
	defer l.ForgetStatus()
	return call(ctx, l, func(c *Client) (Job, error) {
		var job Job
		err := c.recovery(token, false).do(ctx, http.MethodPost, "/v1/recovery/restore", request, &job, true)
		return job, err
	})
}

// RecoveryJob returns a restore or repository job.
func (l *Link) RecoveryJob(ctx context.Context, token, id string) (Job, error) {
	return call(ctx, l, func(c *Client) (Job, error) {
		var job Job
		err := c.recovery(token, false).do(ctx, http.MethodGet, "/v1/recovery/jobs/"+url.PathEscape(id), nil, &job, true)
		return job, err
	})
}
