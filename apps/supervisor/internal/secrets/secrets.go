// Package secrets keeps the installation secrets that Tilecast Managed
// generates on the host. Each secret is one regular file in a protected
// directory. The Supervisor reads a secret only to hand it to the service
// that needs it. A secret never enters the job database, a log, an API
// response, or a rendered Compose file on disk.
package secrets

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"regexp"
	"syscall"
)

// Names of the secrets that Managed generates. A name is also the file name.
const (
	PostgresPassword       = "postgres_password"
	PresentationNetworkKey = "presentation_network_key"
	// SetupCode is the hash document of the one-time setup code. The
	// setup code is replaced only on an explicit request from a local
	// administrator.
	SetupCode = "setup_code"
	// ServerCredential authenticates Tilecast Server on the Server socket.
	// It is a random token; only the Supervisor and the Server have it.
	ServerCredential = "server_credential"
	// SMTPPassword is the mail relay password that an Owner entered in
	// Studio. It exists only when one is configured.
	SMTPPassword = "smtp_password"
	// SettingsRollback is a root-only recovery record. Never mount it into a container.
	SettingsRollback = "settings_rollback"
	// TunnelToken is the Cloudflare Tunnel connector token an Owner pasted
	// in Studio. It exists only while Cloudflare Tunnel is in use.
	TunnelToken = "tunnel_token"
	// NetworkTransaction is the root-only record of a network change that
	// is not committed: the previous generation and, when the change
	// replaces it, the previous tunnel token. Never mount it.
	NetworkTransaction = "network_transaction"
	// ResticPassword opens the off-site backup repository. The Owner keeps
	// a copy outside the installation; it is never written into the
	// repository it opens.
	ResticPassword = "restic_password"
	// ResticSSHKey is the private key the Supervisor uses for an SFTP
	// repository. Only its public key is ever shown.
	ResticSSHKey = "restic_ssh_key"
	// ResticKnownHosts pins the confirmed host key of an SFTP repository.
	ResticKnownHosts = "restic_known_hosts"
	// ResticS3 holds the access key of an S3 repository as JSON.
	ResticS3 = "restic_s3"
	// OffsiteRollback is the root-only recovery record of an off-site
	// destination change: the previous repository credentials. It exists
	// until the change commits or rolls back. Never mount it.
	OffsiteRollback = "offsite_rollback"
	// AdoptionVault is the root-only rollback payload of an adoption: the
	// original container configuration and credentials of the Tilecast
	// Container installation. It exists until the adoption commits or
	// rolls back. Never mount it.
	AdoptionVault = "adoption_vault"
	// RecoveryVault is the root-only rollback payload of an installation
	// restore: the Presentation Network key it replaces. Never mount it.
	RecoveryVault = "recovery_vault"
)

// maxSecretBytes caps a secret file. Every Managed secret is a short token.
const maxSecretBytes = 64 << 10

var namePattern = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)

var (
	// ErrUnsafeDirectory answers a secret directory that another account can
	// change, or that is a symbolic link.
	ErrUnsafeDirectory = errors.New("secret directory is not protected")
	// ErrUnsafeFile answers a secret that is not a private regular file.
	ErrUnsafeFile = errors.New("secret file is not a private regular file")
	// ErrNotFound answers a secret that does not exist.
	ErrNotFound = errors.New("secret does not exist")
)

// Store is a directory of secret files. All access goes through an os.Root,
// so a symbolic link inside the directory cannot redirect a read or a write
// to a path outside it.
type Store struct {
	root *os.Root
}

// Open opens an existing secret directory after it checks that only its
// owner can change it. When the process runs as root, the directory must
// also belong to root.
func Open(dir string) (*Store, error) {
	info, err := os.Lstat(dir)
	if err != nil {
		return nil, fmt.Errorf("inspect secret directory: %w", err)
	}
	if !info.IsDir() || info.Mode()&fs.ModeSymlink != 0 {
		return nil, fmt.Errorf("%w: %s is not a directory", ErrUnsafeDirectory, dir)
	}
	if info.Mode().Perm()&0o077 != 0 {
		return nil, fmt.Errorf("%w: %s has mode %04o, want 0700", ErrUnsafeDirectory, dir, info.Mode().Perm())
	}
	if err := checkOwner(info); err != nil {
		return nil, fmt.Errorf("%w: %s: %v", ErrUnsafeDirectory, dir, err)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, fmt.Errorf("open secret directory: %w", err)
	}
	return &Store{root: root}, nil
}

// Create makes the secret directory with mode 0700 when it is absent, then
// opens it.
func Create(dir string) (*Store, error) {
	if err := os.Mkdir(dir, 0o700); err != nil && !errors.Is(err, fs.ErrExist) {
		return nil, fmt.Errorf("create secret directory: %w", err)
	}
	return Open(dir)
}

// Close releases the directory handle.
func (s *Store) Close() error { return s.root.Close() }

