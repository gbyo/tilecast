package release

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/theupdateframework/go-tuf/v2/metadata"
	"github.com/theupdateframework/go-tuf/v2/metadata/config"
	"github.com/theupdateframework/go-tuf/v2/metadata/updater"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
)

// The release trust anchor compiled into the Supervisor. root.json is
// version 1 (or later) of the Tilecast Managed TUF root. repository.json
// names where the metadata and targets are served. Both are empty until
// the maintainers hold the root key ceremony; a build without them cannot
// install a verified release, and the release workflow refuses to package
// it. See docs/tilecast-managed-release-trust.md.
var (
	//go:embed trust/root.json
	embeddedRoot []byte
	//go:embed trust/repository.json
	embeddedRepository []byte
)

// Errors that classify a failed release lookup.
var (
	// ErrNotConfigured answers a build without a release trust anchor.
	ErrNotConfigured = errors.New("release verification is not configured in this build")
	// ErrMetadataExpired answers expired TUF metadata: a frozen or stale
	// mirror, or a host clock that is wrong.
	ErrMetadataExpired = errors.New("release metadata has expired")
	// ErrMetadataInvalid answers metadata that does not verify: a bad
	// signature, a rollback to an older version, or a hash mismatch.
	ErrMetadataInvalid = errors.New("release metadata does not verify")
	// ErrUnreachable answers a repository that cannot be reached.
	ErrUnreachable = errors.New("the release repository cannot be reached")
	// ErrUnknownRelease answers a version or channel that the signed
	// targets do not list.
	ErrUnknownRelease = errors.New("the release is not listed in the signed release metadata")
)

// Repository is a TUF repository and the root that the client trusts
// first.
type Repository struct {
	MetadataURL string `json:"metadataUrl"`
	TargetsURL  string `json:"targetsUrl"`
	// Root is the initial trusted root.json. After the first refresh the
	// client trusts its own verified copy, which follows key rotation.
	Root []byte `json:"-"`
}

// EmbeddedRepository returns the trust anchor compiled into this build.
func EmbeddedRepository() (Repository, error) {
	var repository Repository
	if len(strings.TrimSpace(string(embeddedRoot))) == 0 {
		return Repository{}, ErrNotConfigured
	}
	if err := json.Unmarshal(embeddedRepository, &repository); err != nil {
		return Repository{}, fmt.Errorf("embedded release repository: %w", err)
	}
	repository.Root = embeddedRoot
	return repository, repository.validate()
}

func (r Repository) validate() error {
	if len(r.Root) == 0 || r.MetadataURL == "" || r.TargetsURL == "" {
		return ErrNotConfigured
	}
	for _, raw := range []string{r.MetadataURL, r.TargetsURL} {
		parsed, err := url.Parse(raw)
		if err != nil || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
			return fmt.Errorf("release repository URL %q is not valid", raw)
		}
		if parsed.Scheme != "https" && !(parsed.Scheme == "http" && loopbackHost(parsed.Hostname())) {
			return fmt.Errorf("release repository URL %q must use https", raw)
		}
	}
	return nil
}

// Client reads verified release documents from a TUF repository. It keeps
// the verified metadata in a private directory, so every refresh enforces
// version monotonicity against what this host has already accepted.
type Client struct {
	repository Repository
	dir        string
	http       *http.Client
	userAgent  string
	now        func() time.Time
}

// ClientOption configures a Client.
type ClientOption func(*Client)

// WithHTTPClient replaces the HTTP client. Tests use it.
func WithHTTPClient(client *http.Client) ClientOption {
	return func(c *Client) { c.http = client }
}

// WithUserAgent sets the User-Agent of metadata requests.
func WithUserAgent(agent string) ClientOption {
	return func(c *Client) { c.userAgent = agent }
}

// WithClock replaces the clock that metadata expiry is checked against.
// Tests use it.
func WithClock(now func() time.Time) ClientOption {
	return func(c *Client) { c.now = now }
}

// NewClient returns a client that keeps its metadata below dir. dir must be
// private to the Supervisor: what it holds is trusted.
func NewClient(repository Repository, dir string, options ...ClientOption) (*Client, error) {
	if err := repository.validate(); err != nil {
		return nil, err
	}
	client := &Client{
		repository: repository,
		dir:        dir,
		http: &http.Client{
			Timeout: 60 * time.Second,
			// Redirects are allowed, but only to https, so a mirror can
			// use a CDN. TUF verifies every byte regardless of origin.
			CheckRedirect: func(request *http.Request, via []*http.Request) error {
				if len(via) >= 5 {
					return errors.New("too many redirects")
				}
				if request.URL.Scheme != "https" && !loopbackHost(request.URL.Hostname()) {
					return errors.New("redirect away from https")
				}
				return nil
			},
		},
		userAgent: "tilecast-supervisor",
		now:       time.Now,
	}
	for _, option := range options {
		option(client)
	}
	return client, nil
}

