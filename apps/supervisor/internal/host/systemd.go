// Package host integrates the Supervisor with systemd: socket activation,
// readiness and watchdog notification, journald logging, and read-only unit
// inspection through D-Bus. The Supervisor never creates, edits, starts, or
// stops a systemd unit other than through its own process life cycle.
package host

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"time"

	"github.com/coreos/go-systemd/v22/activation"
	"github.com/coreos/go-systemd/v22/daemon"
	"github.com/coreos/go-systemd/v22/dbus"
)

// Socket names that the socket units pass with FileDescriptorName.
const (
	AdminSocketName  = "admin"
	ServerSocketName = "server"
)

// SocketSpec describes one Unix socket the Supervisor serves.
type SocketSpec struct {
	// Name is the FileDescriptorName of the socket unit.
	Name string
	// Unit is the socket unit; systemd uses it as the name when the unit
	// sets no FileDescriptorName.
	Unit string
	Path string
	// Group, or GID when Group is empty, owns the socket created without
	// socket activation. Mode is its permission.
	Group string
	GID   int
	Mode  os.FileMode
	// DirMode is the mode of a directory the Supervisor creates.
	DirMode os.FileMode
}

// Listeners returns one listener for each spec. A socket that systemd
// passed is used as it is, and systemd owns its permissions. A socket that
// systemd did not pass is created here, except that under socket activation
// only the first spec is required: the unit wants the other sockets without
// requiring them, and creating one needs a capability the service lacks.
// Such a socket is skipped, so the result can hold fewer listeners than
// specs. activated reports whether any socket came from systemd.
func Listeners(specs ...SocketSpec) ([]net.Listener, bool, error) {
	named, err := activation.ListenersWithNames()
	if err != nil {
		return nil, false, fmt.Errorf("read activated sockets: %w", err)
	}
	return listenersFrom(named, specs)
}

func listenersFrom(named map[string][]net.Listener, specs []SocketSpec) ([]net.Listener, bool, error) {
	activated := len(named) > 0
	listeners := make([]net.Listener, 0, len(specs))
	fail := func(err error) ([]net.Listener, bool, error) {
		for _, listener := range listeners {
			listener.Close()
		}
		return nil, false, err
	}
	for i, spec := range specs {
		if listener := activatedListener(named, spec); listener != nil {
			listeners = append(listeners, listener)
			continue
		}
		if activated && i > 0 {
			slog.Warn("systemd did not pass an optional socket; it is not served", "socket", spec.Name)
			continue
		}
		listener, err := createListener(spec)
		if err != nil {
			return fail(err)
		}
		listeners = append(listeners, listener)
	}
	return listeners, activated, nil
}

func activatedListener(named map[string][]net.Listener, spec SocketSpec) net.Listener {
	for _, name := range []string{spec.Name, spec.Unit} {
		for _, listener := range named[name] {
			if listener != nil && listener.Addr().Network() == "unix" {
				return listener
			}
		}
	}
	return nil
}

func createListener(spec SocketSpec) (net.Listener, error) {
	dirMode := spec.DirMode
	if dirMode == 0 {
		dirMode = 0o755
	}
	if err := os.MkdirAll(filepath.Dir(spec.Path), dirMode); err != nil {
		return nil, fmt.Errorf("create socket directory: %w", err)
	}
	if info, err := os.Lstat(spec.Path); err == nil {
		// Remove only a stale socket. A symbolic link or a regular file at
		// the path is left in place and reported.
		if info.Mode()&fs.ModeSocket == 0 {
			return nil, fmt.Errorf("%s exists and is not a socket", spec.Path)
		}
		if err := os.Remove(spec.Path); err != nil {
			return nil, fmt.Errorf("remove stale socket: %w", err)
		}
	}
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: spec.Path, Net: "unix"})
	if err != nil {
		return nil, fmt.Errorf("listen on %s: %w", spec.Path, err)
	}
	listener.SetUnlinkOnClose(true)
	mode := spec.Mode
	if mode == 0 {
		mode = 0o660
	}
	if err := os.Chmod(spec.Path, mode); err != nil {
		listener.Close()
		return nil, fmt.Errorf("protect socket: %w", err)
	}
	gid := -1
	if spec.Group != "" {
		if resolved, err := user.LookupGroup(spec.Group); err == nil {
			gid, _ = strconv.Atoi(resolved.Gid)
		}
	} else if spec.GID > 0 {
		gid = spec.GID
	}
	if gid >= 0 {
		if err := os.Chown(spec.Path, -1, gid); err != nil && os.Geteuid() == 0 {
			listener.Close()
			return nil, fmt.Errorf("set socket group: %w", err)
		}
	}
	return listener, nil
}

