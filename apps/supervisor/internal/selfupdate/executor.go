package selfupdate

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"time"
)

// Host runs the fixed host commands of the executor. Tests replace it.
type Host interface {
	// Run runs one of the fixed commands and returns its combined output.
	Run(ctx context.Context, name string, args ...string) ([]byte, error)
	// Healthy asks the Supervisor on its management socket for its version
	// and protocol.
	Healthy(ctx context.Context) (version string, protocol int, err error)
}

// commands are the only programs the executor runs.
var commands = map[string]string{
	"dpkg":       "/usr/bin/dpkg",
	"dpkg-deb":   "/usr/bin/dpkg-deb",
	"dpkg-query": "/usr/bin/dpkg-query",
	"systemctl":  "/usr/bin/systemctl",
}

// SystemHost runs the real commands.
type SystemHost struct {
	Health func(ctx context.Context) (string, int, error)
}

// Run implements Host.
func (h SystemHost) Run(ctx context.Context, name string, args ...string) ([]byte, error) {
	path, ok := commands[name]
	if !ok {
		return nil, fmt.Errorf("command %q is not allowed", name)
	}
	cmd := exec.CommandContext(ctx, path, args...)
	cmd.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "DEBIAN_FRONTEND=noninteractive", "LC_ALL=C.UTF-8"}
	var output bytes.Buffer
	cmd.Stdout = &output
	cmd.Stderr = &output
	err := cmd.Run()
	if output.Len() > 64<<10 {
		trimmed := output.Bytes()[output.Len()-64<<10:]
		return trimmed, err
	}
	return output.Bytes(), err
}

// Healthy implements Host.
func (h SystemHost) Healthy(ctx context.Context) (string, int, error) { return h.Health(ctx) }

// Fields reads the control fields that identify a package file.
func Fields(ctx context.Context, host Host, path string) (name, version, architecture string, err error) {
	output, err := host.Run(ctx, "dpkg-deb", "--show", "--showformat=${Package}\\t${Version}\\t${Architecture}\\n", path)
	if err != nil {
		return "", "", "", fmt.Errorf("read the package fields: %w", err)
	}
	fields := strings.Split(strings.TrimSpace(string(output)), "\t")
	if len(fields) != 3 {
		return "", "", "", errors.New("the package fields are not readable")
	}
	return fields[0], fields[1], fields[2], nil
}

// CheckPackage confirms that a retained file is the expected package: the
// signed digest and size, and the control fields.
func CheckPackage(ctx context.Context, host Host, dir Dir, p Package) error {
	if err := dir.Verify(p); err != nil {
		return err
	}
	name, version, architecture, err := Fields(ctx, host, dir.Path(p.File))
	if err != nil {
		return err
	}
	if name != PackageName || version != p.DebianVersion || architecture != p.Architecture {
		return fmt.Errorf("the package is %s %s %s, expected %s %s %s", name, version, architecture, PackageName, p.DebianVersion, p.Architecture)
	}
	return nil
}

// Executor applies a request.
type Executor struct {
	Dir    Dir
	Host   Host
	Logger *slog.Logger
	// StateFile is the Supervisor state file, copied before the update and
	// restored on rollback.
	StateFile string
	// LockWait bounds the wait for another dpkg run. HealthWait bounds the
	// wait for the new Supervisor.
	LockWait   time.Duration
	HealthWait time.Duration
	Poll       time.Duration
}

func (e *Executor) defaults() {
	if e.LockWait == 0 {
		e.LockWait = 10 * time.Minute
	}
	if e.HealthWait == 0 {
		e.HealthWait = 3 * time.Minute
	}
	if e.Poll == 0 {
		e.Poll = 5 * time.Second
	}
	if e.Logger == nil {
		e.Logger = slog.Default()
	}
}

// units are stopped before dpkg and started after it. The package scripts
// restart them too; both are idempotent.
var units = []string{"tilecast-supervisor.socket", "tilecast-supervisor-server.socket", "tilecast-supervisor.service"}

