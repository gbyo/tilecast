package restic

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"golang.org/x/mod/semver"
)

// MinimumVersion is the oldest Restic release the Supervisor runs. It
// provides --retry-lock and JSON output for every command used here.
const MinimumVersion = "0.16.0"

// DefaultBinary is the Restic executable of the distribution package. It
// is fixed: no request selects an executable.
const DefaultBinary = "/usr/bin/restic"

// DefaultSSH is the OpenSSH client that the SFTP backend runs.
const DefaultSSH = "/usr/bin/ssh"

// Errors that classify a failed Restic run.
var (
	ErrUnavailable  = errors.New("restic is not installed or is too old")
	ErrNoRepository = errors.New("the repository does not exist")
	ErrWrongKey     = errors.New("the repository password is not correct")
	ErrLocked       = errors.New("the repository is locked by another process")
	ErrUnreachable  = errors.New("the repository cannot be reached")
	ErrHostKey      = errors.New("the SSH host key does not match the confirmed key")
	ErrIncomplete   = errors.New("the snapshot is incomplete")
	ErrCorrupt      = errors.New("the repository check found errors")
	ErrFailed       = errors.New("restic failed")
)

// Repository is one configured repository and the files that hold its
// credentials. The files live in the protected secret directory; only
// their paths reach Restic, never their content.
type Repository struct {
	Destination    Destination
	PasswordFile   string
	SSHKeyFile     string
	KnownHostsFile string
	// S3 credentials reach Restic only through its process environment.
	S3AccessKeyID     string
	S3SecretAccessKey string
}

// Runner runs Restic.
type Runner struct {
	Binary   string
	SSH      string
	Home     string
	CacheDir string
	TempDir  string
	// AllowLoopback lets tests reach a repository server on this host.
	// Production code never sets it.
	AllowLoopback bool
	// CACertFile adds a certificate authority for an S3 test server.
	// Production code never sets it: S3 endpoints use the system roots.
	CACertFile string
	Resolve    Resolver
	// Timeout bounds a run that moves data: backup, dump, check, prune.
	// Zero means six hours.
	Timeout time.Duration
	// MetadataTimeout bounds a run that only reads or writes repository
	// metadata. Restic retries a refused request with backoff, so without
	// a bound a wrong credential would hold a job for many minutes. Zero
	// means two minutes.
	MetadataTimeout time.Duration
}

// metadata bounds a metadata operation.
func (r *Runner) metadata(ctx context.Context) (context.Context, context.CancelFunc) {
	timeout := r.MetadataTimeout
	if timeout == 0 {
		timeout = 2 * time.Minute
	}
	return context.WithTimeout(ctx, timeout)
}

// NewRunner returns a runner with the production executables. stateDir is
// the Supervisor state directory; Restic keeps its cache below it.
func NewRunner(stateDir string) *Runner {
	return &Runner{
		Binary: DefaultBinary, SSH: DefaultSSH, Home: stateDir + "/restic",
		CacheDir: stateDir + "/restic/cache", TempDir: stateDir + "/restic/tmp", Resolve: DefaultResolver,
	}
}

func (r *Runner) repositoryArgument(repo Repository) string {
	destination := repo.Destination
	switch destination.Type {
	case BackendLocal:
		return destination.Local.Path()
	case BackendSFTP:
		sftp := destination.SFTP
		path := sftp.Path
		if strings.HasPrefix(path, "/") {
			path = "/" + path
		}
		return fmt.Sprintf("sftp://%s@%s:%d/%s", sftp.User, sftp.Host, sftp.Port, path)
	case BackendS3:
		s3 := destination.S3
		location := strings.TrimSuffix(s3.Endpoint, "/") + "/" + s3.Bucket
		if s3.Prefix != "" {
			location += "/" + s3.Prefix
		}
		return "s3:" + location
	}
	return ""
}

