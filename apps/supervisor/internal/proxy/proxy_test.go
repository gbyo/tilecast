package proxy

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
)

func managedNetwork() deployment.Network {
	return deployment.Network{
		RecoveryPort: 8080,
		Local:        deployment.LocalAccess{Enabled: true, Address: "192.168.1.10", Port: 8080},
		Remote:       deployment.RemoteAccess{Mode: deployment.RemoteManagedHTTPS, Hostname: "signage.example.org", ProxyAddresses: []string{"192.168.1.10"}, ACMEEmail: "it@example.org"},
	}
}

func TestConfigNamesOnlyTheConfiguredHost(t *testing.T) {
	raw, err := Config(managedNetwork(), IssuerPublic)
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	for _, want := range []string{`"listen":"unix//run/caddy-admin/admin.sock"`, `"host":["signage.example.org"]`, `"dial":"server:8080"`, `"subjects":["signage.example.org"]`, `"email":"it@example.org"`, `"protocols":["h1","h2"]`} {
		if !strings.Contains(text, want) {
			t.Errorf("config lacks %s: %s", want, text)
		}
	}
	for _, refused := range []string{"on_demand", "insecure_skip_verify", "2019", "localhost"} {
		if strings.Contains(text, refused) {
			t.Errorf("config contains %s", refused)
		}
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatal(err)
	}
}

func TestConfigRefusesOtherModesAndInvalidSettings(t *testing.T) {
	local := managedNetwork()
	local.Remote = deployment.RemoteAccess{Mode: deployment.RemoteNone}
	if _, err := Config(local, IssuerPublic); err == nil {
		t.Fatal("generated a proxy for local access")
	}
	injected := managedNetwork()
	injected.Remote.Hostname = "signage.example.org\"},{\"handler\":\"file_server"
	if _, err := Config(injected, IssuerPublic); !errors.Is(err, deployment.ErrInvalid) {
		t.Fatalf("Config = %v, want ErrInvalid", err)
	}
	wildcard := managedNetwork()
	wildcard.Remote.Hostname = "*.example.org"
	if _, err := Config(wildcard, IssuerPublic); !errors.Is(err, deployment.ErrInvalid) {
		t.Fatalf("wildcard Config = %v, want ErrInvalid", err)
	}
	if _, err := Config(managedNetwork(), Issuer("acme-staging")); err == nil {
		t.Fatal("accepted an unknown issuer")
	}
}

func TestClientReportsRejectedConfiguration(t *testing.T) {
	socket := filepath.Join(t.TempDir(), "admin.sock")
	listener, err := net.Listen("unix", socket)
	if err != nil {
		t.Skipf("unix socket: %v", err)
	}
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if r.URL.Path == "/load" && strings.Contains(string(body), "bad") {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":"loading config: invalid listener"}`))
			return
		}
		w.WriteHeader(http.StatusOK)
	})}
	go server.Serve(listener)
	defer server.Close()
	client := NewClient(socket)
	if err := client.Load(context.Background(), []byte(`{"ok":true}`)); err != nil {
		t.Fatal(err)
	}
	if err := client.Load(context.Background(), []byte(`{"bad":true}`)); !errors.Is(err, ErrRejected) || !strings.Contains(err.Error(), "invalid listener") {
		t.Fatalf("Load = %v, want ErrRejected", err)
	}
	if err := client.Ready(context.Background()); err != nil {
		t.Fatal(err)
	}
}