// Execute applies the pending request. It returns nil when there is none.
// It is idempotent: after a reboot it completes or rolls back the same
// request from the package state that dpkg reports.
func (e *Executor) Execute(ctx context.Context) error {
	e.defaults()
	if err := e.Dir.Ensure(); err != nil {
		return err
	}
	lock, err := os.OpenFile(e.Dir.Path(lockFile), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return errors.New("another Supervisor update is running")
	}
	request, err := e.Dir.ReadRequest()
	if err != nil {
		// A request that is not valid is never applied. Keep it for the
		// administrator and report the failure to the Supervisor.
		_ = e.Dir.WriteResult(Result{Result: ResultRollbackFailed, Code: "request_invalid", Message: "The update request is not valid: " + err.Error(), FinishedAt: time.Now().UTC()})
		return err
	}
	if request == nil {
		return nil
	}
	finish := func(result, code, message string) error {
		outcome := Result{ID: request.ID, JobID: request.JobID, From: request.Previous.Version, To: request.Candidate.Version, Result: result, Code: code, Message: message, FinishedAt: time.Now().UTC()}
		if err := e.Dir.WriteResult(outcome); err != nil {
			return err
		}
		if result == ResultSucceeded {
			e.Dir.Prune(request.Candidate.File, request.Previous.File)
		}
		// A failed rollback remains actionable; retain its request and state copy.
		if result == ResultRollbackFailed {
			return nil
		}
		return e.Dir.RemoveRequest()
	}
	packages := []Package{request.Candidate, request.Previous}
	if request.Phase == "rolling-back" {
		packages = []Package{request.Previous}
	}
	for _, p := range packages {
		if err := CheckPackage(ctx, e.Host, e.Dir, p); err != nil {
			e.Logger.Error("a retained package does not verify", "file", p.File, "error", err)
			if request.Phase != "" {
				return finish(ResultRollbackFailed, "package_invalid", "A package needed to finish recovery did not verify: "+err.Error())
			}
			return finish(ResultRolledBack, "package_invalid", "A package did not verify, so nothing was installed: "+err.Error())
		}
	}

	backup := e.Dir.Path(request.ID + ".supervisor.db")
	if request.Phase == "" {
		e.Logger.Info("stopping the Supervisor for its package update", "from", request.Previous.Version, "to", request.Candidate.Version)
		if _, err := e.Host.Run(ctx, "systemctl", append([]string{"stop"}, units...)...); err != nil {
			return finish(ResultRolledBack, "stop_failed", "The Supervisor could not be stopped, so nothing was installed.")
		}
		if e.StateFile != "" {
			if err := copyFile(e.StateFile, backup); err != nil {
				e.startUnits(ctx)
				return finish(ResultRolledBack, "state_backup_failed", "The Supervisor state could not be copied, so nothing was installed.")
			}
		}
		request.Phase = "installing"
		if err := e.Dir.WriteRequest(*request); err != nil {
			e.startUnits(ctx)
			return err
		}
	}
	if request.Phase == "installing" {
		if err := e.install(ctx, request.Candidate); err != nil {
			e.Logger.Error("the new package did not install", "error", err)
			return e.rollback(ctx, request, backup, finish, "install_failed", "The new Supervisor package did not install.")
		}
		request.Phase = "verifying"
		if err := e.Dir.WriteRequest(*request); err != nil {
			return err
		}
	}
	if request.Phase == "verifying" {
		e.startUnits(ctx)
		if err := e.waitHealthy(ctx, request.Candidate.Version, request.Protocol); err != nil {
			e.Logger.Error("the new Supervisor did not become healthy", "error", err)
			return e.rollback(ctx, request, backup, finish, "health_failed", "The new Supervisor did not answer with its version and protocol.")
		}
		os.Remove(backup)
		return finish(ResultSucceeded, "", "")
	}
	if request.Phase == "rolling-back" {
		return e.rollback(ctx, request, backup, finish, "interrupted", "The update was interrupted during its rollback.")
	}
	return fmt.Errorf("unknown update phase %q", request.Phase)
}