// sftpCommand is the fixed SSH command of the SFTP backend. Every value is
// validated; the known hosts file pins the host key, and only the
// Supervisor key is offered.
func (r *Runner) sftpCommand(repo Repository) string {
	sftp := repo.Destination.SFTP
	parts := []string{
		r.SSH, "-F", "/dev/null",
		"-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "PasswordAuthentication=no",
		"-o", "StrictHostKeyChecking=yes", "-o", "UserKnownHostsFile=" + repo.KnownHostsFile,
		"-o", "GlobalKnownHostsFile=/dev/null", "-o", "ConnectTimeout=20",
		"-o", "ServerAliveInterval=30", "-o", "ServerAliveCountMax=4",
		"-i", repo.SSHKeyFile, "-p", strconv.Itoa(sftp.Port), "-l", sftp.User, sftp.Host, "-s", "sftp",
	}
	return strings.Join(parts, " ")
}

// pathSafe accepts only paths that Restic's argument splitter keeps whole.
var pathSafe = regexp.MustCompile(`^/[A-Za-z0-9._/-]+$`)

func (r *Runner) command(ctx context.Context, repo Repository, args ...string) (*exec.Cmd, error) {
	if err := repo.Destination.CheckNetwork(r.resolver(), r.AllowLoopback); err != nil {
		return nil, err
	}
	for _, path := range []string{repo.PasswordFile, r.CacheDir, r.TempDir} {
		if !pathSafe.MatchString(path) {
			return nil, fmt.Errorf("%w: an internal path is not valid", ErrFailed)
		}
	}
	full := []string{"--repo", r.repositoryArgument(repo), "--retry-lock", "2m", "--cache-dir", r.CacheDir}
	if r.CACertFile != "" {
		if !pathSafe.MatchString(r.CACertFile) {
			return nil, fmt.Errorf("%w: an internal path is not valid", ErrFailed)
		}
		full = append(full, "--cacert", r.CACertFile)
	}
	if repo.Destination.Type == BackendSFTP {
		for _, path := range []string{repo.SSHKeyFile, repo.KnownHostsFile, r.SSH} {
			if !pathSafe.MatchString(path) {
				return nil, fmt.Errorf("%w: an internal path is not valid", ErrFailed)
			}
		}
		full = append(full, "-o", "sftp.command="+r.sftpCommand(repo))
	}
	full = append(full, args...)
	cmd := exec.CommandContext(ctx, r.Binary, full...)
	cmd.Env = r.environment(repo)
	cmd.Dir = r.Home
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		// SIGINT lets Restic remove its lock before it exits.
		if cmd.Process == nil {
			return nil
		}
		return syscall.Kill(-cmd.Process.Pid, syscall.SIGINT)
	}
	cmd.WaitDelay = 30 * time.Second
	return cmd, nil
}

// environment is the complete environment of Restic. The Supervisor's own
// environment is never inherited.
func (r *Runner) environment(repo Repository) []string {
	env := []string{
		"PATH=/usr/bin:/bin", "HOME=" + r.Home, "TMPDIR=" + r.TempDir, "LC_ALL=C.UTF-8",
		"RESTIC_PASSWORD_FILE=" + repo.PasswordFile, "RESTIC_CACHE_DIR=" + r.CacheDir,
		"RESTIC_PROGRESS_FPS=0.2",
	}
	if repo.Destination.Type == BackendS3 {
		env = append(env, "AWS_ACCESS_KEY_ID="+repo.S3AccessKeyID, "AWS_SECRET_ACCESS_KEY="+repo.S3SecretAccessKey)
		if region := repo.Destination.S3.Region; region != "" {
			env = append(env, "AWS_DEFAULT_REGION="+region)
		}
	}
	return env
}

func (r *Runner) resolver() Resolver {
	if r.Resolve != nil {
		return r.Resolve
	}
	return DefaultResolver
}

func (r *Runner) prepare() error {
	for _, dir := range []string{r.Home, r.CacheDir, r.TempDir} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return err
		}
	}
	return nil
}

func (r *Runner) timeout(ctx context.Context) (context.Context, context.CancelFunc) {
	timeout := r.Timeout
	if timeout == 0 {
		timeout = 6 * time.Hour
	}
	return context.WithTimeout(ctx, timeout)
}

