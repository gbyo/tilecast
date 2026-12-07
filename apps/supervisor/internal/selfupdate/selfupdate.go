// Package selfupdate updates the Supervisor's own Debian package. The
// Supervisor cannot replace itself safely: dpkg and the package scripts
// restart it. So the Supervisor only prepares a request: it resolves the
// package from the signed release inventory, downloads it with a bounded
// size, verifies its digest and control fields, keeps the package it can
// roll back to, and writes a root-only request. A separate oneshot unit,
// tilecast-supervisor-update.service, runs Execute. It installs exactly the
// requested file with dpkg, waits for the new Supervisor to answer, and
// reinstalls the previous package when the new one fails.
//
// The executor takes no argument. Nothing on a socket names a file, a
// package, a URL, a command, or a unit.
package selfupdate

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
)

// PackageName is the Debian package of the Supervisor.
const PackageName = "tilecast-supervisor"

// UnitName is the executor unit. It is fixed in code.
const UnitName = "tilecast-supervisor-update.service"

// Files below the package directory.
const (
	RequestFile = "self-update.json"
	ResultFile  = "self-update-result.json"
	lockFile    = ".lock"
)

// MaxPackageBytes caps a package download.
const MaxPackageBytes = 256 << 20

// Package is one verified package file.
type Package struct {
	Version       string `json:"version"`
	DebianVersion string `json:"debianVersion"`
	Architecture  string `json:"architecture"`
	File          string `json:"file"`
	SHA256        string `json:"sha256"`
	SizeBytes     int64  `json:"sizeBytes"`
}

// Request is the root-only update request.
type Request struct {
	ID        string    `json:"id"`
	JobID     string    `json:"jobId"`
	Candidate Package   `json:"candidate"`
	Previous  Package   `json:"previous"`
	Protocol  int       `json:"protocol"`
	CreatedAt time.Time `json:"createdAt"`
	// Phase is written by the executor before each step.
	Phase string `json:"phase,omitempty"`
}

// Result is the outcome the executor writes for the next Supervisor.
type Result struct {
	ID         string    `json:"id"`
	JobID      string    `json:"jobId"`
	From       string    `json:"from"`
	To         string    `json:"to"`
	Result     string    `json:"result"`
	Code       string    `json:"code,omitempty"`
	Message    string    `json:"message,omitempty"`
	FinishedAt time.Time `json:"finishedAt"`
}

// Results.
const (
	ResultSucceeded      = "succeeded"
	ResultRolledBack     = "rolled-back"
	ResultRollbackFailed = "rollback-failed"
)

var (
	fileNamePattern = regexp.MustCompile(`^tilecast-supervisor_[0-9][0-9A-Za-z.~+-]{0,40}_(amd64|arm64)\.deb$`)
	shaPattern      = regexp.MustCompile(`^[0-9a-f]{64}$`)
	versionPattern  = regexp.MustCompile(`^(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})(-beta\.[1-9][0-9]{0,3})?$`)
)

// DebianVersion maps a release version to the package version: a beta
// uses a tilde, so it sorts before its stable release.
func DebianVersion(version string) string { return strings.Replace(version, "-beta.", "~beta.", 1) }

// Architecture maps an image platform to a Debian architecture.
func Architecture(platform string) (string, error) {
	switch platform {
	case "linux/amd64":
		return "amd64", nil
	case "linux/arm64":
		return "arm64", nil
	}
	return "", fmt.Errorf("platform %q has no package", platform)
}

// FileName is the retained file name of a package.
func FileName(version, architecture string) string {
	return fmt.Sprintf("%s_%s_%s.deb", PackageName, DebianVersion(version), architecture)
}

// Validate checks a package description.
func (p Package) Validate() error {
	if !versionPattern.MatchString(p.Version) || p.DebianVersion != DebianVersion(p.Version) {
		return errors.New("the package version is not valid")
	}
	if p.Architecture != "amd64" && p.Architecture != "arm64" {
		return errors.New("the package architecture is not valid")
	}
	if !fileNamePattern.MatchString(p.File) || p.File != FileName(p.Version, p.Architecture) {
		return errors.New("the package file name is not valid")
	}
	if !shaPattern.MatchString(p.SHA256) || p.SizeBytes < 1 || p.SizeBytes > MaxPackageBytes {
		return errors.New("the package digest or size is not valid")
	}
	return nil
}

// Dir is the root-only package directory.
type Dir string

// Path returns the path of a file below the directory.
func (d Dir) Path(name string) string { return filepath.Join(string(d), name) }

// Ensure creates the directory with mode 0700.
func (d Dir) Ensure() error {
	if err := os.MkdirAll(string(d), 0o700); err != nil {
		return err
	}
	info, err := os.Lstat(string(d))
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode().Perm()&0o077 != 0 {
		return fmt.Errorf("%s must be a directory that only root can open", d)
	}
	return nil
}

