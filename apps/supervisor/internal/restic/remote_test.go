package restic

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"math/big"
	"net"
	"net/netip"
	"os"
	"strconv"
	"testing"
	"time"

	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/wait"
)

// The remote tests run real SFTP and S3-compatible servers in Docker. Set
// TILECAST_RESTIC_DOCKER=1 to run them.

func requireDocker(t *testing.T) {
	t.Helper()
	if os.Getenv("TILECAST_RESTIC_DOCKER") != "1" {
		t.Skip("set TILECAST_RESTIC_DOCKER=1 to run the SFTP and S3 tests")
	}
}

func loopbackResolver(string) ([]netip.Addr, error) {
	return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
}

func TestSFTPRepositoryPinsTheHostKey(t *testing.T) {
	requireDocker(t)
	runner := testRunner(t)
	runner.AllowLoopback = true
	runner.Resolve = loopbackResolver
	ctx := context.Background()
	dir := shortTemp(t)
	private, public, err := GenerateClientKey("tilecast-test")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dir+"/key", private, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dir+"/id.pub", []byte(public+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	container, err := testcontainers.GenericContainer(ctx, testcontainers.GenericContainerRequest{
		ContainerRequest: testcontainers.ContainerRequest{
			Image:        "atmoz/sftp:alpine",
			Cmd:          []string{"backup::1001::upload"},
			ExposedPorts: []string{"22/tcp"},
			Files:        []testcontainers.ContainerFile{{HostFilePath: dir + "/id.pub", ContainerFilePath: "/home/backup/.ssh/keys/id.pub", FileMode: 0o644}},
			WaitingFor:   wait.ForListeningPort("22/tcp").WithStartupTimeout(2 * time.Minute),
		},
		Started: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = container.Terminate(context.Background()) })
	mapped, err := container.MappedPort(ctx, "22/tcp")
	if err != nil {
		t.Fatal(err)
	}
	port, _ := strconv.Atoi(mapped.Port())
	var scanned HostKey
	for attempt := 0; attempt < 20; attempt++ {
		if scanned, err = ScanHostKey(ctx, "127.0.0.1", port, loopbackResolver, true); err == nil {
			break
		}
		time.Sleep(time.Second)
	}
	if err != nil {
		t.Fatalf("ScanHostKey: %v", err)
	}
	sftp := &SFTP{Host: "127.0.0.1", Port: port, User: "backup", Path: "/upload/repo", HostKey: scanned.AuthorizedKey}
	knownHosts, err := sftp.KnownHosts()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dir+"/known_hosts", []byte(knownHosts), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dir+"/password", []byte("correct horse battery staple"), 0o600); err != nil {
		t.Fatal(err)
	}
	repo := Repository{Destination: Destination{Type: BackendSFTP, SFTP: sftp}, PasswordFile: dir + "/password", SSHKeyFile: dir + "/key", KnownHostsFile: dir + "/known_hosts"}
	if _, err := runner.Init(ctx, repo); err != nil {
		t.Fatalf("Init over SFTP: %v", err)
	}
	data := archiveBytes(t, 2<<20)
	summary, err := runner.Backup(ctx, repo, bytes.NewReader(data), testArchive, "tilecast-abc", []string{"tilecast"}, nil)
	if err != nil {
		t.Fatalf("Backup over SFTP: %v", err)
	}
	var restored bytes.Buffer
	if err := runner.Dump(ctx, repo, summary.SnapshotID, testArchive, &restored); err != nil || !bytes.Equal(restored.Bytes(), data) {
		t.Fatalf("Dump over SFTP: %v", err)
	}
	// An unknown host key is refused, never accepted.
	_, otherPublic, _ := GenerateClientKey("other")
	other := *sftp
	other.HostKey = otherPublic
	line, _ := other.KnownHosts()
	if err := os.WriteFile(dir+"/known_hosts", []byte(line), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := runner.RepositoryID(ctx, repo); err == nil {
		t.Fatal("a server with an unconfirmed host key was accepted")
	} else if !errors.Is(err, ErrHostKey) && !errors.Is(err, ErrUnreachable) {
		t.Fatalf("host key mismatch = %v", err)
	}
}

func TestS3RepositoryWithAccessKey(t *testing.T) {
	requireDocker(t)
	runner := testRunner(t)
	runner.AllowLoopback = true
	runner.Resolve = loopbackResolver
	ctx := context.Background()
	dir := shortTemp(t)
	certificate, key := testCertificate(t)
	for name, content := range map[string][]byte{"public.crt": certificate, "private.key": key} {
		if err := os.WriteFile(dir+"/"+name, content, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	runner.CACertFile = dir + "/public.crt"
	container, err := testcontainers.GenericContainer(ctx, testcontainers.GenericContainerRequest{
		ContainerRequest: testcontainers.ContainerRequest{
			// VersityGW is an Apache-2.0 S3 gateway with a POSIX backend.
			Image: "versity/versitygw:latest",
			Cmd: []string{"--access", "tilecasttest", "--secret", "tilecast-secret-key", "--port", ":9000",
				"--cert", "/certs/public.crt", "--key", "/certs/private.key", "posix", "/tmp"},
			ExposedPorts: []string{"9000/tcp"},
			Files: []testcontainers.ContainerFile{
				{HostFilePath: dir + "/public.crt", ContainerFilePath: "/certs/public.crt", FileMode: 0o644},
				{HostFilePath: dir + "/private.key", ContainerFilePath: "/certs/private.key", FileMode: 0o644},
			},
			WaitingFor: wait.ForListeningPort("9000/tcp").WithStartupTimeout(2 * time.Minute),
		},
		Started: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = container.Terminate(context.Background()) })
	mapped, err := container.MappedPort(ctx, "9000/tcp")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dir+"/password", []byte("correct horse battery staple"), 0o600); err != nil {
		t.Fatal(err)
	}
	repo := Repository{
		Destination:  Destination{Type: BackendS3, S3: &S3{Endpoint: "https://127.0.0.1:" + mapped.Port(), Bucket: "tilecast-backups", Prefix: "site-a"}},
		PasswordFile: dir + "/password", S3AccessKeyID: "tilecasttest", S3SecretAccessKey: "tilecast-secret-key",
	}
	var initErr error
	for attempt := 0; attempt < 20; attempt++ {
		if _, initErr = runner.Init(ctx, repo); initErr == nil {
			break
		}
		time.Sleep(time.Second)
	}
	if initErr != nil {
		t.Fatalf("Init over S3: %v", initErr)
	}
	data := archiveBytes(t, 2<<20)
	summary, err := runner.Backup(ctx, repo, bytes.NewReader(data), testArchive, "tilecast-abc", []string{"tilecast"}, nil)
	if err != nil {
		t.Fatalf("Backup over S3: %v", err)
	}
	var restored bytes.Buffer
	if err := runner.Dump(ctx, repo, summary.SnapshotID, testArchive, &restored); err != nil || !bytes.Equal(restored.Bytes(), data) {
		t.Fatalf("Dump over S3: %v", err)
	}
	runner.MetadataTimeout = 20 * time.Second
	wrong := repo
	wrong.S3SecretAccessKey = "not-the-secret"
	if _, err := runner.RepositoryID(ctx, wrong); err == nil {
		t.Fatal("a wrong S3 key was accepted")
	} else if bytes.Contains([]byte(err.Error()), []byte("not-the-secret")) {
		t.Fatalf("the error contains the secret: %v", err)
	}
	// An unavailable endpoint is classified.
	stopped := repo
	stopped.Destination.S3 = &S3{Endpoint: "https://127.0.0.1:1", Bucket: "tilecast-backups"}
	if _, err := runner.RepositoryID(ctx, stopped); err == nil {
		t.Fatal("an unavailable endpoint answered")
	}
}

func testCertificate(t *testing.T) ([]byte, []byte) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "127.0.0.1"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}, KeyUsage: x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, IsCA: true, BasicConstraintsValid: true,
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})
}