// run executes Restic, sends stdout to out (bounded by the caller), and
// classifies a failure from the exit code and the error stream.
//
// Standard input goes through a pipe that this function owns. When the
// source fails, Restic is interrupted before the pipe closes, so Restic
// never mistakes a failed source for the end of the input and never
// stores a truncated snapshot.
func (r *Runner) run(ctx context.Context, repo Repository, stdin io.Reader, out io.Writer, args ...string) error {
	if err := r.prepare(); err != nil {
		return err
	}
	ctx, cancel := r.timeout(ctx)
	defer cancel()
	runCtx, abort := context.WithCancel(ctx)
	defer abort()
	cmd, err := r.command(runCtx, repo, args...)
	if err != nil {
		return err
	}
	var stderr tail
	stderr.limit = 64 << 10
	cmd.Stdout = out
	cmd.Stderr = &stderr
	var sourceErr error
	var sourceFailed atomic.Bool
	var writer, reader *os.File
	copied := make(chan struct{})
	if stdin != nil {
		pipeReader, pipeWriter, err := os.Pipe()
		if err != nil {
			return err
		}
		cmd.Stdin = pipeReader
		reader, writer = pipeReader, pipeWriter
		defer reader.Close()
	}
	if err := cmd.Start(); err != nil {
		if writer != nil {
			writer.Close()
		}
		if errors.Is(err, exec.ErrNotFound) || errors.Is(err, os.ErrNotExist) {
			return ErrUnavailable
		}
		return err
	}
	if writer != nil {
		go func() {
			defer close(copied)
			_, sourceErr = io.Copy(writer, onlySource{stdin})
			var source *sourceError
			if errors.As(sourceErr, &source) {
				// Interrupt first; the pipe stays open until Restic exits.
				sourceFailed.Store(true)
				abort()
				return
			}
			writer.Close()
		}()
	} else {
		close(copied)
	}
	err = cmd.Wait()
	if writer != nil {
		// Restic has exited. Closing the read end ends a copy that is
		// still blocked on a full pipe.
		reader.Close()
		writer.Close()
	}
	<-copied
	if sourceFailed.Load() {
		return fmt.Errorf("%w: the source stream failed: %v", ErrIncomplete, sourceErr)
	}
	if err == nil {
		return nil
	}
	if ctx.Err() != nil {
		// A deadline usually means Restic kept retrying a refused or
		// unreachable request.
		if classified := classify(err, stderr.String()); !errors.Is(classified, ErrFailed) {
			return classified
		}
		return fmt.Errorf("%w: the repository did not answer in time", ErrUnreachable)
	}
	return classify(err, stderr.String())
}

// sourceError marks a read error of the caller's stream, as opposed to a
// write error on the pipe after Restic exited.
type sourceError struct{ err error }

func (e *sourceError) Error() string { return e.err.Error() }

type onlySource struct{ reader io.Reader }

func (o onlySource) Read(p []byte) (int, error) {
	n, err := o.reader.Read(p)
	if err != nil && !errors.Is(err, io.EOF) {
		return n, &sourceError{err: err}
	}
	return n, err
}

// classify maps an exit status and error output to a stable error. Restic
// 0.17 and later report the class in the exit status; 0.16 only in text.
func classify(err error, stderr string) error {
	detail := Redact(lastLine(stderr))
	code := -1
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		code = exit.ExitCode()
	}
	lower := strings.ToLower(stderr)
	switch {
	case code == 12 || strings.Contains(lower, "wrong password") || strings.Contains(lower, "no key found"):
		return fmt.Errorf("%w: %s", ErrWrongKey, detail)
	case code == 10 || strings.Contains(lower, "repository does not exist") || strings.Contains(lower, "is there a repository at the following location"):
		return fmt.Errorf("%w: %s", ErrNoRepository, detail)
	case code == 11 || strings.Contains(lower, "unable to create lock") || strings.Contains(lower, "repository is already locked"):
		return fmt.Errorf("%w: %s", ErrLocked, detail)
	case strings.Contains(lower, "host key verification failed") || strings.Contains(lower, "remote host identification has changed"):
		return fmt.Errorf("%w: %s", ErrHostKey, detail)
	case code == 3:
		return fmt.Errorf("%w: %s", ErrIncomplete, detail)
	case strings.Contains(lower, "connection refused") || strings.Contains(lower, "no such host") || strings.Contains(lower, "i/o timeout") ||
		strings.Contains(lower, "connection timed out") || strings.Contains(lower, "subprocess ssh") || strings.Contains(lower, "network is unreachable") ||
		strings.Contains(lower, "permission denied") || strings.Contains(lower, "access denied") || strings.Contains(lower, "nosuchbucket"):
		return fmt.Errorf("%w: %s", ErrUnreachable, detail)
	case strings.Contains(lower, "repository contains errors") || strings.Contains(lower, "check failed"):
		return fmt.Errorf("%w: %s", ErrCorrupt, detail)
	}
	return fmt.Errorf("%w (status %d): %s", ErrFailed, code, detail)
}

