//go:build linux

package integration

// The package test installs the real tilecast-supervisor Debian package
// with the real bootstrap script on a Debian 13 host that boots systemd in
// a privileged container. The host starts without Docker: the installer
// installs Docker CE from download.docker.com. It is opt-in:
//
//	TILECAST_SUPERVISOR_PACKAGE=1 \
//	TILECAST_IT_DEB=/path/to/tilecast-supervisor_0.28.0_arm64.deb \
//	TILECAST_IT_SERVER_IMAGE=tilecast/server:managed-p2 \
//	go test ./internal/integration/ -run TestPackage -v -timeout 45m
//
// The deb and the Server image must match the architecture of the Docker
// Engine. The Server image is served by a local registry that the host
// resolves as ghcr.io with a test certificate authority, so the Supervisor
// runs with its built-in image policy. This is a qualification aid, not a
// VM: it does not exercise a real kernel boot, real network interfaces,
// or a cloud image.

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/moby/moby/api/types/container"
	"github.com/moby/moby/client"
	"github.com/testcontainers/testcontainers-go"
	tcexec "github.com/testcontainers/testcontainers-go/exec"
	"github.com/testcontainers/testcontainers-go/network"
	"github.com/testcontainers/testcontainers-go/wait"

	"github.com/tilecast/tilecast/apps/supervisor/internal/admincli"
)

const systemdHostDockerfile = `FROM debian:trixie
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    systemd systemd-sysv dbus iproute2 ca-certificates procps \
 && rm -rf /var/lib/apt/lists/* \
 && systemctl mask getty@tty1.service console-getty.service
COPY ca.crt /usr/local/share/ca-certificates/tilecast-test-ca.crt
RUN update-ca-certificates \
 && mkdir -p /etc/docker/certs.d/ghcr.io \
 && cp /usr/local/share/ca-certificates/tilecast-test-ca.crt /etc/docker/certs.d/ghcr.io/ca.crt
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
`

type systemdHost struct {
	t         *testing.T
	ctx       context.Context
	container testcontainers.Container
}

func (h *systemdHost) exec(command string, env ...string) (int, string) {
	h.t.Helper()
	code, reader, err := h.container.Exec(h.ctx, []string{"bash", "-c", command}, tcexec.Multiplexed(), tcexec.WithEnv(env))
	if err != nil {
		h.t.Fatalf("exec %q: %v", command, err)
	}
	output, _ := io.ReadAll(reader)
	return code, string(output)
}

func (h *systemdHost) must(command string, env ...string) string {
	h.t.Helper()
	code, output := h.exec(command, env...)
	if code != 0 {
		h.t.Fatalf("%s: exit %d\n%s", command, code, output)
	}
	return output
}

func (h *systemdHost) waitFor(what, command string, timeout time.Duration) string {
	h.t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		code, output := h.exec(command)
		if code == 0 {
			return output
		}
		if time.Now().After(deadline) {
			h.t.Fatalf("%s: %s did not succeed in %v\n%s", what, command, timeout, output)
		}
		time.Sleep(3 * time.Second)
	}
}

// waitForMaintenance retries only requests that the Supervisor rejected
// before starting an operation. A failed or disconnected accepted request
// must not be submitted again (in particular, setup-code is not idempotent).
func (h *systemdHost) waitForMaintenance(command string, timeout time.Duration) string {
	h.t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		code, output := h.exec(command)
		if code == 0 {
			return output
		}
		if code != admincli.ExitBusy || time.Now().After(deadline) {
			h.t.Fatalf("%s: exit %d\n%s", command, code, output)
		}
		time.Sleep(3 * time.Second)
	}
}