// Ready tells systemd that the Supervisor accepts requests.
func Ready(status string) {
	_, _ = daemon.SdNotify(false, daemon.SdNotifyReady+"\nSTATUS="+status)
}

// Status updates the status line that systemctl shows.
func Status(status string) {
	_, _ = daemon.SdNotify(false, "STATUS="+status)
}

// Stopping tells systemd that shutdown started.
func Stopping() {
	_, _ = daemon.SdNotify(false, daemon.SdNotifyStopping)
}

// Watchdog pings the systemd watchdog while healthy returns nil. When the
// check fails, the Supervisor stops pinging and systemd restarts it after
// WatchdogSec. Without a configured watchdog the function returns at once.
func Watchdog(ctx context.Context, logger *slog.Logger, healthy func() error) {
	interval, err := daemon.SdWatchdogEnabled(false)
	if err != nil || interval == 0 {
		return
	}
	ticker := time.NewTicker(interval / 3)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := healthy(); err != nil {
				logger.Error("liveness check failed; withholding watchdog ping", "error", err)
				continue
			}
			_, _ = daemon.SdNotify(false, daemon.SdNotifyWatchdog)
		}
	}
}

// UnitState is the read-only state of one systemd unit.
type UnitState struct {
	Name        string `json:"name"`
	ActiveState string `json:"activeState"`
	SubState    string `json:"subState"`
}

// ErrNoSystemBus answers a host without a system D-Bus.
var ErrNoSystemBus = errors.New("the systemd D-Bus interface is not available")

// Units reads the state of the named units. The connection is read-only in
// use: the Supervisor calls no method that changes a unit.
func Units(ctx context.Context, names ...string) ([]UnitState, error) {
	if _, err := os.Stat("/run/systemd/system"); err != nil {
		return nil, ErrNoSystemBus
	}
	conn, err := dbus.NewSystemConnectionContext(ctx)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrNoSystemBus, err)
	}
	defer conn.Close()
	statuses, err := conn.ListUnitsByNamesContext(ctx, names)
	if err != nil {
		return nil, fmt.Errorf("read unit state: %w", err)
	}
	units := make([]UnitState, 0, len(statuses))
	for _, status := range statuses {
		units = append(units, UnitState{Name: status.Name, ActiveState: status.ActiveState, SubState: status.SubState})
	}
	return units, nil
}

// StartUpdateExecutor starts the Supervisor package update unit. It is the
// one unit the Supervisor starts, and its name is fixed here: no request
// selects a unit. The unit runs outside the Supervisor's service, so it
// survives the Supervisor stopping.
func StartUpdateExecutor(ctx context.Context) error {
	if _, err := os.Stat("/run/systemd/system"); err != nil {
		return ErrNoSystemBus
	}
	conn, err := dbus.NewSystemConnectionContext(ctx)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrNoSystemBus, err)
	}
	defer conn.Close()
	if _, err := conn.StartUnitContext(ctx, "tilecast-supervisor-update.service", "replace", nil); err != nil {
		return fmt.Errorf("start the update executor: %w", err)
	}
	return nil
}
