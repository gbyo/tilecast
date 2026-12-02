package host

import (
	"net"
	"os"
	"path/filepath"
	"testing"
)

func TestActivatedMissingOptionalSocketIsSkipped(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "tc")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	admin, err := net.Listen("unix", filepath.Join(dir, "a.sock"))
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	serverPath := filepath.Join(dir, "srv", "s.sock")
	specs := []SocketSpec{
		{Name: AdminSocketName, Path: filepath.Join(dir, "a.sock")},
		{Name: ServerSocketName, Path: serverPath, GID: 101},
	}
	listeners, activated, err := listenersFrom(map[string][]net.Listener{AdminSocketName: {admin}}, specs)
	if err != nil {
		t.Fatal(err)
	}
	if !activated || len(listeners) != 1 || listeners[0] != admin {
		t.Fatalf("listeners = %v activated = %v, want only the passed admin socket", listeners, activated)
	}
	if _, err := net.Dial("unix", serverPath); err == nil {
		t.Fatal("optional socket was created")
	}
}