var redactions = []*regexp.Regexp{
	regexp.MustCompile(`(?i)(aws_secret_access_key|password|secret|token)\S*\s*[:=]\s*\S+`),
	regexp.MustCompile(`(?i)(https?://)[^\s/@]+@`),
}

// Redact removes credentials that error output might contain.
func Redact(text string) string {
	for _, pattern := range redactions {
		text = pattern.ReplaceAllString(text, "${1}[redacted]")
	}
	if len(text) > 500 {
		text = text[:500]
	}
	return text
}

func lastLine(text string) string {
	lines := strings.Split(strings.TrimSpace(text), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		if line := strings.TrimSpace(lines[i]); line != "" {
			return line
		}
	}
	return ""
}

type tail struct {
	limit int
	data  []byte
}

func (t *tail) Write(p []byte) (int, error) {
	t.data = append(t.data, p...)
	if over := len(t.data) - t.limit; over > 0 {
		t.data = t.data[over:]
	}
	return len(p), nil
}

func (t *tail) String() string { return string(t.data) }

type limitedBuffer struct {
	bytes.Buffer
	limit int
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if b.Len()+len(p) > b.limit {
		return 0, fmt.Errorf("%w: output exceeds %d bytes", ErrFailed, b.limit)
	}
	return b.Buffer.Write(p)
}

// Version returns the installed Restic version and refuses one older than
// MinimumVersion.
func (r *Runner) Version(ctx context.Context) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, r.Binary, "version")
	cmd.Env = []string{"PATH=/usr/bin:/bin", "LC_ALL=C.UTF-8"}
	out, err := cmd.Output()
	if err != nil {
		return "", ErrUnavailable
	}
	fields := strings.Fields(string(out))
	if len(fields) < 2 || fields[0] != "restic" {
		return "", ErrUnavailable
	}
	version := fields[1]
	if !semver.IsValid("v"+version) || semver.Compare("v"+version, "v"+MinimumVersion) < 0 {
		return version, fmt.Errorf("%w: restic %s is older than %s", ErrUnavailable, version, MinimumVersion)
	}
	return version, nil
}

// RepositoryID returns the identity of an existing repository. It proves
// that the location holds a repository and that the password opens it.
func (r *Runner) RepositoryID(ctx context.Context, repo Repository) (string, error) {
	ctx, cancel := r.metadata(ctx)
	defer cancel()
	var out limitedBuffer
	out.limit = 64 << 10
	if err := r.run(ctx, repo, nil, &out, "cat", "config", "--no-lock"); err != nil {
		return "", err
	}
	var config struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(out.Bytes(), &config); err != nil || config.ID == "" {
		return "", fmt.Errorf("%w: the repository configuration is not readable", ErrFailed)
	}
	return config.ID, nil
}

// Init creates a repository and returns its identity.
func (r *Runner) Init(ctx context.Context, repo Repository) (string, error) {
	ctx, cancel := r.metadata(ctx)
	defer cancel()
	var out limitedBuffer
	out.limit = 64 << 10
	if err := r.run(ctx, repo, nil, &out, "init", "--json"); err != nil {
		return "", err
	}
	for _, line := range bytes.Split(out.Bytes(), []byte("\n")) {
		var message struct {
			Type string `json:"message_type"`
			ID   string `json:"id"`
		}
		if json.Unmarshal(line, &message) == nil && message.Type == "initialized" && message.ID != "" {
			return message.ID, nil
		}
	}
	return r.RepositoryID(ctx, repo)
}

// BackupStatus is Restic's own progress of a backup.
type BackupStatus struct {
	PercentDone float64 `json:"percent_done"`
	BytesDone   int64   `json:"bytes_done"`
}

