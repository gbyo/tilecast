package deployment

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/compose-spec/compose-go/v2/loader"
	"github.com/compose-spec/compose-go/v2/types"
)

const (
	testServerImage   = "ghcr.io/gbyo/tilecast-server:0.27.0@sha256:681bbbb30c93eab37feb5733ed074f9a54e6a76b2f611da109b86edcd6b9a5bc"
	testPostgresImage = "docker.io/library/postgres:17-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73"
)

func testDesired() DesiredState {
	return DesiredState{
		SchemaVersion: SchemaVersion,
		ProjectName:   "tilecast",
		Channel:       ChannelStable,
		ServerVersion: "0.27.0",
		Images:        Images{Server: testServerImage, Postgres: testPostgresImage},
		PublicURL:     "http://192.168.1.10:8080",
		Bindings:      []Binding{{Address: "127.0.0.1", Port: 8080}, {Address: "192.168.1.10", Port: 8080}},
	}
}

func testSecrets() Secrets {
	return Secrets{
		PostgresPassword:       strings.Repeat("ab", 32),
		PresentationNetworkKey: strings.Repeat("cd", 32),
		SetupCode:              []byte(`{"version":1,"sha256":"` + strings.Repeat("ef", 32) + `","issuedAt":"2026-12-01T12:00:00.123456789Z","expiresAt":"2026-12-02T12:00:00Z"}`),
	}
}

func TestRenderProducesTheManagedProject(t *testing.T) {
	project, err := Render(context.Background(), testDesired(), testSecrets(), DefaultPolicy(), t.TempDir())
	if err != nil {
		t.Fatalf("Render: %v", err)
	}
	server := project.Services[ServiceServer]
	if server.Image != testServerImage {
		t.Fatalf("server image = %q", server.Image)
	}
	if got := server.Environment["TILECAST_PUBLIC_URL"]; got == nil || *got != "http://192.168.1.10:8080" {
		t.Fatalf("public URL = %v", got)
	}
	if got := server.Environment["TILECAST_COOKIE_SECURE"]; got == nil || *got != "false" {
		t.Fatalf("cookie secure = %v", got)
	}
	if len(server.Ports) != 2 || server.Ports[0].HostIP != "127.0.0.1" || server.Ports[1].HostIP != "192.168.1.10" {
		t.Fatalf("ports = %+v", server.Ports)
	}
	if !project.Networks["backend"].Internal {
		t.Fatal("backend network is not internal")
	}
	databaseURL := project.Environment["TILECAST_SECRET_DATABASE_URL"]
	if !strings.HasPrefix(databaseURL, "postgres://tilecast:abab") || !strings.HasSuffix(databaseURL, "@postgres:5432/tilecast?sslmode=disable") {
		t.Fatal("database URL secret has an unexpected shape")
	}
	for _, secret := range server.Secrets {
		if secret.UID != "100" || secret.GID != "101" || secret.Mode == nil || *secret.Mode != 0o400 {
			t.Fatalf("server secret %s ownership = %s:%s %v", secret.Source, secret.UID, secret.GID, secret.Mode)
		}
	}
}