// Ensure creates the named secret with a new random token when it does not
// exist. It never replaces an existing secret: a Presentation Network key or
// a database password that changes silently makes existing data unreadable.
// The result reports whether this call created the secret.
func (s *Store) Ensure(name string, randomBytes int) (bool, error) {
	if err := validName(name); err != nil {
		return false, err
	}
	if _, err := s.Read(name); err == nil {
		return false, s.syncDir()
	} else if !errors.Is(err, ErrNotFound) {
		return false, err
	}
	if randomBytes < 16 || randomBytes > 1024 {
		return false, fmt.Errorf("secret %s: invalid length %d", name, randomBytes)
	}
	value, err := NewToken(randomBytes)
	if err != nil {
		return false, fmt.Errorf("generate secret %s: %w", name, err)
	}
	return s.writeNew(name, value)
}

// NewToken returns randomBytes of cryptographic randomness as lowercase
// hexadecimal.
func NewToken(randomBytes int) ([]byte, error) {
	raw := make([]byte, randomBytes)
	if _, err := rand.Read(raw); err != nil {
		return nil, err
	}
	return []byte(hex.EncodeToString(raw)), nil
}

// Read returns the content of a secret after it checks the file.
func (s *Store) Read(name string) ([]byte, error) {
	if err := validName(name); err != nil {
		return nil, err
	}
	info, err := s.root.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, fmt.Errorf("%w: %s", ErrNotFound, name)
	}
	if err != nil {
		return nil, fmt.Errorf("inspect secret %s: %w", name, err)
	}
	if !info.Mode().IsRegular() || info.Mode().Perm()&0o077 != 0 {
		return nil, fmt.Errorf("%w: %s", ErrUnsafeFile, name)
	}
	if err := checkOwner(info); err != nil {
		return nil, fmt.Errorf("%w: %s: %v", ErrUnsafeFile, name, err)
	}
	file, err := s.root.OpenFile(name, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, fmt.Errorf("open secret %s: %w", name, err)
	}
	defer file.Close()
	value, err := io.ReadAll(io.LimitReader(file, maxSecretBytes+1))
	if err != nil {
		return nil, fmt.Errorf("read secret %s: %w", name, err)
	}
	if len(value) > maxSecretBytes {
		return nil, fmt.Errorf("%w: %s is larger than %d bytes", ErrUnsafeFile, name, maxSecretBytes)
	}
	if len(value) == 0 {
		return nil, fmt.Errorf("%w: %s is empty", ErrUnsafeFile, name)
	}
	return value, nil
}

// Put creates a secret with value. It fails with fs.ErrExist when the
// secret exists.
func (s *Store) Put(name string, value []byte) error {
	if err := validName(name); err != nil {
		return err
	}
	if len(value) == 0 || len(value) > maxSecretBytes {
		return fmt.Errorf("secret %s: invalid length %d", name, len(value))
	}
	created, err := s.writeNew(name, value)
	if err == nil && !created {
		return fs.ErrExist
	}
	return err
}

// replaceable lists the secrets that may be replaced. Replacing a database
// password or a data encryption key would make existing data unreadable.
// The Server credential, mail password, tunnel token, and off-site
// repository credentials can be changed by an authorized configuration
// operation. Replacing the stored Restic password does not change the
// repository's encryption password. The Restic credentials change only
// together with the configured repository, under the offsite_rollback
// record. The network transaction record changes phase.
var replaceable = map[string]bool{
	SetupCode: true, ServerCredential: true, SMTPPassword: true, TunnelToken: true, NetworkTransaction: true,
	ResticPassword: true, ResticKnownHosts: true, ResticS3: true,
}

// removable lists the optional secrets that may be deleted.
var removable = map[string]bool{
	SMTPPassword: true, SettingsRollback: true, TunnelToken: true, NetworkTransaction: true,
	AdoptionVault: true, RecoveryVault: true,
	ResticPassword: true, ResticKnownHosts: true, ResticS3: true, OffsiteRollback: true,
}

// IsNotFound reports whether err means a missing secret.
func (s *Store) IsNotFound(err error) bool { return errors.Is(err, ErrNotFound) }

// IsExist reports whether err means an existing secret.
func (s *Store) IsExist(err error) bool { return errors.Is(err, fs.ErrExist) }

// ErrChanged answers a guarded change of a secret whose content is not
// the expected one.
var ErrChanged = errors.New("secret does not have the expected content")

// Discard removes a deployment secret, which Remove never does, only when
// its content is exactly expected. An adoption that rolls back uses it to
// remove the copies of the Container credentials it imported, so the host
// does not look like a Managed installation that holds this database.
func (s *Store) Discard(name string, expected []byte) error {
	if name != PostgresPassword && name != PresentationNetworkKey && name != ServerCredential && name != SetupCode {
		return fmt.Errorf("secret %s is not discarded", name)
	}
	current, err := s.Read(name)
	if errors.Is(err, ErrNotFound) {
		return s.syncDir()
	}
	if err != nil {
		return err
	}
	if subtle.ConstantTimeCompare(current, expected) != 1 {
		return fmt.Errorf("%w: %s", ErrChanged, name)
	}
	if err := s.root.Remove(name); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("remove secret %s: %w", name, err)
	}
	return s.syncDir()
}