// Summary is the final report of a backup.
type Summary struct {
	SnapshotID          string `json:"snapshot_id"`
	TotalBytesProcessed int64  `json:"total_bytes_processed"`
	DataAdded           int64  `json:"data_added"`
	FilesNew            int    `json:"files_new"`
	FilesChanged        int    `json:"files_changed"`
	FilesUnmodified     int    `json:"files_unmodified"`
}

var tagPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9:._-]{0,80}$`)

// Backup stores stdin as one file named name in a new snapshot. A run that
// does not end with a summary and a snapshot ID is a failure, so a partial
// upload is never reported as a backup.
func (r *Runner) Backup(ctx context.Context, repo Repository, stdin io.Reader, name, host string, tags []string, progress func(BackupStatus)) (Summary, error) {
	if !regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$`).MatchString(name) {
		return Summary{}, fmt.Errorf("%w: file name", ErrInvalid)
	}
	if !tagPattern.MatchString(host) {
		return Summary{}, fmt.Errorf("%w: host", ErrInvalid)
	}
	args := []string{"backup", "--json", "--stdin", "--stdin-filename", name, "--host", host}
	for _, tag := range tags {
		if !tagPattern.MatchString(tag) {
			return Summary{}, fmt.Errorf("%w: tag %q", ErrInvalid, tag)
		}
		args = append(args, "--tag", tag)
	}
	reader, writer := io.Pipe()
	var summary *Summary
	var parseErr error
	done := make(chan struct{})
	go func() {
		defer close(done)
		scanner := bufio.NewScanner(reader)
		scanner.Buffer(make([]byte, 64<<10), 1<<20)
		for scanner.Scan() {
			var message struct {
				Type string `json:"message_type"`
				BackupStatus
				Summary
			}
			if json.Unmarshal(scanner.Bytes(), &message) != nil {
				continue
			}
			switch message.Type {
			case "status":
				if progress != nil {
					progress(message.BackupStatus)
				}
			case "summary":
				value := message.Summary
				summary = &value
			}
		}
		parseErr = scanner.Err()
		_, _ = io.Copy(io.Discard, reader)
	}()
	err := r.run(ctx, repo, stdin, writer, args...)
	writer.Close()
	<-done
	if err != nil {
		return Summary{}, err
	}
	if parseErr != nil || summary == nil || summary.SnapshotID == "" {
		return Summary{}, fmt.Errorf("%w: restic reported no snapshot", ErrIncomplete)
	}
	return *summary, nil
}

// Snapshot is one snapshot of the repository.
type Snapshot struct {
	ID       string    `json:"id"`
	ShortID  string    `json:"short_id"`
	Time     time.Time `json:"time"`
	Hostname string    `json:"hostname"`
	Paths    []string  `json:"paths"`
	Tags     []string  `json:"tags"`
	Summary  *Summary  `json:"summary,omitempty"`
}

// Snapshots lists the snapshots of host, or of every host when host is
// empty, that carry every tag.
func (r *Runner) Snapshots(ctx context.Context, repo Repository, host string, tags []string) ([]Snapshot, error) {
	ctx, cancel := r.metadata(ctx)
	defer cancel()
	// An empty host lists every host: a replacement host looks for the
	// installations a repository holds.
	if host != "" && !tagPattern.MatchString(host) {
		return nil, fmt.Errorf("%w: host", ErrInvalid)
	}
	for _, tag := range tags {
		if !tagPattern.MatchString(tag) {
			return nil, fmt.Errorf("%w: tag %q", ErrInvalid, tag)
		}
	}
	var out limitedBuffer
	out.limit = 16 << 20
	args := []string{"snapshots", "--json", "--no-lock"}
	if host != "" {
		args = append(args, "--host", host)
	}
	if len(tags) > 0 {
		args = append(args, "--tag", strings.Join(tags, ","))
	}
	if err := r.run(ctx, repo, nil, &out, args...); err != nil {
		return nil, err
	}
	var snapshots []Snapshot
	if err := json.Unmarshal(out.Bytes(), &snapshots); err != nil {
		return nil, fmt.Errorf("%w: the snapshot list is not readable", ErrFailed)
	}
	return snapshots, nil
}