// Session is one refreshed, verified view of the repository. TUF allows
// one refresh for each updater, so a session answers several lookups from
// the same consistent snapshot.
type Session struct {
	updater *updater.Updater
}

// Refresh downloads and verifies the top-level metadata: root (following
// rotation), timestamp, snapshot, and targets.
func (c *Client) Refresh(ctx context.Context) (*Session, error) {
	metadataDir := filepath.Join(c.dir, "metadata")
	targetsDir := filepath.Join(c.dir, "targets")
	for _, dir := range []string{c.dir, metadataDir, targetsDir} {
		if err := ensurePrivateDir(dir); err != nil {
			return nil, err
		}
	}
	trusted, err := c.trustedRoot(metadataDir)
	if err != nil {
		return nil, err
	}
	cfg, err := config.New(c.repository.MetadataURL, trusted)
	if err != nil {
		return nil, fmt.Errorf("release updater: %w", err)
	}
	cfg.LocalMetadataDir = metadataDir
	cfg.LocalTargetsDir = targetsDir
	cfg.RemoteTargetsURL = c.repository.TargetsURL
	cfg.Fetcher = &fetcher{ctx: ctx, client: c.http, userAgent: c.userAgent}
	up, err := updater.New(cfg)
	if err != nil {
		return nil, classify(err)
	}
	up.UnsafeSetRefTime(c.now())
	if err := up.Refresh(); err != nil {
		return nil, classify(err)
	}
	return &Session{updater: up}, nil
}

// trustedRoot returns the newest root this host has verified, or the
// compiled-in root on the first run. go-tuf persists the root it is given,
// so passing the compiled-in root after a rotation would roll the local
// trust back; the cached copy is always preferred.
func (c *Client) trustedRoot(metadataDir string) ([]byte, error) {
	cached, err := readPrivateFile(filepath.Join(metadataDir, "root.json"), 512<<10)
	if errors.Is(err, os.ErrNotExist) {
		return c.repository.Root, nil
	}
	if err != nil {
		return nil, err
	}
	// A newer Supervisor may compile in a newer root than the host has
	// seen. The cached root still chains to it through the repository, so
	// the refresh walks forward either way.
	return cached, nil
}

// Expiry returns the expiry and version of each verified role, including
// the delegated targets roles that this session loaded. Monitoring uses it
// to warn before a role expires.
func (s *Session) Expiry() map[string]RoleState {
	trusted := s.updater.GetTrustedMetadataSet()
	roles := map[string]RoleState{
		metadata.ROOT:      {Version: trusted.Root.Signed.Version, Expires: trusted.Root.Signed.Expires},
		metadata.TIMESTAMP: {Version: trusted.Timestamp.Signed.Version, Expires: trusted.Timestamp.Signed.Expires},
		metadata.SNAPSHOT:  {Version: trusted.Snapshot.Signed.Version, Expires: trusted.Snapshot.Signed.Expires},
	}
	for name, targets := range trusted.Targets {
		if targets != nil {
			roles[name] = RoleState{Version: targets.Signed.Version, Expires: targets.Signed.Expires}
		}
	}
	return roles
}

// RoleState is the version and expiry of one verified role.
type RoleState struct {
	Version int64     `json:"version"`
	Expires time.Time `json:"expires"`
}

// Channel returns the verified channel document.
func (s *Session) Channel(channel string) (Channel, error) {
	if channel != deployment.ChannelStable && channel != deployment.ChannelBeta {
		return Channel{}, fmt.Errorf("%w: channel %q", ErrUnknownRelease, channel)
	}
	data, err := s.target("channels/" + channel + ".json")
	if err != nil {
		return Channel{}, err
	}
	return ParseChannel(data, channel)
}

// Inventory returns the verified inventory of version.
func (s *Session) Inventory(version string) (Inventory, error) {
	if !deployment.ValidVersion(version) {
		return Inventory{}, fmt.Errorf("%w: %q is not a release version", ErrUnknownRelease, version)
	}
	data, err := s.target("releases/" + version + ".json")
	if err != nil {
		return Inventory{}, err
	}
	return ParseInventory(data, version)
}