func TestPackageInstallOnSystemdHost(t *testing.T) {
	if os.Getenv("TILECAST_SUPERVISOR_PACKAGE") != "1" {
		t.Skip("set TILECAST_SUPERVISOR_PACKAGE=1 to install the package on a systemd host container")
	}
	debPath, sourceImage := os.Getenv("TILECAST_IT_DEB"), os.Getenv("TILECAST_IT_SERVER_IMAGE")
	if debPath == "" || sourceImage == "" {
		t.Skip("set TILECAST_IT_DEB and TILECAST_IT_SERVER_IMAGE")
	}
	installer, err := filepath.Abs("../../../../deploy/managed/install.sh")
	if err != nil {
		t.Fatal(err)
	}
	testcontainers.SkipIfProviderIsNotHealthy(t)
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Minute)
	defer cancel()

	docker, err := client.New(client.FromEnv, client.WithAPIVersionNegotiation())
	if err != nil {
		t.Fatal(err)
	}
	defer docker.Close()

	caPEM, certPEM, keyPEM := testCertificates(t, "ghcr.io")
	net, err := network.New(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = net.Remove(context.Background()) })

	// The registry answers as ghcr.io on the test network.
	registry, err := testcontainers.Run(ctx, "registry:3",
		network.WithNetwork([]string{"ghcr.io"}, net),
		testcontainers.WithExposedPorts("443/tcp"),
		testcontainers.WithEnv(map[string]string{
			"REGISTRY_HTTP_ADDR":            "0.0.0.0:443",
			"REGISTRY_HTTP_TLS_CERTIFICATE": "/certs/tls.crt",
			"REGISTRY_HTTP_TLS_KEY":         "/certs/tls.key",
		}),
		testcontainers.WithFiles(
			testcontainers.ContainerFile{Reader: bytes.NewReader(certPEM), ContainerFilePath: "/certs/tls.crt", FileMode: 0o644},
			testcontainers.ContainerFile{Reader: bytes.NewReader(keyPEM), ContainerFilePath: "/certs/tls.key", FileMode: 0o600},
		),
		testcontainers.WithWaitStrategy(wait.ForLog("listening on").WithStartupTimeout(time.Minute)),
	)
	testcontainers.CleanupContainer(t, registry)
	if err != nil {
		t.Fatal(err)
	}
	registryPort, err := registry.MappedPort(ctx, "443/tcp")
	if err != nil {
		t.Fatal(err)
	}
	pushed := pushToRegistry(t, ctx, docker, sourceImage, fmt.Sprintf("localhost:%d/gbyo/tilecast-server", registryPort.Num()))
	serverImage := "ghcr.io/gbyo/tilecast-server@" + pushed[strings.Index(pushed, "@")+1:]

	buildContext := t.TempDir()
	if err := os.WriteFile(filepath.Join(buildContext, "Dockerfile"), []byte(systemdHostDockerfile), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(buildContext, "ca.crt"), caPEM, 0o644); err != nil {
		t.Fatal(err)
	}
	hostContainer, err := testcontainers.GenericContainer(ctx, testcontainers.GenericContainerRequest{
		ContainerRequest: testcontainers.ContainerRequest{
			FromDockerfile: testcontainers.FromDockerfile{Context: buildContext, KeepImage: true},
			Networks:       []string{net.Name},
			Tmpfs:          map[string]string{"/run": "rw", "/run/lock": "rw", "/tmp": "rw"},
			HostConfigModifier: func(config *container.HostConfig) {
				config.Privileged = true
				config.CgroupnsMode = container.CgroupnsModePrivate
			},
			Mounts: testcontainers.ContainerMounts{
				// Docker and containerd in the host container need a file
				// system that is not overlayfs for their own overlay storage.
				testcontainers.VolumeMount(fmt.Sprintf("tilecast-pkg-docker-%d", time.Now().UnixNano()), "/var/lib/docker"),
				testcontainers.VolumeMount(fmt.Sprintf("tilecast-pkg-containerd-%d", time.Now().UnixNano()), "/var/lib/containerd"),
			},
			Files: []testcontainers.ContainerFile{
				{HostFilePath: debPath, ContainerFilePath: "/root/tilecast-supervisor.deb", FileMode: 0o644},
				{HostFilePath: installer, ContainerFilePath: "/root/install.sh", FileMode: 0o755},
			},
		},
		Started: true,
	})
	testcontainers.CleanupContainer(t, hostContainer, testcontainers.RemoveVolumes())
	if err != nil {
		t.Fatal(err)
	}
	host := &systemdHost{t: t, ctx: ctx, container: hostContainer}
	host.waitFor("systemd boot", `state=$(systemctl is-system-running); [ "$state" = running ] || [ "$state" = degraded ]`, 2*time.Minute)

	install := fmt.Sprintf("bash /root/install.sh --install-docker --yes --package-file /root/tilecast-supervisor.deb --development-images %s,%s", serverImage, postgresImage)
	installEnv := []string{"TILECAST_DEVELOPMENT_VERSION=0.28.0"}

	// Each step builds on the one before it, so the test stops at the first
	// failure and keeps the Supervisor journal for diagnosis.
	step := func(name string, run func(t *testing.T)) {
		if !t.Run(name, run) {
			host.t = t
			_, journal := host.exec("tilecast-admin jobs --json | head -c 20000; systemctl --no-pager --failed; systemctl --no-pager status tilecast-supervisor-server.socket docker.service | head -n 40; journalctl -u tilecast-supervisor -u tilecast-supervisor.socket -u tilecast-supervisor-server.socket -u docker --no-pager -o short-precise | tail -n 150")
			t.Fatalf("stopped after %q\n%s", name, journal)
		}
	}

	var setupCode string
	step("occupied IPv6 port is refused before provisioning", func(t *testing.T) {
		host.t = t
		host.must("systemd-run --unit=tilecast-test-listener /usr/bin/systemd-socket-activate --listen='[::1]:9090' /bin/cat")
		defer host.must("systemctl stop tilecast-test-listener.service")
		host.waitFor("IPv6 listener", `test -n "$(ss -Hltn 'src [::1]:9090')"`, 30*time.Second)
		code, output := host.exec(`source /root/install.sh; RESUME=no; BINDINGS=('[0:0:0:0:0:0:0:1]:9090'); check_ports`)
		if code == 0 || !strings.Contains(output, "already in use") {
			t.Fatalf("port preflight: exit %d, %s", code, output)
		}
		host.must("test ! -e /var/lib/tilecast/supervisor.db")
	})

	step("fresh host without Docker", func(t *testing.T) {
		host.t = t
		if code, _ := host.exec("command -v docker"); code == 0 {
			t.Fatal("the host already has Docker")
		}
		if code, _ := host.exec("command -v curl || command -v jq"); code == 0 {
			t.Fatal("the host already has curl or jq")
		}
		output := host.must(install, installEnv...)
		match := regexp.MustCompile(`Setup code: ([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})`).FindStringSubmatch(output)
		if match == nil {
			t.Fatal("the installer did not print a setup code")
		}
		setupCode = match[1]
		for _, want := range []string{"Docker Engine installed. No account was added to the docker group.", "Tilecast Server is ready.", "Tilecast is installed."} {
			if !strings.Contains(output, want) {
				t.Fatalf("installer output lacks %q", want)
			}
		}
		lan := strings.TrimSpace(host.must(`ip -4 route get 1.1.1.1 | awk '{for (i=1;i<NF;i++) if ($i=="src") {print $(i+1); exit}}'`))
		origin := "http://" + lan + ":8080"
		if saved := strings.TrimSpace(host.must("tilecast-admin status --json | jq -r .deployment.publicUrl")); saved != origin {
			t.Fatalf("saved public URL = %q, want %q", saved, origin)
		}
		if !strings.Contains(output, "Open "+origin+" to create") || strings.Contains(output, "only on loopback") {
			t.Fatal("installer did not advertise the saved LAN origin")
		}
	})

	step("host layout and service", func(t *testing.T) {
		host.t = t
		host.must("systemctl is-active tilecast-supervisor.socket tilecast-supervisor.service docker.service && systemctl is-active tilecast-supervisor-server.socket")
		host.must("systemctl is-enabled tilecast-supervisor.socket tilecast-supervisor.service && systemctl is-enabled tilecast-supervisor-server.socket")
		if got := strings.TrimSpace(host.must("stat -c '%u:%g %a' /run/tilecast/server/server.sock")); got != "0:101 660" {
			t.Fatalf("Server socket ownership and mode = %q, want 0:101 660", got)
		}
		host.must("getent group tilecast-admin")
		if members := strings.TrimSpace(host.must("getent group docker | cut -d: -f4")); members != "" {
			t.Fatalf("docker group members = %q", members)
		}
		modes := host.must("stat -c '%a %U %n' /etc/tilecast/secrets /etc/tilecast/secrets/* /var/lib/tilecast /var/lib/tilecast/supervisor.db /run/tilecast/supervisor.sock")
		for _, line := range strings.Split(strings.TrimSpace(modes), "\n") {
			fields := strings.Fields(line)
			want := map[string]string{"/etc/tilecast/secrets": "700", "/var/lib/tilecast": "700", "/var/lib/tilecast/supervisor.db": "600", "/run/tilecast/supervisor.sock": "660"}[fields[2]]
			if want == "" {
				want = "600"
			}
			if fields[0] != want || fields[1] != "root" {
				t.Fatalf("%s", line)
			}
		}
		var status struct {
			Issues []struct {
				Key      string `json:"key"`
				Severity string `json:"severity"`
			} `json:"issues"`
		}
		if err := json.Unmarshal([]byte(host.must("tilecast-admin status --json")), &status); err != nil {
			t.Fatal(err)
		}
		for _, issue := range status.Issues {
			if issue.Key != "release-unverified" {
				t.Fatalf("unexpected issue %+v", issue)
			}
		}
		environment := host.must(`docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' $(docker ps -q --filter label=com.docker.compose.project=tilecast)`)
		secretsDump := host.must("cat /etc/tilecast/secrets/postgres_password /etc/tilecast/secrets/presentation_network_key")
		for _, secret := range strings.Fields(secretsDump) {
			if strings.Contains(environment, secret) {
				t.Fatal("a secret appeared in a container environment")
			}
		}
		if strings.Contains(host.must("journalctl -u tilecast-supervisor --no-pager"), setupCode) {
			t.Fatal("the setup code appeared in the journal")
		}
	})

	step("host repair remains available without the Server socket", func(t *testing.T) {
		host.t = t
		host.must("systemctl stop tilecast-supervisor.service")
		// systemd refuses to start a socket while its activated service is
		// running. Stop the service and management socket before restoring
		// both listeners in one activation transaction.
		defer host.must("systemctl stop tilecast-supervisor.service tilecast-supervisor.socket && systemctl unmask tilecast-supervisor-server.socket && systemctl start tilecast-supervisor.socket tilecast-supervisor-server.socket tilecast-supervisor.service")
		host.must("systemctl mask --now tilecast-supervisor-server.socket")
		host.must("systemctl start tilecast-supervisor.socket")
		host.must("tilecast-admin status --json | jq -e '.deployment != null'")
		// Startup reconciliation can already own the maintenance slot.
		host.waitForMaintenance("tilecast-admin repair --yes", 2*time.Minute)
		host.must("systemctl is-active tilecast-supervisor.service")
	})

	step("setup requires the code", func(t *testing.T) {
		host.t = t
		post := func(code string) string {
			body := fmt.Sprintf(`{"organizationName":"Package Test","ownerName":"Owner","username":"owner","password":"correct horse battery staple","setupCode":%q}`, code)
			return host.must(fmt.Sprintf("curl -s -o /dev/null -w '%%{http_code}' -H 'Content-Type: application/json' --data '%s' http://127.0.0.1:8080/api/v1/auth/setup", body))
		}
		status := host.must("curl -s http://127.0.0.1:8080/api/v1/auth/status")
		if !strings.Contains(status, `"setupCodeRequired":true`) {
			t.Fatalf("status = %s", status)
		}
		if got := post(""); got != "403" {
			t.Fatalf("without a code: HTTP %s", got)
		}
		if got := post("AAAA-AAAA-AAAA"); got != "403" {
			t.Fatalf("wrong code: HTTP %s", got)
		}
		// Rotate before the Owner exists. The running Server must be
		// recreated and read the new code document, not the old inode.
		serverID := func() string {
			return strings.TrimSpace(host.must("docker ps -q --filter label=com.docker.compose.project=tilecast --filter label=com.docker.compose.service=server"))
		}
		before := serverID()
		// Restoring the sockets restarts the Supervisor, which can start
		// another reconciliation before the setup-code request arrives.
		rotated := host.waitForMaintenance("tilecast-admin setup-code --yes", 3*time.Minute)
		match := regexp.MustCompile(`Setup code: ([0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4})`).FindStringSubmatch(rotated)
		if match == nil || match[1] == setupCode {
			t.Fatal("rotation did not issue a new setup code")
		}
		if after := serverID(); before == "" || after == "" || before == after {
			t.Fatal("rotation did not recreate the running Server")
		}
		if got := post(setupCode); got != "403" {
			t.Fatalf("old code after rotation: HTTP %s", got)
		}
		setupCode = match[1]
		if got := post(strings.ToLower(setupCode)); got != "201" {
			t.Fatalf("correct code: HTTP %s", got)
		}
		if got := post(setupCode); got != "409" {
			t.Fatalf("second use: HTTP %s", got)
		}
	})

	step("rerunning the installer resumes", func(t *testing.T) {
		host.t = t
		origin := strings.TrimSpace(host.must("tilecast-admin status --json | jq -r .deployment.publicUrl"))
		output := host.must(install+" --port 9090 --bind '[::1]:9090' --public-url https://different.example", installEnv...)
		if !strings.Contains(output, "Resuming") || !strings.Contains(output, "sign in") || strings.Contains(output, "Setup code:") {
			t.Fatalf("resume output:\n%s", output)
		}
		if !strings.Contains(output, "Open "+origin+" and sign in.") || strings.Contains(output, "https://different.example") || strings.Contains(output, "only on loopback") {
			t.Fatal("resume did not advertise the saved deployment")
		}
	})

	step("host restart", func(t *testing.T) {
		host.t = t
		timeout := 60 * time.Second
		if err := hostContainer.Stop(ctx, &timeout); err != nil {
			t.Fatal(err)
		}
		if err := hostContainer.Start(ctx); err != nil {
			t.Fatal(err)
		}
		host.waitFor("systemd boot", `state=$(systemctl is-system-running); [ "$state" = running ] || [ "$state" = degraded ]`, 3*time.Minute)
		host.waitFor("Tilecast after restart", "curl -fsS http://127.0.0.1:8080/readyz", 5*time.Minute)
		host.must("systemctl is-active tilecast-supervisor.service")
		if !strings.Contains(host.must("curl -s http://127.0.0.1:8080/api/v1/auth/status"), `"setupRequired":false`) {
			t.Fatal("the organization did not survive the restart")
		}
	})

	step("removal keeps data and reinstall resumes", func(t *testing.T) {
		host.t = t
		t.Log(host.must("DEBIAN_FRONTEND=noninteractive apt-get remove -y tilecast-supervisor 2>&1"))
		if running := strings.TrimSpace(host.must("docker ps -q --filter label=com.docker.compose.project=tilecast")); running != "" {
			t.Fatalf("Tilecast containers still run after removal: %s", running)
		}
		host.must("docker volume inspect tilecast_postgres_data tilecast_tilecast_data")
		host.must("test -s /etc/tilecast/secrets/postgres_password && test -s /var/lib/tilecast/supervisor.db")
		host.must("DEBIAN_FRONTEND=noninteractive apt-get purge -y tilecast-supervisor")
		host.must("test -s /etc/tilecast/secrets/postgres_password && test -s /var/lib/tilecast/supervisor.db")
		host.must("! test -e /usr/bin/tilecast-supervisor")

		output := host.must(install, installEnv...)
		if !strings.Contains(output, "Resuming") {
			t.Fatalf("reinstall output:\n%s", output)
		}
		login := host.must(`curl -s -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' --data '{"username":"owner","password":"correct horse battery staple"}' http://127.0.0.1:8080/api/v1/auth/login`)
		if login != "200" {
			t.Fatalf("the Owner cannot sign in after reinstall: HTTP %s", login)
		}
	})

	step("unsupported host is refused", func(t *testing.T) {
		host.t = t
		code, output := host.exec("sed 's/^VERSION_ID=.*/VERSION_ID=\"11\"/' /etc/os-release > /tmp/os-release && mount --bind /tmp/os-release /etc/os-release && bash /root/install.sh --yes; status=$?; umount /etc/os-release; exit $status")
		if code == 0 || !strings.Contains(output, "is not supported") {
			t.Fatalf("exit %d\n%s", code, output)
		}
	})
}

// testCertificates returns a CA and a server certificate for name.
func testCertificates(t *testing.T, name string) (caPEM, certPEM, keyPEM []byte) {
	t.Helper()
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	caTemplate := &x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: "Tilecast package test CA"},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(24 * time.Hour),
		IsCA:                  true,
		KeyUsage:              x509.KeyUsageCertSign,
		BasicConstraintsValid: true,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, caTemplate, caTemplate, &caKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	ca, _ := x509.ParseCertificate(caDER)
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	certDER, err := x509.CreateCertificate(rand.Reader, &x509.Certificate{
		SerialNumber: big.NewInt(2),
		Subject:      pkix.Name{CommonName: name},
		DNSNames:     []string{name, "localhost"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}, ca, &key.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: caDER}),
		pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: certDER}),
		pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})
}