// Check verifies the repository structure. With readData it also reads
// and verifies every data blob, which downloads the whole repository.
func (r *Runner) Check(ctx context.Context, repo Repository, readData bool) error {
	args := []string{"check"}
	if readData {
		args = append(args, "--read-data")
	}
	var out tail
	out.limit = 64 << 10
	if err := r.run(ctx, repo, nil, &out, args...); err != nil {
		if errors.Is(err, ErrFailed) && strings.Contains(strings.ToLower(out.String()), "error") {
			return fmt.Errorf("%w: %s", ErrCorrupt, Redact(lastLine(out.String())))
		}
		return err
	}
	return nil
}

var snapshotPattern = regexp.MustCompile(`^[0-9a-f]{8,64}$`)

// ValidSnapshotID reports whether id is a Restic snapshot ID.
func ValidSnapshotID(id string) bool { return snapshotPattern.MatchString(id) }

// Dump writes the file name of a snapshot to w.
func (r *Runner) Dump(ctx context.Context, repo Repository, snapshot, name string, w io.Writer) error {
	if !ValidSnapshotID(snapshot) {
		return fmt.Errorf("%w: snapshot", ErrInvalid)
	}
	if !regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$`).MatchString(name) {
		return fmt.Errorf("%w: file name", ErrInvalid)
	}
	return r.run(ctx, repo, nil, w, "dump", snapshot, "/"+name)
}

// Retention keeps snapshots by age.
type Retention struct {
	KeepDaily   int `json:"keepDaily"`
	KeepWeekly  int `json:"keepWeekly"`
	KeepMonthly int `json:"keepMonthly"`
}

// Validate checks the retention bounds.
func (r Retention) Validate() error {
	for _, value := range []int{r.KeepDaily, r.KeepWeekly, r.KeepMonthly} {
		if value < 0 || value > 1000 {
			return fmt.Errorf("%w: retention values must be between 0 and 1000", ErrInvalid)
		}
	}
	if r.KeepDaily+r.KeepWeekly+r.KeepMonthly == 0 {
		return fmt.Errorf("%w: retention must keep at least one snapshot", ErrInvalid)
	}
	return nil
}

// Forget removes the snapshots of host with tag that the retention does
// not keep. Snapshots with keepTag are always kept, and snapshots of any
// other host or tag are never selected, so a repository shared with other
// software keeps its data. It returns the number of removed snapshots.
func (r *Runner) Forget(ctx context.Context, repo Repository, host, tag, keepTag string, retention Retention) (int, error) {
	if err := retention.Validate(); err != nil {
		return 0, err
	}
	for _, value := range []string{host, tag, keepTag} {
		if !tagPattern.MatchString(value) {
			return 0, fmt.Errorf("%w: %q", ErrInvalid, value)
		}
	}
	var out limitedBuffer
	out.limit = 16 << 20
	args := []string{"forget", "--json", "--host", host, "--tag", tag, "--keep-tag", keepTag, "--group-by", "host,tags",
		"--keep-daily", strconv.Itoa(retention.KeepDaily), "--keep-weekly", strconv.Itoa(retention.KeepWeekly), "--keep-monthly", strconv.Itoa(retention.KeepMonthly)}
	if err := r.run(ctx, repo, nil, &out, args...); err != nil {
		return 0, err
	}
	var groups []struct {
		Remove []Snapshot `json:"remove"`
	}
	if err := json.Unmarshal(out.Bytes(), &groups); err != nil {
		return 0, fmt.Errorf("%w: the retention result is not readable", ErrFailed)
	}
	removed := 0
	for _, group := range groups {
		removed += len(group.Remove)
	}
	return removed, nil
}

// Prune removes data that no snapshot references.
func (r *Runner) Prune(ctx context.Context, repo Repository) error {
	var out tail
	out.limit = 64 << 10
	return r.run(ctx, repo, nil, &out, "prune")
}

// Unlock removes stale locks only. Restic decides which locks are stale:
// a lock of a live process is never removed.
func (r *Runner) Unlock(ctx context.Context, repo Repository) error {
	ctx, cancel := r.metadata(ctx)
	defer cancel()
	var out tail
	out.limit = 64 << 10
	return r.run(ctx, repo, nil, &out, "unlock")
}
