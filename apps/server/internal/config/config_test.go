package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadRequiresDatabaseURL(t *testing.T) {
	t.Setenv("TILECAST_DATABASE_URL", "")
	t.Setenv("TILECAST_ENV", "development")
	if _, err := Load(); err == nil {
		t.Fatal("expected missing database URL to fail")
	}
}

func TestCookieSecureMustBeBoolean(t *testing.T) {
	t.Setenv("TILECAST_DATABASE_URL", "postgres://example")
	t.Setenv("TILECAST_ENV", "production")
	t.Setenv("TILECAST_COOKIE_SECURE", "sometimes")
	if _, err := Load(); err == nil {
		t.Fatal("expected invalid cookie setting to fail")
	}
}

func TestDevelopmentDefaults(t *testing.T) {
	t.Setenv("TILECAST_DATABASE_URL", "postgres://example")
	t.Setenv("TILECAST_ENV", "development")
	t.Setenv("TILECAST_COOKIE_SECURE", "false")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if cfg.HTTPAddr != ":8080" || cfg.CookieName != "tilecast_session" {
		t.Fatalf("unexpected defaults: %#v", cfg)
	}
	if cfg.Media.MaxUploadBytes != 10737418240 || cfg.Media.Workers != 2 || cfg.Media.VideoMaxWidth != 1920 {
		t.Fatalf("unexpected media defaults: %#v", cfg.Media)
	}
	if cfg.Website.AllowPrivateHTTP || cfg.Website.DefaultTimeoutSeconds != 20 || cfg.Website.MaxAllowedHosts != 25 {
		t.Fatalf("unexpected website defaults: %#v", cfg.Website)
	}
}

func TestPlaintextSMTPAuthIsItsOwnDecision(t *testing.T) {
	// Trusting a relay certificate a private authority signed is ordinary inside
	// a district. Sending the mail password in readable text is not, so the first
	// flag must not imply the second.
	t.Setenv("TILECAST_DATABASE_URL", "postgres://example")
	t.Setenv("TILECAST_ENV", "development")
	t.Setenv("TILECAST_SMTP_ALLOW_INSECURE", "true")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if !cfg.Notifications.SMTPAllowInsecure {
		t.Error("the certificate flag was not read")
	}
	if cfg.Notifications.SMTPAllowPlaintextAuth {
		t.Error("accepting a private certificate must not also allow credentials in the clear")
	}

	t.Setenv("TILECAST_SMTP_ALLOW_PLAINTEXT_AUTH", "true")
	if cfg, err = Load(); err != nil {
		t.Fatalf("load config: %v", err)
	}
	if !cfg.Notifications.SMTPAllowPlaintextAuth {
		t.Error("the plaintext-auth opt-in was not read")
	}

	t.Setenv("TILECAST_SMTP_ALLOW_PLAINTEXT_AUTH", "sometimes")
	if _, err = Load(); err == nil {
		t.Error("expected an unparseable plaintext-auth flag to fail rather than default to on")
	}
}

func TestWebsiteConfigurationValidation(t *testing.T) {
	t.Setenv("TILECAST_DATABASE_URL", "postgres://example")
	t.Setenv("TILECAST_WEBSITE_ALLOW_PRIVATE_HTTP", "sometimes")
	if _, err := Load(); err == nil {
		t.Fatal("expected invalid private HTTP flag")
	}
	t.Setenv("TILECAST_WEBSITE_ALLOW_PRIVATE_HTTP", "false")
	t.Setenv("TILECAST_WEBSITE_DEFAULT_TIMEOUT_SECONDS", "121")
	t.Setenv("TILECAST_WEBSITE_MAX_TIMEOUT_SECONDS", "120")
	if _, err := Load(); err == nil {
		t.Fatal("expected invalid website timeout")
	}
}

func TestMediaConfigurationValidation(t *testing.T) {
	t.Setenv("TILECAST_DATABASE_URL", "postgres://example")
	t.Setenv("TILECAST_MEDIA_WORKERS", "0")
	if _, err := Load(); err == nil {
		t.Fatal("expected zero media workers to fail")
	}
	t.Setenv("TILECAST_MEDIA_WORKERS", "2")
	t.Setenv("TILECAST_MAX_UPLOAD_BYTES", "not-a-size")
	if _, err := Load(); err == nil {
		t.Fatal("expected invalid upload maximum to fail")
	}
}

func TestPositiveIntParsingRejectsOverflow(t *testing.T) {
	t.Setenv("TILECAST_TEST_INT", "999999999999999999999999999999")
	if _, err := parsePositiveInt("TILECAST_TEST_INT", "1", 0); err == nil {
		t.Fatal("expected platform int overflow to fail")
	}
}