// install runs dpkg for one package, waits for a dpkg lock that another
// program holds, completes an interrupted configuration, and confirms the
// installed version.
func (e *Executor) install(ctx context.Context, p Package) error {
	deadline := time.Now().Add(e.LockWait)
	path := e.Dir.Path(p.File)
	for {
		output, err := e.Host.Run(ctx, "dpkg", "--force-confdef", "--force-confold", "--install", path)
		if err == nil {
			break
		}
		text := strings.ToLower(string(output))
		if strings.Contains(text, "lock") && time.Now().Before(deadline) {
			e.Logger.Info("dpkg is locked by another program; waiting")
			if !sleep(ctx, e.Poll) {
				return ctx.Err()
			}
			continue
		}
		if strings.Contains(text, "dpkg --configure -a") || strings.Contains(text, "interrupted") {
			if _, configureErr := e.Host.Run(ctx, "dpkg", "--configure", "-a"); configureErr == nil && time.Now().Before(deadline) {
				continue
			}
		}
		return fmt.Errorf("dpkg: %w: %s", err, lastLine(string(output)))
	}
	output, err := e.Host.Run(ctx, "dpkg-query", "--show", "--showformat=${Version}\\t${db:Status-Abbrev}", PackageName)
	if err != nil {
		return fmt.Errorf("dpkg-query: %w", err)
	}
	fields := strings.Split(strings.TrimSpace(string(output)), "\t")
	if len(fields) != 2 || fields[0] != p.DebianVersion || strings.TrimSpace(fields[1]) != "ii" {
		return fmt.Errorf("dpkg reports %q, expected %s installed", strings.TrimSpace(string(output)), p.DebianVersion)
	}
	return nil
}

func (e *Executor) rollback(ctx context.Context, request *Request, backup string, finish func(string, string, string) error, code, message string) error {
	request.Phase = "rolling-back"
	if err := e.Dir.WriteRequest(*request); err != nil {
		return err
	}
	if _, err := e.Host.Run(ctx, "systemctl", append([]string{"stop"}, units...)...); err != nil {
		return finish(ResultRollbackFailed, code, message+" The Supervisor could not be stopped for state recovery.")
	}
	// dpkg postinst can start the service. Restore its state before the
	// previous binary has any opportunity to open the database.
	if e.StateFile != "" {
		if err := copyFile(backup, e.StateFile); err != nil {
			e.Logger.Error("restore the Supervisor state", "error", err)
			return finish(ResultRollbackFailed, code, message+" The saved Supervisor state could not be restored. The backup is kept.")
		}
	}
	if err := e.install(ctx, request.Previous); err != nil {
		e.Logger.Error("the previous package did not install", "error", err)
		return finish(ResultRollbackFailed, code, message+" The previous package could not be reinstalled. Both packages are kept in "+string(e.Dir)+".")
	}
	e.startUnits(ctx)
	if err := e.waitHealthy(ctx, request.Previous.Version, 0); err != nil {
		return finish(ResultRollbackFailed, code, message+" The previous Supervisor was reinstalled but does not answer.")
	}
	os.Remove(backup)
	return finish(ResultRolledBack, code, message+" The previous Supervisor was restored.")
}

func (e *Executor) startUnits(ctx context.Context) {
	if _, err := e.Host.Run(ctx, "systemctl", append([]string{"start"}, units...)...); err != nil {
		e.Logger.Warn("start the Supervisor units", "error", err)
	}
}

func (e *Executor) waitHealthy(ctx context.Context, version string, protocol int) error {
	deadline := time.Now().Add(e.HealthWait)
	var last error
	for {
		got, gotProtocol, err := e.Host.Healthy(ctx)
		switch {
		case err != nil:
			last = err
		case got != version:
			last = fmt.Errorf("the Supervisor reports %s", got)
		case gotProtocol < protocol:
			last = fmt.Errorf("the Supervisor speaks protocol %d, the release needs %d", gotProtocol, protocol)
		default:
			return nil
		}
		if time.Now().After(deadline) {
			return last
		}
		if !sleep(ctx, e.Poll) {
			return ctx.Err()
		}
	}
}

func sleep(ctx context.Context, d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func lastLine(text string) string {
	lines := strings.Split(strings.TrimSpace(text), "\n")
	return strings.TrimSpace(lines[len(lines)-1])
}

func copyFile(from, to string) error {
	source, err := os.OpenFile(from, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return err
	}
	defer source.Close()
	partial := to + ".partial"
	target, err := os.OpenFile(partial, os.O_CREATE|os.O_WRONLY|os.O_TRUNC|syscall.O_NOFOLLOW, 0o600)
	if err != nil {
		return err
	}
	_, err = io.Copy(target, source)
	if err == nil {
		err = target.Sync()
	}
	if closeErr := target.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		os.Remove(partial)
		return err
	}
	return os.Rename(partial, to)
}