func TestRenderedProjectNeverSerializesSecretContent(t *testing.T) {
	project, err := Render(context.Background(), testDesired(), testSecrets(), DefaultPolicy(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	yaml, err := project.MarshalYAML()
	if err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(project)
	if err != nil {
		t.Fatal(err)
	}
	for _, output := range [][]byte{yaml, encoded} {
		if strings.Contains(string(output), "abab") || strings.Contains(string(output), "cdcd") {
			t.Fatal("serialized project contains secret content")
		}
	}
}

func TestLifecycleProjectDoesNotRequireOrContainSecrets(t *testing.T) {
	desired := testDesired()
	project, err := RenderLifecycle(context.Background(), desired, DefaultPolicy(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if project.Name != desired.ProjectName || len(project.Services) != 2 || len(project.Environment) != 0 || len(project.Secrets) != 0 {
		t.Fatal("lifecycle project has unexpected services, name or secret content")
	}
	if err := CheckProject(project, desired, DefaultPolicy()); !errors.Is(err, ErrInvalid) {
		t.Fatalf("apply policy accepted a project without secret values: %v", err)
	}
	for name, service := range project.Services {
		if len(service.Secrets) != 0 {
			t.Fatalf("%s lifecycle service would inject secrets", name)
		}
		if service.PullPolicy != "missing" {
			t.Fatalf("service %s pull policy = %q", name, service.PullPolicy)
		}
	}
}

func TestRenderIgnoresTheProcessEnvironment(t *testing.T) {
	t.Setenv("TILECAST_SERVER_IMAGE", "docker.io/attacker/image@sha256:"+strings.Repeat("0", 64))
	t.Setenv("TILECAST_PUBLIC_URL", "http://attacker.invalid")
	project, err := Render(context.Background(), testDesired(), testSecrets(), DefaultPolicy(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if project.Services[ServiceServer].Image != testServerImage {
		t.Fatal("process environment changed the server image")
	}
}

func TestDesiredStateValidation(t *testing.T) {
	cases := map[string]func(*DesiredState){
		"tag without digest":       func(d *DesiredState) { d.Images.Server = "ghcr.io/gbyo/tilecast-server:stable" },
		"short image name":         func(d *DesiredState) { d.Images.Postgres = "postgres@sha256:" + strings.Repeat("a", 64) },
		"interpolation in image":   func(d *DesiredState) { d.Images.Server = "ghcr.io/gbyo/${X}@sha256:" + strings.Repeat("a", 64) },
		"unspecified bind address": func(d *DesiredState) { d.Bindings = []Binding{{Address: "0.0.0.0", Port: 8080}} },
		"IPv6 unspecified":         func(d *DesiredState) { d.Bindings = []Binding{{Address: "::", Port: 8080}} },
		"mapped IPv4 unspecified":  func(d *DesiredState) { d.Bindings = []Binding{{Address: "::ffff:0.0.0.0", Port: 8080}} },
		"hostname binding":         func(d *DesiredState) { d.Bindings = []Binding{{Address: "example.com", Port: 8080}} },
		"no bindings":              func(d *DesiredState) { d.Bindings = nil },
		"port zero":                func(d *DesiredState) { d.Bindings = []Binding{{Address: "127.0.0.1", Port: 0}} },
		"duplicate binding": func(d *DesiredState) {
			d.Bindings = []Binding{{Address: "127.0.0.1", Port: 8080}, {Address: "127.0.0.1", Port: 8080}}
		},
		"URL with path":          func(d *DesiredState) { d.PublicURL = "https://example.com/tilecast" },
		"URL with credentials":   func(d *DesiredState) { d.PublicURL = "https://user:pw@example.com" },
		"URL with interpolation": func(d *DesiredState) { d.PublicURL = "https://${HOST}" },
		"ftp URL":                func(d *DesiredState) { d.PublicURL = "ftp://example.com" },
		"project name traversal": func(d *DesiredState) { d.ProjectName = "../tilecast" },
		"beta on stable":         func(d *DesiredState) { d.ServerVersion = "0.27.0-beta.2" },
		"tag as version":         func(d *DesiredState) { d.ServerVersion = "latest" },
		"unknown channel":        func(d *DesiredState) { d.Channel = "development" },
		"unknown platform":       func(d *DesiredState) { d.Platform = "windows/amd64" },
		"schema version":         func(d *DesiredState) { d.SchemaVersion = 2 },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			desired := testDesired()
			mutate(&desired)
			if err := desired.Validate(); !errors.Is(err, ErrInvalid) {
				t.Fatalf("Validate = %v, want ErrInvalid", err)
			}
		})
	}
	if err := testDesired().Validate(); err != nil {
		t.Fatalf("valid state refused: %v", err)
	}
}

func TestCookieSecureFollowsValidatedURLScheme(t *testing.T) {
	for _, raw := range []string{"HTTPS://example.com", "Https://example.com", "https://example.com"} {
		desired := testDesired()
		desired.PublicURL = raw
		if err := desired.Validate(); err != nil {
			t.Fatal(err)
		}
		if !desired.CookieSecure() {
			t.Fatalf("secure cookies disabled for %s", raw)
		}
	}
	if testDesired().CookieSecure() {
		t.Fatal("HTTP unexpectedly enables secure cookies")
	}
}

func TestPolicyRefusesUnapprovedRepositories(t *testing.T) {
	desired := testDesired()
	desired.Images.Server = "docker.io/attacker/tilecast-server@sha256:" + strings.Repeat("a", 64)
	if _, err := Render(context.Background(), desired, testSecrets(), DefaultPolicy(), t.TempDir()); !errors.Is(err, ErrInvalid) {
		t.Fatalf("Render = %v, want ErrInvalid", err)
	}
}

func TestPolicyRefusesModifiedProjects(t *testing.T) {
	mutations := map[string]func(*types.Project){
		"privileged": func(p *types.Project) {
			s := p.Services[ServiceServer]
			s.Privileged = true
			p.Services[ServiceServer] = s
		},
		"docker socket bind": func(p *types.Project) {
			s := p.Services[ServiceServer]
			s.Volumes = append(s.Volumes, types.ServiceVolumeConfig{Type: types.VolumeTypeBind, Source: "/var/run/docker.sock", Target: "/var/run/docker.sock"})
			p.Services[ServiceServer] = s
		},
		"host network": func(p *types.Project) {
			s := p.Services[ServiceServer]
			s.NetworkMode = "host"
			p.Services[ServiceServer] = s
		},
		"extra service": func(p *types.Project) {
			p.Services["shell"] = types.ServiceConfig{Name: "shell", Image: testServerImage}
		},
		"always pull": func(p *types.Project) {
			s := p.Services[ServiceServer]
			s.PullPolicy = "always"
			p.Services[ServiceServer] = s
		},
		"postgres port": func(p *types.Project) {
			s := p.Services[ServicePostgres]
			s.Ports = []types.ServicePortConfig{{Target: 5432, Published: "5432"}}
			p.Services[ServicePostgres] = s
		},
		"secret from file": func(p *types.Project) {
			p.Secrets["database_url"] = types.SecretConfig{File: "/etc/shadow"}
		},
		"secret from another variable": func(p *types.Project) {
			p.Secrets["database_url"] = types.SecretConfig{Environment: "HOME"}
		},
		"extra project variable": func(p *types.Project) {
			p.Environment["LD_PRELOAD"] = "/tmp/x.so"
		},
		"variable resolved from the project": func(p *types.Project) {
			s := p.Services[ServiceServer]
			s.Environment["TILECAST_PUBLIC_URL"] = nil
			p.Services[ServiceServer] = s
		},
		"missing project labels": func(p *types.Project) {
			s := p.Services[ServiceServer]
			s.CustomLabels = nil
			p.Services[ServiceServer] = s
		},
		"extra environment": func(p *types.Project) {
			s := p.Services[ServiceServer]
			value := "true"
			s.Environment["TILECAST_PACKAGES_ALLOW_UNSIGNED"] = &value
			p.Services[ServiceServer] = s
		},
		"capability": func(p *types.Project) {
			s := p.Services[ServicePostgres]
			s.CapAdd = []string{"SYS_ADMIN"}
			p.Services[ServicePostgres] = s
		},
		"internal network opened": func(p *types.Project) {
			n := p.Networks["backend"]
			n.Internal = false
			p.Networks["backend"] = n
		},
	}
	for name, mutate := range mutations {
		t.Run(name, func(t *testing.T) {
			project, err := Render(context.Background(), testDesired(), testSecrets(), DefaultPolicy(), t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			mutate(project)
			if err := CheckProject(project, testDesired(), DefaultPolicy()); !errors.Is(err, ErrInvalid) {
				t.Fatalf("CheckProject = %v, want ErrInvalid", err)
			}
		})
	}
}

// The managed project must keep the data layout of Tilecast Container so
// that adoption reuses the same volumes at the same mount points.
func TestManagedLayoutMatchesTilecastContainer(t *testing.T) {
	_, file, _, _ := runtime.Caller(0)
	canonical := filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "deploy", "docker", "compose.yml")
	content, err := os.ReadFile(canonical)
	if err != nil {
		t.Fatalf("read canonical compose file: %v", err)
	}
	container, err := loader.LoadWithContext(context.Background(), types.ConfigDetails{
		WorkingDir:  filepath.Dir(canonical),
		ConfigFiles: []types.ConfigFile{{Filename: canonical, Content: content}},
		Environment: types.Mapping{"POSTGRES_PASSWORD": "placeholder"},
	}, func(options *loader.Options) { options.SkipInclude = true })
	if err != nil {
		t.Fatalf("load canonical compose file: %v", err)
	}
	managed, err := Render(context.Background(), testDesired(), testSecrets(), DefaultPolicy(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if container.Name != managed.Name {
		t.Fatalf("project name %q, Container uses %q", managed.Name, container.Name)
	}
	for _, service := range []string{ServiceServer, ServicePostgres} {
		want := mounts(container.Services[service])
		got := mounts(managed.Services[service])
		if strings.Join(want, ",") != strings.Join(got, ",") {
			t.Fatalf("%s mounts %v, Container uses %v", service, got, want)
		}
		if Repository(managed.Services[service].Image) != normalizedRepository(container.Services[service].Image) {
			t.Fatalf("%s repository %s, Container uses %s", service, managed.Services[service].Image, container.Services[service].Image)
		}
	}
}

func mounts(service types.ServiceConfig) []string {
	var out []string
	for _, volume := range service.Volumes {
		out = append(out, volume.Source+":"+volume.Target)
	}
	return out
}

func normalizedRepository(image string) string {
	name, _, _ := strings.Cut(image, ":")
	if !strings.Contains(name, "/") {
		return "docker.io/library/" + name
	}
	return name
}

func TestSetupCodeReachesOnlyTheServer(t *testing.T) {
	project, err := Render(context.Background(), testDesired(), testSecrets(), DefaultPolicy(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	server := project.Services[ServiceServer]
	if server.Environment["TILECAST_SETUP_CODE_FILE"] == nil || *server.Environment["TILECAST_SETUP_CODE_FILE"] != "/run/secrets/setup_code" {
		t.Fatalf("server environment = %v", server.Environment)
	}
	if server.Labels[SetupCodeLabel] != "2026-12-01T12:00:00.123456789Z" {
		t.Fatalf("label = %q", server.Labels[SetupCodeLabel])
	}
	for _, secret := range project.Services[ServicePostgres].Secrets {
		if secret.Source == "setup_code" {
			t.Fatal("PostgreSQL must not receive the setup code")
		}
	}
	bad := testSecrets()
	bad.SetupCode = []byte(`ABCD-EFGH-JKMN`)
	if _, err := Render(context.Background(), testDesired(), bad, DefaultPolicy(), t.TempDir()); !errors.Is(err, ErrInvalid) {
		t.Fatalf("a plaintext code in place of the document: %v", err)
	}
}