func TestPositiveIntParsingEnforcesMaximum(t *testing.T) {
	t.Setenv("TILECAST_TEST_INT", "11")
	if _, err := parsePositiveInt("TILECAST_TEST_INT", "1", 10); err == nil {
		t.Fatal("expected configured upper bound to fail")
	}
}

func TestDevelopmentIsNotDemoMode(t *testing.T) {
	t.Setenv("TILECAST_DATABASE_URL", "postgres://example")
	t.Setenv("TILECAST_ENV", "development")
	t.Setenv("TILECAST_DEMO_SCENARIO", "basic")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if cfg.DemoMode() || cfg.Demo != (DemoConfig{}) {
		t.Fatalf("development must not enable Demo Mode: %#v", cfg.Demo)
	}
	if !cfg.MDNSEnabled {
		t.Fatal("development must keep the mDNS default")
	}
}

func TestDemoDefaults(t *testing.T) {
	t.Setenv("TILECAST_DATABASE_URL", "postgres://example")
	t.Setenv("TILECAST_ENV", "demo")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if !cfg.DemoMode() || cfg.Demo.Scenario != "kitchen-sink" || !cfg.Demo.ResetOnStart || !cfg.Demo.Players || cfg.Demo.AllowRemote {
		t.Fatalf("unexpected demo defaults: %#v", cfg.Demo)
	}
	if cfg.MDNSEnabled {
		t.Fatal("Demo Mode must not advertise itself by default")
	}
}

func TestDemoRefusesUnsafeCombinations(t *testing.T) {
	cases := map[string]map[string]string{
		"public URL":     {"TILECAST_PUBLIC_URL": "https://signage.example.org"},
		"LAN address":    {"TILECAST_PUBLIC_URL": "http://192.168.1.20:8080"},
		"mDNS":           {"TILECAST_MDNS_ENABLED": "true"},
		"email":          {"TILECAST_SMTP_HOST": "smtp.example.org"},
		"update token":   {"TILECAST_GITHUB_TOKEN": "ghp_example"},
		"publish token":  {"TILECAST_RELEASE_PUBLISH_TOKEN": "publish"},
		"empty scenario": {"TILECAST_DEMO_SCENARIO": " "},
	}
	for name, values := range cases {
		t.Run(name, func(t *testing.T) {
			t.Setenv("TILECAST_DATABASE_URL", "postgres://example")
			t.Setenv("TILECAST_ENV", "demo")
			for key, value := range values {
				t.Setenv(key, value)
			}
			if _, err := Load(); err == nil {
				t.Fatalf("expected %s to be refused in Demo Mode", name)
			}
		})
	}
}

func TestDemoAllowsLoopbackAndExplicitRemote(t *testing.T) {
	for _, publicURL := range []string{"http://localhost:8080", "http://127.0.0.1:18080", "http://[::1]:8080"} {
		t.Setenv("TILECAST_DATABASE_URL", "postgres://example")
		t.Setenv("TILECAST_ENV", "demo")
		t.Setenv("TILECAST_PUBLIC_URL", publicURL)
		if _, err := Load(); err != nil {
			t.Fatalf("%s: %v", publicURL, err)
		}
	}
	t.Setenv("TILECAST_PUBLIC_URL", "https://demo.example.org")
	t.Setenv("TILECAST_DEMO_ALLOW_REMOTE", "true")
	if _, err := Load(); err != nil {
		t.Fatalf("explicit remote demo host: %v", err)
	}
}

func TestPackagesConfig(t *testing.T) {
	setup := func(t *testing.T) {
		t.Helper()
		t.Setenv("TILECAST_DATABASE_URL", "postgres://example")
		t.Setenv("TILECAST_ENV", "development")
		t.Setenv("TILECAST_COOKIE_SECURE", "false")
	}

	t.Run("defaults", func(t *testing.T) {
		setup(t)
		cfg, err := Load()
		if err != nil {
			t.Fatalf("load config: %v", err)
		}
		if cfg.Packages.Root != "/data/packages" || cfg.Packages.AllowUnsigned {
			t.Fatalf("packages = %+v", cfg.Packages)
		}
	})

	t.Run("custom root and unsigned flag", func(t *testing.T) {
		setup(t)
		t.Setenv("TILECAST_PACKAGES_ROOT", "/tmp/packages")
		t.Setenv("TILECAST_ALLOW_UNSIGNED_EXTENSIONS", "true")
		cfg, err := Load()
		if err != nil {
			t.Fatalf("load config: %v", err)
		}
		if cfg.Packages.Root != "/tmp/packages" || !cfg.Packages.AllowUnsigned {
			t.Fatalf("packages = %+v", cfg.Packages)
		}
	})

	t.Run("bad unsigned flag fails", func(t *testing.T) {
		setup(t)
		t.Setenv("TILECAST_ALLOW_UNSIGNED_EXTENSIONS", "sometimes")
		if _, err := Load(); err == nil {
			t.Fatal("expected malformed unsigned flag to fail")
		}
	})
}

