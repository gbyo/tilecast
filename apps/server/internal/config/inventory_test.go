package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSupervisorSocketAndCredentialGoTogether(t *testing.T) {
	t.Setenv("TILECAST_DATABASE_URL", "postgres://example")
	t.Setenv("TILECAST_SUPERVISOR_SOCKET", "/run/tilecast-supervisor/server.sock")
	if _, err := Load(); err == nil {
		t.Fatal("a socket without a credential was accepted")
	}
	token := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(token, []byte(strings.Repeat("ab", 32)+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("TILECAST_SUPERVISOR_TOKEN_FILE", token)
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.Supervisor.Managed() || cfg.Supervisor.Token != strings.Repeat("ab", 32) {
		t.Fatalf("supervisor = %+v", cfg.Supervisor)
	}
	t.Setenv("TILECAST_SUPERVISOR_SOCKET", "relative.sock")
	if _, err := Load(); err == nil {
		t.Fatal("a relative socket path was accepted")
	}
}

func TestInventoryNeverHoldsSecretValues(t *testing.T) {
	t.Setenv("TILECAST_DATABASE_URL", "postgres://tilecast:hunter2@db/tilecast")
	t.Setenv("TILECAST_SMTP_PASSWORD", "mail-secret")
	t.Setenv("TILECAST_MEDIA_WORKERS", "2")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	found := map[string]Variable{}
	for _, variable := range cfg.Inventory {
		found[variable.Name] = variable
		if strings.Contains(variable.Value, "hunter2") || strings.Contains(variable.Value, "mail-secret") {
			t.Fatalf("%s holds a secret value", variable.Name)
		}
	}
	if v := found["TILECAST_SMTP_PASSWORD"]; !v.Set || !v.Secret || v.Value != "" {
		t.Fatalf("mail password = %+v", v)
	}
	if v := found["TILECAST_MEDIA_WORKERS"]; !v.Set || v.Value != "2" || v.Default != "2" {
		t.Fatalf("media workers = %+v", v)
	}
	if v := found["TILECAST_LOG_LEVEL"]; v.Set || v.Value != "info" {
		t.Fatalf("log level = %+v", v)
	}
}

func TestInventoryUsesParsedSettings(t *testing.T) {
	t.Setenv("TILECAST_DATABASE_URL", "postgres://example")
	t.Setenv("TILECAST_SMTP_TLS", "STARTTLS")
	t.Setenv("TILECAST_SMTP_HOST", "  smtp.example.org  ")
	t.Setenv("TILECAST_COOKIE_SECURE", "TRUE")
	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	effective := map[string]string{"TILECAST_SMTP_TLS": "starttls", "TILECAST_SMTP_HOST": "smtp.example.org", "TILECAST_COOKIE_SECURE": "true"}
	for _, v := range cfg.Inventory {
		if want, ok := effective[v.Name]; ok && (!v.Set || v.Value != want) {
			t.Errorf("%s = %+v; want %s", v.Name, v, want)
		}
	}
}
