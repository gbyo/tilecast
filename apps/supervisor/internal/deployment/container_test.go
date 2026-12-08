package deployment

import (
	"bytes"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"github.com/compose-spec/compose-go/v2/dotenv"
	"github.com/compose-spec/compose-go/v2/types"
	"pgregory.net/rapid"
)

func TestContainerComposeIsTheCanonicalFile(t *testing.T) {
	_, file, _, _ := runtime.Caller(0)
	canonical, err := os.ReadFile(filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "deploy", "docker", "compose.yml"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(canonical, ContainerCompose) {
		t.Fatal("internal/deployment/container-compose.yml differs from deploy/docker/compose.yml; copy the canonical file")
	}
}

func TestContainerComposeForwardsCustomPlayerReleasePolicy(t *testing.T) {
	const name = "TILECAST_PLAYER_RELEASE_ML_DSA_POLICY"
	const policy = "ML-DSA-65:2800099:fixture-public-key"
	for _, value := range []string{"", policy} {
		project := loadContainerCompose(t, types.Mapping{name: value})
		if got := project.Services["server"].Environment[name]; got == nil || *got != value {
			t.Fatalf("Server %s = %v, want %q", name, got, value)
		}
	}
}

func exportEnvironment(t *testing.T, export ContainerExport) types.Mapping {
	t.Helper()
	if len(export.Blockers) > 0 {
		t.Fatalf("blockers: %v", export.Blockers)
	}
	env, err := dotenv.ParseWithLookup(bytes.NewReader(export.Env), nil)
	if err != nil {
		t.Fatal(err)
	}
	return env
}

func TestExportContainerKeepsTheInstallation(t *testing.T) {
	desired := testDesired()
	desired.Settings = map[string]string{"TILECAST_MEDIA_WORKERS": "4"}
	desired.Email = &EmailSettings{Host: "smtp.example.org", Port: 587, Username: "signs", TLS: "starttls", PasswordSet: true}
	credentials := ContainerSecrets{PostgresPassword: "pw", PresentationNetworkKey: "key", SMTPPassword: " mail pass "}
	export := ExportContainer(desired, credentials)
	env := exportEnvironment(t, export)
	project := loadContainerCompose(t, env)
	server := project.Services["server"]
	if server.Image != export.ServerImage || !strings.Contains(server.Image, "@sha256:") {
		t.Fatalf("image = %s, export = %s", server.Image, export.ServerImage)
	}
	want := map[string]string{
		"TILECAST_PUBLIC_URL": desired.PublicURL, "TILECAST_MEDIA_WORKERS": "4", "TILECAST_PRESENTATION_NETWORK_KEY": "key",
		"TILECAST_SMTP_PASSWORD": " mail pass ", "TILECAST_SMTP_USERNAME": "signs", "TILECAST_MDNS_ENABLED": "false",
		"TILECAST_DATABASE_URL": "postgres://tilecast:pw@postgres:5432/tilecast?sslmode=disable",
	}
	for name, value := range want {
		if got := server.Environment[name]; got == nil || *got != value {
			t.Errorf("%s = %v, want %q", name, got, value)
		}
	}
	if len(server.Ports) != 1 || server.Ports[0].HostIP != "192.168.1.10" || server.Ports[0].Published != "8080" {
		t.Fatalf("ports = %+v", server.Ports)
	}
	if !slices.Contains(export.Acknowledgements, AckContainerBinding) {
		t.Fatalf("acknowledgements = %v", export.Acknowledgements)
	}
	for _, name := range export.Variables {
		if strings.Contains(strings.Join(export.Notes, " "), "pw") && name == "POSTGRES_PASSWORD" {
			t.Fatal("a note shows a credential")
		}
	}
}

func TestExportContainerTrustsOnlyTheTunnelConnector(t *testing.T) {
	export := ExportContainer(withNetwork(tunnel()), ContainerSecrets{PostgresPassword: "pw", TunnelToken: testToken})
	env := exportEnvironment(t, export)
	if got := env["TILECAST_TRUSTED_PROXY_SERVICE"]; got != "cloudflared" {
		t.Fatalf("trusted proxy service = %q, want cloudflared", got)
	}
	project := loadContainerCompose(t, env)
	if got := project.Services["server"].Environment["TILECAST_TRUSTED_PROXY_SERVICE"]; got == nil || *got != "cloudflared" {
		t.Fatalf("Server trusted proxy service = %v, want cloudflared", got)
	}
}

func TestExportContainerRefusesWhatContainerCannotRun(t *testing.T) {
	desired := testDesired()
	desired.Images.Postgres = "docker.io/library/postgres:18-alpine@sha256:" + strings.Repeat("a", 64)
	if export := ExportContainer(desired, ContainerSecrets{PostgresPassword: "pw"}); len(export.Blockers) == 0 || export.Env != nil {
		t.Fatalf("export = %+v", export)
	}
	desired = testDesired()
	desired.Images.Server = "ghcr.io/gbyo/tilecast-server:0.28.0"
	if export := ExportContainer(desired, ContainerSecrets{PostgresPassword: "pw"}); len(export.Blockers) == 0 {
		t.Fatal("an image without a digest was exported")
	}
	if export := ExportContainer(testDesired(), ContainerSecrets{}); len(export.Blockers) == 0 {
		t.Fatal("an export without the database password was accepted")
	}
	for _, password := range []string{"has#fragment", "has?query", "has%20escape", "has@host"} {
		if export := ExportContainer(testDesired(), ContainerSecrets{PostgresPassword: password}); len(export.Blockers) == 0 || export.Env != nil {
			t.Fatal("unsafe database URL was exported")
		}
	}
}

// Whatever the credential values, the environment file reads back the
// same values and never lets one value set another variable.
func TestExportContainerQuotesEveryValue(t *testing.T) {
	rapid.Check(t, func(rt *rapid.T) {
		password := rapid.String().Draw(rt, "password")
		export := ExportContainer(testDesired(), ContainerSecrets{PostgresPassword: password})
		if len(export.Blockers) > 0 {
			if password != "" && !strings.ContainsAny(password, "'\\\x00\r\n") && url.UserPassword("tilecast", password).String() == "tilecast:"+password {
				rt.Fatalf("blocked a writable password: %v", export.Blockers)
			}
			return
		}
		env, err := dotenv.ParseWithLookup(bytes.NewReader(export.Env), nil)
		if err != nil {
			rt.Fatal(err)
		}
		if env["POSTGRES_PASSWORD"] != password {
			rt.Fatalf("password read back as %q", env["POSTGRES_PASSWORD"])
		}
		if len(env) != len(export.Variables) {
			rt.Fatalf("variables %v, file %v", export.Variables, env)
		}
	})
}