// ReplaceExpected atomically replaces a deployment secret that Replace
// never changes, only when its content is exactly expected. A restore of
// an installation onto a fresh host uses it for the Presentation Network
// key: the fresh key protects no data yet, and the restored database
// needs the key that encrypted it. The caller keeps expected in a vault
// until the restore commits.
func (s *Store) ReplaceExpected(name string, expected, value []byte) error {
	if name != PresentationNetworkKey {
		return fmt.Errorf("secret %s is never replaced", name)
	}
	current, err := s.Read(name)
	if err != nil {
		return err
	}
	if subtle.ConstantTimeCompare(current, expected) != 1 {
		if subtle.ConstantTimeCompare(current, value) == 1 {
			return nil // A resumed restore already replaced it.
		}
		return fmt.Errorf("%w: %s", ErrChanged, name)
	}
	return s.replace(name, value)
}

// Replace atomically replaces a replaceable secret. A crash leaves either
// the old or the new content, never a partial file.
func (s *Store) Replace(name string, value []byte) error {
	if err := validName(name); err != nil {
		return err
	}
	if !replaceable[name] {
		return fmt.Errorf("secret %s is never replaced", name)
	}
	return s.replace(name, value)
}

func (s *Store) replace(name string, value []byte) error {
	if len(value) == 0 || len(value) > maxSecretBytes {
		return fmt.Errorf("secret %s: invalid length %d", name, len(value))
	}
	if info, err := s.root.Lstat(name); err == nil && !info.Mode().IsRegular() {
		return fmt.Errorf("%w: %s", ErrUnsafeFile, name)
	}
	temp := "." + name + "." + rand.Text() + ".replace"
	file, err := s.root.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, 0o600)
	if err != nil {
		return err
	}
	defer s.root.Remove(temp)
	_, writeErr := file.Write(value)
	syncErr := file.Sync()
	closeErr := file.Close()
	if err := errors.Join(writeErr, syncErr, closeErr); err != nil {
		return fmt.Errorf("write secret %s: %w", name, err)
	}
	if err := s.root.Rename(temp, name); err != nil {
		return fmt.Errorf("replace secret %s: %w", name, err)
	}
	return s.syncDir()
}

// Exists reports whether the secret exists. It does not validate the file.
func (s *Store) Exists(name string) bool {
	if validName(name) != nil {
		return false
	}
	_, err := s.root.Lstat(name)
	return err == nil
}

func (s *Store) writeNew(name string, value []byte) (bool, error) {
	// Each writer owns its temporary name until publication or cleanup.
	temp := "." + name + "." + rand.Text() + ".new"
	file, err := s.root.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, 0o600)
	if err != nil {
		return false, fmt.Errorf("create secret %s: %w", name, err)
	}
	defer s.root.Remove(temp)
	_, writeErr := file.Write(value)
	syncErr := file.Sync()
	closeErr := file.Close()
	if err := errors.Join(writeErr, syncErr, closeErr); err != nil {
		return false, fmt.Errorf("write secret %s: %w", name, err)
	}
	// Link refuses to replace an existing name, so two writers cannot both win.
	if err := s.root.Link(temp, name); err != nil {
		if !errors.Is(err, fs.ErrExist) {
			return false, fmt.Errorf("publish secret %s: %w", name, err)
		}
		// Another writer won the final name. Validate its complete file.
		if _, err := s.Read(name); err != nil {
			return false, err
		}
		if err := s.root.Remove(temp); err != nil {
			return false, fmt.Errorf("clean up secret %s: %w", name, err)
		}
		return false, s.syncDir()
	}
	if err := s.root.Remove(temp); err != nil {
		return false, fmt.Errorf("finish secret %s: %w", name, err)
	}
	if err := s.syncDir(); err != nil {
		return false, err
	}
	return true, nil
}

// Remove deletes a removable secret. Only optional secrets that an
// administrator configured can be removed; generated deployment secrets
// are never deleted.
func (s *Store) Remove(name string) error {
	if err := validName(name); err != nil {
		return err
	}
	if !removable[name] {
		return fmt.Errorf("secret %s is never removed", name)
	}
	if err := s.root.Remove(name); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return s.syncDir()
		}
		return fmt.Errorf("remove secret %s: %w", name, err)
	}
	return s.syncDir()
}

func (s *Store) syncDir() error {
	handle, err := s.root.Open(".")
	if err != nil {
		return fmt.Errorf("open secret directory for sync: %w", err)
	}
	defer handle.Close()
	if err := handle.Sync(); err != nil {
		return fmt.Errorf("sync secret directory: %w", err)
	}
	return nil
}

func validName(name string) error {
	if !namePattern.MatchString(name) {
		return fmt.Errorf("invalid secret name %q", name)
	}
	return nil
}

func checkOwner(info fs.FileInfo) error {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return nil
	}
	uid := os.Geteuid()
	if uid == 0 && stat.Uid != 0 {
		return fmt.Errorf("owner uid %d, want 0", stat.Uid)
	}
	if uid != 0 && int(stat.Uid) != uid {
		return fmt.Errorf("owner uid %d, want %d", stat.Uid, uid)
	}
	return nil
}