func (d Dir) readJSON(name string, value any) error {
	file, err := os.OpenFile(d.Path(name), os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return err
	}
	defer file.Close()
	return json.NewDecoder(io.LimitReader(file, 64<<10)).Decode(value)
}

func (d Dir) writeJSON(name string, value any) error {
	raw, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	partial := d.Path(name + ".partial")
	file, err := os.OpenFile(partial, os.O_CREATE|os.O_WRONLY|os.O_TRUNC|syscall.O_NOFOLLOW, 0o600)
	if err != nil {
		return err
	}
	if _, err = file.Write(raw); err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		os.Remove(partial)
		return err
	}
	if err := os.Rename(partial, d.Path(name)); err != nil {
		return err
	}
	if dir, err := os.Open(string(d)); err == nil {
		_ = dir.Sync()
		dir.Close()
	}
	return nil
}

// ReadRequest returns the pending request, or nil.
func (d Dir) ReadRequest() (*Request, error) {
	var request Request
	err := d.readJSON(RequestFile, &request)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if err := request.Candidate.Validate(); err != nil {
		return nil, fmt.Errorf("candidate: %w", err)
	}
	if err := request.Previous.Validate(); err != nil {
		return nil, fmt.Errorf("previous: %w", err)
	}
	if request.Candidate.Architecture != request.Previous.Architecture {
		return nil, errors.New("the packages have different architectures")
	}
	return &request, nil
}

// WriteRequest stores a request.
func (d Dir) WriteRequest(request Request) error { return d.writeJSON(RequestFile, request) }

// RemoveRequest removes the request.
func (d Dir) RemoveRequest() error {
	err := os.Remove(d.Path(RequestFile))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

// ReadResult returns the stored result, or nil.
func (d Dir) ReadResult() (*Result, error) {
	var result Result
	err := d.readJSON(ResultFile, &result)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	return &result, err
}

// WriteResult stores a result.
func (d Dir) WriteResult(result Result) error { return d.writeJSON(ResultFile, result) }

// RemoveResult removes the result after the Supervisor imported it.
func (d Dir) RemoveResult() error {
	err := os.Remove(d.Path(ResultFile))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

// Verify checks the digest and size of a retained package file.
func (d Dir) Verify(p Package) error {
	if err := p.Validate(); err != nil {
		return err
	}
	file, err := os.OpenFile(d.Path(p.File), os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() != p.SizeBytes {
		return fmt.Errorf("%s does not have the expected size", p.File)
	}
	hash := sha256.New()
	if _, err := io.Copy(hash, file); err != nil {
		return err
	}
	if hex.EncodeToString(hash.Sum(nil)) != p.SHA256 {
		return fmt.Errorf("%s does not match its signed digest", p.File)
	}
	return nil
}

// Download fetches a package from an https URL of the signed inventory
// into the directory. It reads at most the signed size, refuses a
// redirect away from https, and keeps the file only when its digest
// matches.
func (d Dir) Download(ctx context.Context, client *http.Client, rawURL string, p Package) error {
	if err := p.Validate(); err != nil {
		return err
	}
	if parsed, err := url.Parse(rawURL); err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil {
		return errors.New("the package URL must be https")
	}
	if err := d.Verify(p); err == nil {
		return nil
	}
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Minute}
	}
	checked := *client
	checked.CheckRedirect = func(request *http.Request, via []*http.Request) error {
		if len(via) >= 5 || request.URL.Scheme != "https" {
			return errors.New("the package download redirected away from https")
		}
		return nil
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return err
	}
	request.Header.Set("User-Agent", "tilecast-supervisor")
	response, err := checked.Do(request)
	if err != nil {
		return fmt.Errorf("download the package: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("download the package: HTTP %d", response.StatusCode)
	}
	if response.ContentLength > 0 && response.ContentLength != p.SizeBytes {
		return errors.New("the package does not have its signed size")
	}
	partial := d.Path(p.File + ".partial")
	file, err := os.OpenFile(partial, os.O_CREATE|os.O_WRONLY|os.O_TRUNC|syscall.O_NOFOLLOW, 0o600)
	if err != nil {
		return err
	}
	hash := sha256.New()
	written, err := io.Copy(io.MultiWriter(file, hash), io.LimitReader(response.Body, p.SizeBytes+1))
	if err == nil && written != p.SizeBytes {
		err = errors.New("the package does not have its signed size")
	}
	if err == nil && hex.EncodeToString(hash.Sum(nil)) != p.SHA256 {
		err = errors.New("the package does not match its signed digest")
	}
	if err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		os.Remove(partial)
		return err
	}
	return os.Rename(partial, d.Path(p.File))
}

// Prune keeps only the named package files.
func (d Dir) Prune(keep ...string) {
	entries, err := os.ReadDir(string(d))
	if err != nil {
		return
	}
	for _, entry := range entries {
		name := entry.Name()
		if !fileNamePattern.MatchString(name) {
			continue
		}
		retained := false
		for _, kept := range keep {
			if name == kept {
				retained = true
			}
		}
		if !retained {
			os.Remove(d.Path(name))
		}
	}
}
