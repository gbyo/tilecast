// Package restic runs the Restic backup program for Tilecast Managed
// off-site copies. Restic encrypts, deduplicates, verifies, and stores the
// archives that the Tilecast Server backup engine creates. The Supervisor
// never backs up live database files.
//
// Every invocation is built here from typed values: a fixed executable, a
// fixed set of subcommands and flags, an allowlisted backend, credential
// files, and a minimal environment. Nothing from a request becomes an
// argument, an option, an environment variable, or an executable path
// without validation against a closed grammar.
package restic

import (
	"errors"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"golang.org/x/crypto/ssh"
)

// Backend types. Other Restic backends, in particular rclone and the
// REST server, are not offered: rclone runs an external program, and each
// backend needs its own security review and tests.
const (
	BackendLocal = "local"
	BackendSFTP  = "sftp"
	BackendS3    = "s3"
)

// ErrInvalid wraps every destination validation failure.
var ErrInvalid = errors.New("invalid backup destination")

// Destination is the non-secret configuration of a repository.
type Destination struct {
	Type  string `json:"type"`
	Local *Local `json:"local,omitempty"`
	SFTP  *SFTP  `json:"sftp,omitempty"`
	S3    *S3    `json:"s3,omitempty"`
}

// Local is a repository below a host directory that a local administrator
// approved with tilecast-admin. Studio chooses only the approved root and
// a directory name.
type Local struct {
	Root      string `json:"root"`
	Directory string `json:"directory"`
}

// SFTP is a repository on an SSH server. The Supervisor authenticates with
// its own key pair, and only to a host key that the Owner confirmed.
type SFTP struct {
	Host string `json:"host"`
	Port int    `json:"port"`
	User string `json:"user"`
	Path string `json:"path"`
	// HostKey is the confirmed public host key in authorized_keys format.
	HostKey string `json:"hostKey"`
}

// S3 is a repository in an S3-compatible bucket.
type S3 struct {
	// Endpoint is the service origin, for example https://s3.example.com.
	Endpoint string `json:"endpoint"`
	Bucket   string `json:"bucket"`
	Prefix   string `json:"prefix,omitempty"`
	Region   string `json:"region,omitempty"`
}

var (
	directoryPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`)
	hostnamePattern  = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)
	userPattern      = regexp.MustCompile(`^[a-z_][a-z0-9_.-]{0,31}$`)
	pathPattern      = regexp.MustCompile(`^/?[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$`)
	bucketPattern    = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$`)
	regionPattern    = regexp.MustCompile(`^[a-z0-9-]{1,32}$`)
)

// Validate checks the destination without touching the network. roots are
// the approved local roots.
func (d Destination) Validate(roots []string) error {
	set := 0
	for _, present := range []bool{d.Local != nil, d.SFTP != nil, d.S3 != nil} {
		if present {
			set++
		}
	}
	if set != 1 {
		return fmt.Errorf("%w: exactly one backend must be configured", ErrInvalid)
	}
	switch d.Type {
	case BackendLocal:
		if d.Local == nil {
			return fmt.Errorf("%w: local settings are missing", ErrInvalid)
		}
		return d.Local.validate(roots)
	case BackendSFTP:
		if d.SFTP == nil {
			return fmt.Errorf("%w: SFTP settings are missing", ErrInvalid)
		}
		return d.SFTP.validate()
	case BackendS3:
		if d.S3 == nil {
			return fmt.Errorf("%w: S3 settings are missing", ErrInvalid)
		}
		return d.S3.validate()
	default:
		return fmt.Errorf("%w: type must be local, sftp, or s3", ErrInvalid)
	}
}

func (l Local) validate(roots []string) error {
	if !slicesContains(roots, l.Root) {
		return fmt.Errorf("%w: %q is not an approved backup root. Approve it on the host with tilecast-admin backup approve-root", ErrInvalid, l.Root)
	}
	if !directoryPattern.MatchString(l.Directory) {
		return fmt.Errorf("%w: the directory name must be lowercase letters, digits, and hyphens", ErrInvalid)
	}
	return nil
}