// Resolve returns the inventory a channel offers, or a pinned version when
// version is not empty. A pinned version must still belong to the channel:
// a Stable installation never installs a beta.
func (s *Session) Resolve(channel, version string) (Inventory, error) {
	if version == "" {
		pointer, err := s.Channel(channel)
		if err != nil {
			return Inventory{}, err
		}
		version = pointer.Version
	}
	inventory, err := s.Inventory(version)
	if err != nil {
		return Inventory{}, err
	}
	if channel == deployment.ChannelStable && inventory.Channel != deployment.ChannelStable {
		return Inventory{}, fmt.Errorf("%w: %s is a beta release and the installation follows stable", ErrUnknownRelease, version)
	}
	return inventory, nil
}

func (s *Session) target(name string) ([]byte, error) {
	info, err := s.updater.GetTargetInfo(name)
	if err != nil {
		// The session already holds verified top-level targets, and the
		// repository has no delegations, so an untyped error here is a
		// target that the signed metadata does not list.
		if errors.Is(err, &metadata.ErrRepository{}) {
			return nil, classify(err)
		}
		return nil, fmt.Errorf("%w: %s", ErrUnknownRelease, name)
	}
	if info.Length > maxDocumentBytes {
		return nil, fmt.Errorf("%w: %s is larger than %d bytes", ErrMetadataInvalid, name, maxDocumentBytes)
	}
	_, data, err := s.updater.DownloadTarget(info, "", "")
	if err != nil {
		return nil, classify(err)
	}
	return data, nil
}

// classify maps go-tuf errors to the stable release errors. The original
// error stays wrapped for logs.
func classify(err error) error {
	var expired *metadata.ErrExpiredMetadata
	var download *metadata.ErrDownloadHTTP
	var downloadError *metadata.ErrDownload
	var transport *url.Error
	switch {
	case errors.As(err, &expired):
		return fmt.Errorf("%w: %v", ErrMetadataExpired, err)
	case errors.As(err, &download) && download.StatusCode == http.StatusNotFound:
		return fmt.Errorf("%w: %v", ErrMetadataInvalid, err)
	case errors.As(err, &download), errors.As(err, &downloadError), errors.As(err, &transport):
		return fmt.Errorf("%w: %v", ErrUnreachable, err)
	case errors.Is(err, &metadata.ErrRepository{}), errors.Is(err, &metadata.ErrLengthOrHashMismatch{}):
		return fmt.Errorf("%w: %v", ErrMetadataInvalid, err)
	default:
		return fmt.Errorf("%w: %v", ErrMetadataInvalid, err)
	}
}

// fetcher downloads metadata and targets with the caller's context and a
// hard length limit. go-tuf verifies everything it returns.
type fetcher struct {
	ctx       context.Context
	client    *http.Client
	userAgent string
}

func (f *fetcher) DownloadFile(rawURL string, maxLength int64, _ time.Duration) ([]byte, error) {
	request, err := http.NewRequestWithContext(f.ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	request.Header.Set("User-Agent", f.userAgent)
	response, err := f.client.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, &metadata.ErrDownloadHTTP{StatusCode: response.StatusCode, URL: rawURL}
	}
	if header := response.Header.Get("Content-Length"); header != "" {
		if length, err := strconv.ParseInt(header, 10, 64); err == nil && length > maxLength {
			return nil, &metadata.ErrDownloadLengthMismatch{Msg: fmt.Sprintf("%s is %d bytes, more than %d", rawURL, length, maxLength)}
		}
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, maxLength+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxLength {
		return nil, &metadata.ErrDownloadLengthMismatch{Msg: fmt.Sprintf("%s is more than %d bytes", rawURL, maxLength)}
	}
	return data, nil
}

func loopbackHost(host string) bool {
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}

// ensurePrivateDir creates dir with mode 0700 and refuses a symbolic link
// or a directory that other accounts can write.
func ensurePrivateDir(dir string) error {
	if err := os.Mkdir(dir, 0o700); err != nil && !errors.Is(err, os.ErrExist) {
		return err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return fmt.Errorf("%s is not a directory", dir)
	}
	if info.Mode().Perm()&0o077 != 0 {
		return fmt.Errorf("%s must not be accessible to other accounts (mode %v)", dir, info.Mode().Perm())
	}
	if stat, ok := info.Sys().(*syscall.Stat_t); ok && int(stat.Uid) != os.Geteuid() {
		return fmt.Errorf("%s is owned by another account", dir)
	}
	return nil
}

func readPrivateFile(path string, limit int64) ([]byte, error) {
	file, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("%s is not a regular file", path)
	}
	return io.ReadAll(io.LimitReader(file, limit))
}
