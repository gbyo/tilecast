package admincli

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/tilecast/tilecast/apps/supervisor/internal/supervisor"
)

func TestNetworkStatusAndInterfaces(t *testing.T) {
	_, socket := serve(t)
	code, stdout, stderr := run("network", "--socket", socket)
	if code != ExitOK || !strings.Contains(stdout, "Studio address:     http://127.0.0.1:8080") || !strings.Contains(stdout, "local network only") {
		t.Fatalf("code = %d stdout = %s stderr = %s", code, stdout, stderr)
	}
	code, stdout, _ = run("network", "status", "--json", "--socket", socket)
	var view supervisor.NetworkView
	if code != ExitOK || json.Unmarshal([]byte(stdout), &view) != nil || view.RecoveryURL != "http://127.0.0.1:8080" {
		t.Fatalf("code = %d json = %s", code, stdout)
	}
	code, stdout, _ = run("network", "interfaces", "--socket", socket)
	if code != ExitOK || !strings.Contains(stdout, "eth0") || strings.Contains(stdout, "docker0") || !strings.Contains(stdout, "Recommended local address: 192.168.1.10") {
		t.Fatalf("interfaces = %s", stdout)
	}
}

func TestNetworkResetNeedsConfirmationAndValidatesTheAddress(t *testing.T) {
	_, socket := serve(t)
	if code, _, stderr := run("network", "reset", "--socket", socket); code != ExitUsage || !strings.Contains(stderr, "--yes") {
		t.Fatalf("code = %d stderr = %s", code, stderr)
	}
	if code, _, _ := run("network", "reset", "--yes", "--address", "not-an-ip", "--socket", socket); code != ExitUsage {
		t.Fatalf("invalid address code = %d", code)
	}
	if code, _, stderr := run("network", "reset", "--yes", "--address", "8.8.8.8", "--socket", socket); code == ExitOK || !strings.Contains(stderr, "public") {
		t.Fatalf("public address code = %d stderr = %s", code, stderr)
	}
	code, stdout, stderr := run("network", "reset", "--yes", "--address", "192.168.1.10", "--socket", socket)
	if code != ExitOK {
		t.Fatalf("reset code = %d stdout = %s stderr = %s", code, stdout, stderr)
	}
	_, stdout, _ = run("network", "--socket", socket)
	if !strings.Contains(stdout, "http://192.168.1.10:8080") {
		t.Fatalf("after reset = %s", stdout)
	}
	for _, flag := range []string{"--address=192.168.1.10", "--port=9090"} {
		if code, _, stderr := run("network", "reset", "--yes", "--loopback-only", flag, "--socket", socket); code != ExitUsage || !strings.Contains(stderr, "cannot be combined") {
			t.Fatalf("conflicting flag %s: code = %d stderr = %s", flag, code, stderr)
		}
	}
	if code, _, stderr := run("network", "reset", "--yes", "--loopback-only", "--socket", socket); code != ExitOK {
		t.Fatalf("loopback reset = %d %s", code, stderr)
	}
	_, stdout, _ = run("network", "--socket", socket)
	if !strings.Contains(stdout, "Studio address:     http://127.0.0.1:8080") || strings.Contains(stdout, "http://192.168.1.10:8080") {
		t.Fatalf("after loopback reset = %s", stdout)
	}
	if code, _, stderr := run("network", "cancel", "--socket", socket); code == ExitOK || !strings.Contains(stderr, "No network change") {
		t.Fatalf("cancel without a change = %d %s", code, stderr)
	}
}