// Path is the repository directory.
func (l Local) Path() string { return filepath.Join(l.Root, l.Directory) }

func (s SFTP) validate() error {
	if err := validHost(s.Host); err != nil {
		return err
	}
	if s.Port < 1 || s.Port > 65535 {
		return fmt.Errorf("%w: the SSH port must be between 1 and 65535", ErrInvalid)
	}
	if !userPattern.MatchString(s.User) {
		return fmt.Errorf("%w: the SSH user name is not valid", ErrInvalid)
	}
	if err := validRepositoryPath(s.Path); err != nil {
		return err
	}
	if _, _, _, _, err := ssh.ParseAuthorizedKey([]byte(s.HostKey)); err != nil {
		return fmt.Errorf("%w: the host key is not a public SSH key", ErrInvalid)
	}
	return nil
}

// KnownHosts returns the known_hosts line that pins the host key.
func (s SFTP) KnownHosts() (string, error) {
	key, _, _, _, err := ssh.ParseAuthorizedKey([]byte(s.HostKey))
	if err != nil {
		return "", err
	}
	host := s.Host
	if s.Port != 22 {
		host = "[" + s.Host + "]:" + strconv.Itoa(s.Port)
	}
	return host + " " + strings.TrimSpace(string(ssh.MarshalAuthorizedKey(key))) + "\n", nil
}

// Fingerprint is the SHA256 fingerprint of the confirmed host key.
func (s SFTP) Fingerprint() string {
	key, _, _, _, err := ssh.ParseAuthorizedKey([]byte(s.HostKey))
	if err != nil {
		return ""
	}
	return ssh.FingerprintSHA256(key)
}

func (s S3) validate() error {
	endpoint, err := url.Parse(s.Endpoint)
	if err != nil || endpoint.Scheme != "https" || endpoint.User != nil || (endpoint.Path != "" && endpoint.Path != "/") || endpoint.RawQuery != "" || endpoint.Fragment != "" {
		return fmt.Errorf("%w: the S3 endpoint must be an https origin such as https://s3.example.com", ErrInvalid)
	}
	if err := validHost(endpoint.Hostname()); err != nil {
		return err
	}
	if port := endpoint.Port(); port != "" {
		if value, err := strconv.Atoi(port); err != nil || value < 1 || value > 65535 {
			return fmt.Errorf("%w: the S3 endpoint port is not valid", ErrInvalid)
		}
	}
	if !bucketPattern.MatchString(s.Bucket) || strings.Contains(s.Bucket, "..") {
		return fmt.Errorf("%w: the bucket name is not valid", ErrInvalid)
	}
	if s.Prefix != "" {
		if err := validRepositoryPath(s.Prefix); err != nil {
			return err
		}
		if strings.HasPrefix(s.Prefix, "/") {
			return fmt.Errorf("%w: the S3 prefix must be relative", ErrInvalid)
		}
	}
	if s.Region != "" && !regionPattern.MatchString(s.Region) {
		return fmt.Errorf("%w: the region is not valid", ErrInvalid)
	}
	return nil
}

func validHost(host string) error {
	if address, err := netip.ParseAddr(host); err == nil {
		return checkAddress(address, false)
	}
	if len(host) > 253 || !hostnamePattern.MatchString(host) || !strings.Contains(host, ".") && host != "localhost" {
		return fmt.Errorf("%w: %q is not a host name or IP address", ErrInvalid, host)
	}
	if host == "localhost" {
		return fmt.Errorf("%w: a backup destination cannot be this host", ErrInvalid)
	}
	return nil
}