func TestMarketplaceNeedsNoConfiguration(t *testing.T) {
	setup := func(t *testing.T) {
		t.Helper()
		t.Setenv("TILECAST_DATABASE_URL", "postgres://example")
		t.Setenv("TILECAST_ENV", "development")
		t.Setenv("TILECAST_COOKIE_SECURE", "false")
	}

	t.Run("boots without marketplace variables", func(t *testing.T) {
		setup(t)
		if _, err := Load(); err != nil {
			t.Fatalf("load config: %v", err)
		}
	})

	t.Run("retired marketplace variables are ignored", func(t *testing.T) {
		setup(t)
		t.Setenv("TILECAST_MARKETPLACE_CATALOG_URL", "https://marketplace.example/catalog.json")
		t.Setenv("TILECAST_MARKETPLACE_PUBLIC_KEY", "retired")
		if _, err := Load(); err != nil {
			t.Fatalf("load config: %v", err)
		}
	})
}

func TestSecretsLoadFromFiles(t *testing.T) {
	dir := t.TempDir()
	write := func(name, content string) string {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	t.Setenv("TILECAST_ENV", "production")
	t.Setenv("TILECAST_DATABASE_URL", "")
	t.Setenv("TILECAST_DATABASE_URL_FILE", write("database_url", "postgres://tilecast:secret@postgres:5432/tilecast\n"))
	t.Setenv("TILECAST_PRESENTATION_NETWORK_KEY_FILE", write("key", strings.Repeat("ab", 32)+"\r\n"))
	t.Setenv("TILECAST_SMTP_PASSWORD_FILE", write("smtp", " spaced password \n"))
	cfg, err := Load()
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if cfg.DatabaseURL != "postgres://tilecast:secret@postgres:5432/tilecast" {
		t.Fatalf("database URL = %q", cfg.DatabaseURL)
	}
	if cfg.PresentationNetworkKey != strings.Repeat("ab", 32) {
		t.Fatalf("presentation network key = %q", cfg.PresentationNetworkKey)
	}
	// Only line breaks are trimmed; a password may start or end with spaces.
	if cfg.Notifications.SMTPPassword != " spaced password " {
		t.Fatalf("SMTP password = %q", cfg.Notifications.SMTPPassword)
	}
}

func TestSecretFileAndValueAreExclusive(t *testing.T) {
	path := filepath.Join(t.TempDir(), "database_url")
	if err := os.WriteFile(path, []byte("postgres://file"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("TILECAST_DATABASE_URL", "postgres://environment")
	t.Setenv("TILECAST_DATABASE_URL_FILE", path)
	if _, err := Load(); err == nil || !strings.Contains(err.Error(), "not both") {
		t.Fatalf("Load = %v, want an ambiguity error", err)
	}
}

func TestSecretFileMustBeReadable(t *testing.T) {
	t.Setenv("TILECAST_DATABASE_URL", "")
	t.Setenv("TILECAST_DATABASE_URL_FILE", filepath.Join(t.TempDir(), "missing"))
	if _, err := Load(); err == nil {
		t.Fatal("expected a missing secret file to fail")
	}
}

func TestParseTrustedProxies(t *testing.T) {
	got, err := ParseTrustedProxies(" 10.0.0.0/8, 192.168.1.5 ,fd00::/8,, ")
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"10.0.0.0/8", "192.168.1.5/32", "fd00::/8"}
	if len(got) != len(want) {
		t.Fatalf("got %v", got)
	}
	for i, prefix := range got {
		if prefix.String() != want[i] {
			t.Fatalf("entry %d = %s, want %s", i, prefix, want[i])
		}
	}
	if got, err := ParseTrustedProxies(""); err != nil || len(got) != 0 {
		t.Fatalf("empty = %v, %v", got, err)
	}
	// An IPv4-mapped entry means the IPv4 address or range: the Server
	// compares IPv4 peers unmapped.
	mapped, err := ParseTrustedProxies("::ffff:10.0.0.1, ::ffff:192.168.0.0/112")
	if err != nil || len(mapped) != 2 || mapped[0].String() != "10.0.0.1/32" || mapped[1].String() != "192.168.0.0/16" {
		t.Fatalf("mapped = %v, %v", mapped, err)
	}
	for _, bad := range []string{"proxy.example", "10.0.0.0/33", "0.0.0.0/0", "::/0", "10.0.0.1, nope", "::ffff:0:0/96", "::ffff:0:0/80"} {
		if _, err := ParseTrustedProxies(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}
