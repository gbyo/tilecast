package host

import (
	"errors"
	"net"
	"os"
	"path/filepath"
	"testing"
)

type activatedTestListener struct {
	path   string
	closed bool
}

func (l *activatedTestListener) Accept() (net.Conn, error) { return nil, errors.New("not serving") }
func (l *activatedTestListener) Addr() net.Addr            { return &net.UnixAddr{Name: l.path, Net: "unix"} }
func (l *activatedTestListener) Close() error {
	l.closed = true
	return nil
}

func TestAdminOnlyActivationKeepsManagementListener(t *testing.T) {
	dir := t.TempDir()
	admin := &activatedTestListener{path: filepath.Join(dir, "admin.sock")}
	// Creating the missing optional socket is not possible at this path.
	serverPath := filepath.Join(dir, "server.sock")
	if err := os.WriteFile(serverPath, []byte("do not replace"), 0o600); err != nil {
		t.Fatal(err)
	}
	listeners, activated, err := listenersForActivation(map[string][]net.Listener{AdminSocketName: {admin}},
		SocketSpec{Name: AdminSocketName, Path: admin.Addr().String()},
		SocketSpec{Name: ServerSocketName, Path: serverPath, Optional: true},
	)
	if err != nil || !activated || len(listeners) != 1 || listeners[0] != admin {
		t.Fatalf("listeners = %v, activated = %v, error = %v", listeners, activated, err)
	}
	if admin.closed {
		t.Fatal("the management listener was closed")
	}
	if contents, err := os.ReadFile(serverPath); err != nil || string(contents) != "do not replace" {
		t.Fatalf("optional path was changed: %q, %v", contents, err)
	}
}

func TestDirectRunStillCreatesOptionalSocket(t *testing.T) {
	dir := t.TempDir()
	listeners, activated, err := listenersForActivation(nil,
		SocketSpec{Name: AdminSocketName, Path: filepath.Join(dir, "admin.sock")},
		SocketSpec{Name: ServerSocketName, Path: filepath.Join(dir, "server.sock"), Optional: true},
	)
	for _, listener := range listeners {
		defer listener.Close()
	}
	if err != nil || activated || len(listeners) != 2 {
		t.Fatalf("listeners = %v, activated = %v, error = %v", listeners, activated, err)
	}
}

func TestActivationRequiresAdminListener(t *testing.T) {
	dir := t.TempDir()
	server := &activatedTestListener{path: filepath.Join(dir, "server.sock")}
	adminPath := filepath.Join(dir, "admin.sock")
	_, _, err := listenersForActivation(map[string][]net.Listener{ServerSocketName: {server}},
		SocketSpec{Name: AdminSocketName, Path: adminPath},
		SocketSpec{Name: ServerSocketName, Path: server.Addr().String(), Optional: true},
	)
	if err == nil {
		t.Fatal("activation without the required admin socket succeeded")
	}
	if _, err := os.Stat(adminPath); !os.IsNotExist(err) {
		t.Fatalf("unexpected admin socket created: %v", err)
	}
}