func validRepositoryPath(path string) error {
	if len(path) > 200 || !pathPattern.MatchString(path) {
		return fmt.Errorf("%w: the path may contain only letters, digits, '.', '_', '-', and '/'", ErrInvalid)
	}
	for _, segment := range strings.Split(strings.TrimPrefix(path, "/"), "/") {
		if segment == "." || segment == ".." {
			return fmt.Errorf("%w: the path must not contain . or ..", ErrInvalid)
		}
	}
	return nil
}

// checkAddress refuses addresses that would turn a backup destination
// into a way to reach this host or its privileged neighbors: loopback,
// link-local (which includes cloud metadata services), multicast, and
// unspecified addresses. Private networks are allowed, because a backup
// server on the local network is a normal destination.
func checkAddress(address netip.Addr, allowLoopback bool) error {
	address = address.Unmap()
	switch {
	case address.IsLoopback() && !allowLoopback:
		return fmt.Errorf("%w: a backup destination cannot be this host", ErrInvalid)
	case address.IsLinkLocalUnicast(), address.IsLinkLocalMulticast(), address.IsMulticast(), address.IsUnspecified(), address.IsInterfaceLocalMulticast():
		return fmt.Errorf("%w: %s is a link-local, multicast, or unspecified address", ErrInvalid, address)
	}
	return nil
}

// Resolver looks up host addresses. Tests replace it.
type Resolver func(host string) ([]netip.Addr, error)

// DefaultResolver uses the host resolver.
func DefaultResolver(host string) ([]netip.Addr, error) {
	if address, err := netip.ParseAddr(host); err == nil {
		return []netip.Addr{address}, nil
	}
	addresses, err := net.LookupHost(host)
	if err != nil {
		return nil, err
	}
	var out []netip.Addr
	for _, raw := range addresses {
		if address, err := netip.ParseAddr(raw); err == nil {
			out = append(out, address)
		}
	}
	return out, nil
}

// CheckNetwork resolves the remote host of a destination and refuses it
// when any address is not allowed. It runs before each operation. A name
// that changes its addresses between this check and Restic's own lookup
// is a residual risk; the SFTP host key pins the server, and TLS pins the
// S3 endpoint name.
func (d Destination) CheckNetwork(resolve Resolver, allowLoopback bool) error {
	var host string
	switch d.Type {
	case BackendSFTP:
		host = d.SFTP.Host
	case BackendS3:
		parsed, err := url.Parse(d.S3.Endpoint)
		if err != nil {
			return fmt.Errorf("%w: endpoint", ErrInvalid)
		}
		host = parsed.Hostname()
	default:
		return nil
	}
	addresses, err := resolve(host)
	if err != nil || len(addresses) == 0 {
		return fmt.Errorf("%w: %s did not resolve", ErrUnreachable, host)
	}
	for _, address := range addresses {
		if err := checkAddress(address, allowLoopback); err != nil {
			return err
		}
	}
	return nil
}

func slicesContains(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

// forbiddenRoots may never hold a local repository, nor any directory
// below them.
var forbiddenRoots = []string{"/etc", "/usr", "/bin", "/sbin", "/lib", "/lib64", "/boot", "/dev", "/proc", "/sys", "/run", "/var/lib/tilecast", "/var/lib/docker", "/var/lib/containerd", "/root", "/tmp", "/var/tmp"}

// CheckRoot refuses a local root that is not a clean absolute directory
// path, the file system root, or a system location.
func CheckRoot(root string) error {
	if !filepath.IsAbs(root) || filepath.Clean(root) != root || root == "/" {
		return fmt.Errorf("%w: %q must be a clean absolute directory path", ErrInvalid, root)
	}
	for _, forbidden := range forbiddenRoots {
		if root == forbidden || strings.HasPrefix(root, forbidden+"/") {
			return fmt.Errorf("%w: %q is a system location", ErrInvalid, root)
		}
	}
	if strings.ContainsAny(root, " \t\n\"'$`\\") {
		return fmt.Errorf("%w: %q contains a character that is not allowed", ErrInvalid, root)
	}
	return nil
}
