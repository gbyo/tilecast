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

// Listener returns the management socket. When systemd passed a socket
// through socket activation, the Supervisor uses it and systemd owns its
// permissions. Otherwise the Supervisor creates the socket with mode 0660
// and the administration group.
func Listener(path, group string) (net.Listener, bool, error) {
	listeners, err := activation.Listeners()
	if err != nil {
		return nil, false, fmt.Errorf("read activated sockets: %w", err)
	}
	for _, listener := range listeners {
		if listener != nil && listener.Addr().Network() == "unix" {
			return listener, true, nil
		}
	}

	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, false, fmt.Errorf("create socket directory: %w", err)
	}
	if info, err := os.Lstat(path); err == nil {
		// Remove only a stale socket. A symbolic link or a regular file at
		// the path is left in place and reported.
		if info.Mode()&fs.ModeSocket == 0 {
			return nil, false, fmt.Errorf("%s exists and is not a socket", path)
		}
		if err := os.Remove(path); err != nil {
			return nil, false, fmt.Errorf("remove stale socket: %w", err)
		}
	}
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		return nil, false, fmt.Errorf("listen on %s: %w", path, err)
	}
	listener.SetUnlinkOnClose(true)
	if err := os.Chmod(path, 0o660); err != nil {
		listener.Close()
		return nil, false, fmt.Errorf("protect socket: %w", err)
	}
	if group != "" {
		if resolved, err := user.LookupGroup(group); err == nil {
			gid, _ := strconv.Atoi(resolved.Gid)
			if err := os.Chown(path, -1, gid); err != nil && os.Geteuid() == 0 {
				listener.Close()
				return nil, false, fmt.Errorf("set socket group: %w", err)
			}
		}
	}
	return listener, false, nil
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
