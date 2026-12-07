package adoption

import (
	"crypto/mldsa"
	"encoding/base64"
	"encoding/json"
	"net/netip"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/go-cmp/cmp"
	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"pgregory.net/rapid"
)

const (
	testPassword    = "0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0"
	testKeyBase64   = "q83vASNFZ4mrze8BI0VniavN7wEjRWeJq83vASNFZ4k="
	testServerImage = "ghcr.io/gbyo/tilecast-server:0.28.0@sha256:681bbbb30c93eab37feb5733ed074f9a54e6a76b2f611da109b86edcd6b9a5bc"
	testPGImage     = "docker.io/library/postgres:17-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73"
	testTunnelImage = "docker.io/cloudflare/cloudflared:2026.11.2@sha256:55c7e3e8d89d5e8d20b75a82f3602cbf98e06db406e73e282073cfdc5a9a3af6"
	testInstallID   = "6f3e8d0a-3f53-4b1c-9b42-7f4f3c1f2a10"
)

var serverImageEnv = []string{"PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"}

// containerFixture is a canonical Tilecast Container installation as
// deploy/docker/compose.yml creates it.
func containerFixture() Snapshot {
	labels := func(service string) map[string]string {
		return map[string]string{labelProject: "tilecast", labelService: service, "com.docker.compose.config-hash": "abc"}
	}
	server := Container{
		ID: "server1", Name: "tilecast-server-1", Project: "tilecast", Service: "server",
		Image: "ghcr.io/gbyo/tilecast-server:stable", ImageID: "sha256:server",
		RepoDigests: []string{"ghcr.io/gbyo/tilecast-server@sha256:681bbbb30c93eab37feb5733ed074f9a54e6a76b2f611da109b86edcd6b9a5bc"},
		Labels:      labels("server"),
		Env: append(slices.Clone(serverImageEnv),
			"TILECAST_ENV=production", "TILECAST_HTTP_ADDR=:8080",
			"TILECAST_DATABASE_URL=postgres://tilecast:"+testPassword+"@postgres:5432/tilecast?sslmode=disable",
			"TILECAST_PUBLIC_URL=http://192.168.1.20:8080", "TILECAST_COOKIE_SECURE=false",
			"TILECAST_SESSION_TTL=24h", "TILECAST_PRESENTATION_NETWORK_KEY="+testKeyBase64,
			"TILECAST_SECRETS_KEY_FILE=/data/secrets/kek.json", "TILECAST_WEBAUTHN_RP_ID=", "TILECAST_LOG_LEVEL=info", "TILECAST_MDNS_ENABLED=false",
			"TILECAST_MEDIA_ROOT=/data/media", "TILECAST_MEDIA_WORKERS=4", "TILECAST_FFMPEG_PATH=/usr/bin/ffmpeg",
			"TILECAST_FFPROBE_PATH=/usr/bin/ffprobe", "TILECAST_UPDATE_ROOT=/data/updates",
			"TILECAST_GITHUB_TOKEN=", "TILECAST_RELEASE_PUBLISH_TOKEN=", "TILECAST_SMTP_HOST=",
			"TILECAST_SMTP_PORT=587", "TILECAST_SMTP_PASSWORD=", "TILECAST_SMTP_TLS=starttls"),
		ImageEnv:        serverImageEnv,
		ImageEntrypoint: []string{serverEntrypoint},
		ImageUser:       "tilecast",
		Running:         true, Health: "",
		RestartPolicy: "unless-stopped",
		Mounts:        []Mount{{Type: "volume", Name: "tilecast_tilecast_data", Destination: "/data"}},
		Ports:         []Port{{HostIP: "0.0.0.0", HostPort: 8080, ContainerPort: 8080, Protocol: "tcp"}, {HostIP: "::", HostPort: 8080, ContainerPort: 8080, Protocol: "tcp"}},
		Networks:      []string{"tilecast_default"},
	}
	postgres := Container{
		ID: "pg1", Name: "tilecast-postgres-1", Project: "tilecast", Service: "postgres",
		Image: "postgres:17-alpine", ImageID: "sha256:pg", Labels: labels("postgres"),
		Env:      []string{"PG_MAJOR=17", "POSTGRES_DB=tilecast", "POSTGRES_USER=tilecast", "POSTGRES_PASSWORD=" + testPassword},
		ImageEnv: []string{"PG_MAJOR=17"}, ImageEntrypoint: []string{"docker-entrypoint.sh"}, ImageCmd: []string{"postgres"},
		Running: true, Health: "healthy",
		Mounts:   []Mount{{Type: "volume", Name: "tilecast_postgres_data", Destination: "/var/lib/postgresql/data"}},
		Networks: []string{"tilecast_default"},
	}
	return Snapshot{
		TakenAt:    time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC),
		Containers: []Container{server, postgres},
		Volumes: []Volume{
			{Name: "tilecast_postgres_data", Driver: "local", Labels: map[string]string{labelProject: "tilecast", labelVolume: "postgres_data"}, InUseBy: []string{"pg1"}, SizeBytes: 50 << 20},
			{Name: "tilecast_tilecast_data", Driver: "local", Labels: map[string]string{labelProject: "tilecast", labelVolume: "tilecast_data"}, InUseBy: []string{"server1"}, SizeBytes: 2 << 30},
		},
	}
}

func testInputs() Inputs {
	return Inputs{
		Project: "tilecast",
		Network: NetworkInput{HostAddresses: []netip.Addr{netip.MustParseAddr("192.168.1.20"), netip.MustParseAddr("fe80::1")}},
		Release: &Release{
			Version: "0.28.0", Channel: "stable", ServerImage: testServerImage, PostgresImage: testPGImage, TunnelImage: testTunnelImage,
			Record:           deployment.ReleaseRecord{Verified: true, Commit: strings.Repeat("a", 40), ServerSigner: "https://github.com/gbyo/tilecast/.github/workflows/release.yml@refs/heads/main", VerifiedAt: time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)},
			MinimumAdoptable: true,
		},
		Identity:       &Identity{InstallationID: testInstallID, OrganizationName: "Library", Claimed: true},
		Platform:       "linux/amd64",
		MinimumVersion: "0.28.0",
		FreeBytes:      100 << 30,
		Now:            time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC),
	}
}

func plan(t *testing.T, snapshot Snapshot, inputs Inputs) Plan {
	t.Helper()
	discovery := Discover(snapshot, deployment.DefaultPolicy(), "tilecast")
	return BuildPlan(snapshot, discovery, inputs)
}

func codes(issues []Issue) []string {
	var out []string
	for _, issue := range issues {
		out = append(out, issue.Code)
	}
	return out
}

func TestCanonicalContainerInstallationIsAdoptable(t *testing.T) {
	result := plan(t, containerFixture(), testInputs())
	if !result.Ready {
		t.Fatalf("plan is not ready: %+v", result.Blockers)
	}
	want := deployment.DesiredState{
		SchemaVersion: deployment.SchemaVersion,
		ProjectName:   "tilecast",
		Channel:       "stable",
		ServerVersion: "0.28.0",
		Images:        deployment.Images{Server: testServerImage, Postgres: testPGImage, Tunnel: testTunnelImage},
		Platform:      "linux/amd64",
		Release:       testInputs().Release.Record,
		Settings:      map[string]string{"TILECAST_MEDIA_WORKERS": "4"},
	}.WithNetwork(deployment.Network{
		RecoveryPort: 8080,
		Local:        deployment.LocalAccess{Enabled: true, Address: "192.168.1.20", Port: 8080},
		Remote:       deployment.RemoteAccess{Mode: deployment.RemoteNone},
	})
	if diff := cmp.Diff(&want, result.Desired); diff != "" {
		t.Fatalf("desired state differs (-want +got):\n%s", diff)
	}
	if got := ackIDs(result.Translation.Acknowledgements); !slices.Equal(got, []string{AckNarrowBinding}) {
		t.Fatalf("acknowledgements = %v", got)
	}
	if result.Target.StudioOrigin != "http://192.168.1.20:8080" {
		t.Fatalf("Studio origin = %s", result.Target.StudioOrigin)
	}
	if len(result.Volumes) != 2 || result.Volumes[0].Action != "reuse in place" {
		t.Fatalf("volumes = %+v", result.Volumes)
	}
	again := plan(t, containerFixture(), testInputs())
	if again.Fingerprint != result.Fingerprint {
		t.Fatal("the same host produced a different fingerprint")
	}
}

func ackIDs(acks []Acknowledgement) []string {
	var out []string
	for _, ack := range acks {
		out = append(out, ack.ID)
	}
	return out
}

func TestPlanCredentialsAreMovedNotShown(t *testing.T) {
	snapshot := containerFixture()
	result := plan(t, snapshot, testInputs())
	credentials, err := CredentialsFor(snapshot, result.Candidate, testInputs().Network)
	if err != nil {
		t.Fatal(err)
	}
	if credentials.PostgresPassword != testPassword || len(credentials.PresentationNetworkKey) != 64 {
		t.Fatalf("credentials were not extracted: %d %d", len(credentials.PostgresPassword), len(credentials.PresentationNetworkKey))
	}
	encoded, _ := json.Marshal(result)
	for _, secret := range []string{testPassword, testKeyBase64, credentials.PresentationNetworkKey} {
		if strings.Contains(string(encoded), secret) {
			t.Fatal("the encoded plan contains a credential")
		}
	}
}

func TestPlanBlockers(t *testing.T) {
	cases := map[string]struct {
		mutate func(*Snapshot, *Inputs)
		want   string
	}{
		"bind-mounted media": {func(s *Snapshot, _ *Inputs) {
			s.Containers[0].Mounts = []Mount{{Type: "bind", Source: "/srv/tilecast", Destination: "/data"}}
		}, "bind_mounted_data"},
		"external database": {func(s *Snapshot, _ *Inputs) {
			s.Containers = s.Containers[:1]
		}, "external_database"},
		"custom image": {func(s *Snapshot, _ *Inputs) {
			s.Containers[0].Image = "registry.example.org/tilecast:custom"
		}, "unsupported_image"},
		"custom entrypoint": {func(s *Snapshot, _ *Inputs) {
			s.Containers[0].Entrypoint = []string{serverEntrypoint, "--debug"}
		}, "custom_entrypoint"},
		"privileged": {func(s *Snapshot, _ *Inputs) {
			s.Containers[0].Privileged = true
		}, "privileged_service"},
		"extra service": {func(s *Snapshot, _ *Inputs) {
			s.Containers = append(s.Containers, Container{ID: "x", Name: "tilecast-redis-1", Project: "tilecast", Image: "redis:7"})
		}, "extra_service"},
		"postgres major": {func(s *Snapshot, _ *Inputs) {
			s.Containers[1].Env[0] = "PG_MAJOR=16"
		}, "postgres_major"},
		"unverified release": {func(_ *Snapshot, i *Inputs) {
			i.Release = nil
		}, "server_update_required"},
		"too old": {func(_ *Snapshot, i *Inputs) {
			i.Release.MinimumAdoptable = false
		}, "server_update_required"},
		"weak password": {func(s *Snapshot, _ *Inputs) {
			s.Containers[1].Env[3] = "POSTGRES_PASSWORD=short"
			s.Containers[0].Env = replaceEnv(s.Containers[0].Env, "TILECAST_DATABASE_URL", "postgres://tilecast:short@postgres:5432/tilecast?sslmode=disable")
		}, "weak_database_password"},
		"password mismatch": {func(s *Snapshot, _ *Inputs) {
			s.Containers[0].Env = replaceEnv(s.Containers[0].Env, "TILECAST_DATABASE_URL", "postgres://tilecast:"+strings.Repeat("x", 40)+"@postgres:5432/tilecast?sslmode=disable")
		}, "custom_database_url"},
		"external database url": {func(s *Snapshot, _ *Inputs) {
			s.Containers[0].Env = replaceEnv(s.Containers[0].Env, "TILECAST_DATABASE_URL", "postgres://tilecast:"+testPassword+"@db.example.org:5432/tilecast?sslmode=require")
		}, "custom_database_url"},
		"unknown setting": {func(s *Snapshot, _ *Inputs) {
			s.Containers[0].Env = append(s.Containers[0].Env, "TILECAST_EXPERIMENT=1")
		}, "unknown_setting"},
		"file secret": {func(s *Snapshot, _ *Inputs) {
			s.Containers[0].Env = append(s.Containers[0].Env, "TILECAST_SMTP_PASSWORD_FILE=/run/secrets/smtp")
		}, "file_secret"},
		"custom secrets key file": {func(s *Snapshot, _ *Inputs) {
			s.Containers[0].Env = replaceEnv(s.Containers[0].Env, "TILECAST_SECRETS_KEY_FILE", "/srv/kek.json")
		}, "custom_fixed_setting"},
		"custom root": {func(s *Snapshot, _ *Inputs) {
			s.Containers[0].Env = replaceEnv(s.Containers[0].Env, "TILECAST_MEDIA_ROOT", "/media")
		}, "custom_fixed_setting"},
		"not running": {func(s *Snapshot, _ *Inputs) {
			s.Containers[0].Running = false
		}, "source_not_running"},
		"not set up": {func(_ *Snapshot, i *Inputs) {
			i.Identity = &Identity{}
		}, "not_set_up"},
		"no space": {func(_ *Snapshot, i *Inputs) {
			i.FreeBytes = 1 << 20
		}, "insufficient_storage"},
		"published database": {func(s *Snapshot, _ *Inputs) {
			s.Containers[1].Ports = []Port{{HostPort: 5432, ContainerPort: 5432, Protocol: "tcp"}}
		}, "published_database"},
		"ambiguous address": {func(_ *Snapshot, i *Inputs) {
			i.Network.HostAddresses = append(i.Network.HostAddresses, netip.MustParseAddr("10.0.0.5"), netip.MustParseAddr("10.0.0.6"))
			i.Network.HostAddresses = slices.DeleteFunc(i.Network.HostAddresses, func(a netip.Addr) bool { return a.String() == "192.168.1.20" })
		}, "choose_local_address"},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			snapshot := containerFixture()
			inputs := testInputs()
			release := *inputs.Release
			inputs.Release = &release
			tc.mutate(&snapshot, &inputs)
			result := plan(t, snapshot, inputs)
			if result.Ready {
				t.Fatal("plan is ready")
			}
			if !slices.Contains(codes(result.Blockers), tc.want) {
				t.Fatalf("blockers %v do not contain %s", codes(result.Blockers), tc.want)
			}
		})
	}
}

func replaceEnv(env []string, key, value string) []string {
	out := slices.Clone(env)
	for i, entry := range out {
		if strings.HasPrefix(entry, key+"=") {
			out[i] = key + "=" + value
		}
	}
	return out
}

func TestDiscoveryClassifiesTheHost(t *testing.T) {
	snapshot := containerFixture()
	// A second Tilecast installation in another project.
	other := containerFixture()
	for i := range other.Containers {
		other.Containers[i].ID += "-b"
		other.Containers[i].Project = "signage"
	}
	snapshot.Containers = append(snapshot.Containers, other.Containers...)
	// A project that is not Tilecast.
	snapshot.Containers = append(snapshot.Containers, Container{ID: "web", Name: "blog-web-1", Project: "blog", Image: "nginx:1"})
	// A volume left by a removed installation.
	snapshot.Volumes = append(snapshot.Volumes, Volume{Name: "old_postgres_data", Labels: map[string]string{labelProject: "old", labelVolume: "postgres_data"}, SizeBytes: -1})

	discovery := Discover(snapshot, deployment.DefaultPolicy(), "tilecast")
	if len(discovery.Candidates) != 2 {
		t.Fatalf("candidates = %+v", discovery.Candidates)
	}
	for _, candidate := range discovery.Candidates {
		if !slices.Contains(codes(candidate.Blockers), "multiple_installations") {
			t.Errorf("%s: blockers %v", candidate.Project, codes(candidate.Blockers))
		}
	}
	if len(discovery.OrphanedVolumes) != 1 || discovery.OrphanedVolumes[0].Name != "old_postgres_data" {
		t.Fatalf("orphans = %+v", discovery.OrphanedVolumes)
	}

	// A name alone never makes a container Tilecast.
	impostor := Snapshot{Containers: []Container{{ID: "i", Name: "tilecast-server-1", Project: "tilecast", Image: "ghcr.io/gbyo/tilecast-server:stable", Running: true}}}
	discovery = Discover(impostor, deployment.DefaultPolicy(), "tilecast")
	if len(discovery.Candidates) != 1 || discovery.Candidates[0].Kind != KindConflict {
		t.Fatalf("impostor = %+v", discovery.Candidates)
	}

	managed := containerFixture()
	for i := range managed.Containers {
		managed.Containers[i].Labels[deployment.ManagedLabel] = "true"
	}
	discovery = Discover(managed, deployment.DefaultPolicy(), "tilecast")
	if discovery.Candidates[0].Kind != KindManaged {
		t.Fatalf("managed = %+v", discovery.Candidates[0])
	}
	if result := BuildPlan(managed, discovery, testInputs()); !slices.Contains(codes(result.Blockers), "already_managed") {
		t.Fatalf("managed plan blockers = %v", codes(result.Blockers))
	}
}

func TestNetworkTranslation(t *testing.T) {
	cases := map[string]struct {
		hostIP, publicURL string
		tunnel            bool
		mdns              bool
		wantMode          string
		wantLocal         string
		wantHostname      string
		wantOrigin        string
		wantAcks          []string
		wantBlocker       string
	}{
		"specific private address": {hostIP: "192.168.1.20", publicURL: "http://192.168.1.20:8080", wantMode: deployment.RemoteNone, wantLocal: "192.168.1.20", wantOrigin: "http://192.168.1.20:8080"},
		"loopback only":            {hostIP: "127.0.0.1", publicURL: "http://localhost:8080", wantMode: deployment.RemoteNone, wantOrigin: "http://127.0.0.1:8080"},
		"default localhost":        {hostIP: "0.0.0.0", publicURL: "", wantMode: deployment.RemoteNone, wantLocal: "192.168.1.20", wantOrigin: "http://192.168.1.20:8080", wantAcks: []string{AckNarrowBinding, AckStudioOrigin}},
		"local hostname":           {hostIP: "192.168.1.20", publicURL: "http://signage.local:8080", wantMode: deployment.RemoteNone, wantLocal: "192.168.1.20", wantHostname: "signage.local", wantOrigin: "http://signage.local:8080"},
		"plain public hostname":    {hostIP: "192.168.1.20", publicURL: "http://signage.example.org:8080", wantBlocker: "unsupported_public_url"},
		"cloudflare tunnel":        {hostIP: "127.0.0.1", publicURL: "https://signage.example.org", tunnel: true, wantMode: deployment.RemoteCloudflareTunnel, wantOrigin: "https://signage.example.org"},
		"tunnel with plain http":   {hostIP: "127.0.0.1", publicURL: "http://localhost:8080", tunnel: true, wantBlocker: "unsupported_tunnel"},
		"external proxy loopback":  {hostIP: "127.0.0.1", publicURL: "https://signage.example.org", wantMode: deployment.RemoteExternalProxy, wantOrigin: "https://signage.example.org"},
		"external proxy on lan":    {hostIP: "192.168.1.20", publicURL: "https://signage.example.org:8443", wantMode: deployment.RemoteExternalProxy, wantLocal: "192.168.1.20", wantOrigin: "https://signage.example.org:8443"},
		"mdns with local address":  {hostIP: "192.168.1.20", publicURL: "http://192.168.1.20:8080", mdns: true, wantMode: deployment.RemoteNone, wantLocal: "192.168.1.20", wantOrigin: "http://192.168.1.20:8080"},
		"mdns without local":       {hostIP: "127.0.0.1", publicURL: "http://localhost:8080", mdns: true, wantMode: deployment.RemoteNone, wantOrigin: "http://127.0.0.1:8080", wantAcks: []string{AckDiscovery}},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			snapshot := containerFixture()
			server := &snapshot.Containers[0]
			server.Ports = []Port{{HostIP: tc.hostIP, HostPort: 8080, ContainerPort: 8080, Protocol: "tcp"}}
			server.Env = replaceEnv(server.Env, "TILECAST_PUBLIC_URL", tc.publicURL)
			if tc.mdns {
				server.Env = replaceEnv(server.Env, "TILECAST_MDNS_ENABLED", "true")
			}
			inputs := testInputs()
			if tc.tunnel {
				snapshot.Containers = append(snapshot.Containers, Container{
					ID: "cf", Name: "tilecast-cloudflared-1", Project: "tilecast", Service: "cloudflared",
					Image: "cloudflare/cloudflared:latest", Env: []string{"TUNNEL_TOKEN=eyJhIjoiYiJ9"}, Running: true,
				})
				inputs.Network.TunnelID = "3f0b4a8e-8a3b-4b8c-9d2e-1f2a3b4c5d6e"
			}
			result := plan(t, snapshot, inputs)
			if tc.wantBlocker != "" {
				if !slices.Contains(codes(result.Blockers), tc.wantBlocker) {
					t.Fatalf("blockers %v do not contain %s", codes(result.Blockers), tc.wantBlocker)
				}
				return
			}
			if !result.Ready {
				t.Fatalf("plan blocked: %+v", result.Blockers)
			}
			network := result.Desired.Network
			if network.Remote.Mode != tc.wantMode || network.Local.Address != tc.wantLocal || network.Local.Hostname != tc.wantHostname {
				t.Fatalf("network = %+v", network)
			}
			if network.Discovery.Enabled != (tc.mdns && tc.wantLocal != "") {
				t.Fatalf("discovery = %+v", network.Discovery)
			}
			if got := result.Target.StudioOrigin; got != tc.wantOrigin {
				t.Fatalf("origin = %s, want %s", got, tc.wantOrigin)
			}
			if got := ackIDs(result.Translation.Acknowledgements); !slices.Equal(got, tc.wantAcks) {
				t.Fatalf("acknowledgements = %v, want %v", got, tc.wantAcks)
			}
			if network.RecoveryPort != 8080 {
				t.Fatalf("recovery port = %d", network.RecoveryPort)
			}
		})
	}
}

func TestTunnelProxyTrustTranslation(t *testing.T) {
	snapshot := containerFixture()
	server := &snapshot.Containers[0]
	server.Ports = []Port{{HostIP: "127.0.0.1", HostPort: 8080, ContainerPort: 8080, Protocol: "tcp"}}
	server.Env = replaceEnv(server.Env, "TILECAST_PUBLIC_URL", "https://signage.example.org")
	server.Env = append(server.Env, "TILECAST_TRUSTED_PROXIES=172.18.0.0/16", "TILECAST_TRUSTED_PROXY_SERVICE=cloudflared")
	inputs := testInputs()
	inputs.Network.TunnelID = "3f0b4a8e-8a3b-4b8c-9d2e-1f2a3b4c5d6e"
	connector := Container{
		ID: "cf", Name: "tilecast-cloudflared-1", Project: "tilecast", Service: "cloudflared",
		Image: "cloudflare/cloudflared:latest", Env: []string{"TUNNEL_TOKEN=eyJhIjoiYiJ9"}, Running: true,
	}
	translation, _ := Translate(*server, snapshot.Containers[1], &connector, inputs.Network)
	if len(translation.Blockers) != 0 {
		t.Fatalf("tunnel adoption blocked: %+v", translation.Blockers)
	}
	for _, key := range []string{"TILECAST_TRUSTED_PROXIES", "TILECAST_TRUSTED_PROXY_SERVICE"} {
		if _, ok := translation.Settings[key]; ok {
			t.Fatalf("unsafe source trust carried: %s", key)
		}
		if !slices.ContainsFunc(translation.Changes, func(change Change) bool {
			return change.Setting == key && change.To == "tunnel service"
		}) {
			t.Fatalf("missing translation for %s: %+v", key, translation.Changes)
		}
	}
	translation, _ = Translate(*server, snapshot.Containers[1], nil, inputs.Network)
	if !slices.Contains(codes(translation.Blockers), "unsupported_proxy_trust") {
		t.Fatalf("external proxy trust must not be silently dropped: %+v", translation.Blockers)
	}
}

func TestFingerprintChangesWithTheHost(t *testing.T) {
	base := plan(t, containerFixture(), testInputs())
	for name, mutate := range map[string]func(*Snapshot){
		"recreated":  func(s *Snapshot) { s.Containers[0].ID = "server2" },
		"new image":  func(s *Snapshot) { s.Containers[0].ImageID = "sha256:other" },
		"health":     func(s *Snapshot) { s.Containers[1].Health = "unhealthy" },
		"stopped":    func(s *Snapshot) { s.Containers[1].Running = false },
		"new volume": func(s *Snapshot) { s.Volumes[0].Name = "tilecast_postgres_data2" },
	} {
		snapshot := containerFixture()
		mutate(&snapshot)
		if plan(t, snapshot, testInputs()).Fingerprint == base.Fingerprint {
			t.Errorf("%s: fingerprint did not change", name)
		}
	}
}

func TestFingerprintIgnoresVerificationTimeAndVolumeUsage(t *testing.T) {
	inputs := testInputs()
	snapshot := containerFixture()
	base := plan(t, snapshot, inputs)
	inputs.Release.Record.VerifiedAt = inputs.Release.Record.VerifiedAt.Add(time.Minute)
	snapshot.Volumes[0].SizeBytes += 1024
	if got := plan(t, snapshot, inputs); got.Fingerprint != base.Fingerprint {
		t.Fatal("observations changed the fingerprint")
	}
}

func TestSettingsAndCredentialsAreAccountedFor(t *testing.T) {
	snapshot := containerFixture()
	server := &snapshot.Containers[0]
	server.Env = replaceEnv(server.Env, "TILECAST_SMTP_HOST", "smtp.example.org")
	server.Env = replaceEnv(server.Env, "TILECAST_SMTP_PASSWORD", "mail-secret-value")
	server.Env = append(server.Env, "TILECAST_SMTP_USERNAME=signage@example.org")
	server.Env = replaceEnv(server.Env, "TILECAST_GITHUB_TOKEN", "ghp_secretvalue")
	server.Env = append(server.Env, "TZ=Europe/Berlin")
	result := plan(t, snapshot, testInputs())
	if !result.Ready {
		t.Fatalf("blocked: %+v", result.Blockers)
	}
	if got := ackIDs(result.Translation.Acknowledgements); !slices.Equal(got, []string{AckDroppedCredentials, AckDroppedEnvironment, AckNarrowBinding}) {
		t.Fatalf("acknowledgements = %v", got)
	}
	if result.Desired.Email == nil || !result.Desired.Email.PasswordSet || result.Desired.Email.Host != "smtp.example.org" {
		t.Fatalf("email = %+v", result.Desired.Email)
	}
	if missing := result.Missing([]string{AckNarrowBinding}); len(missing) != 2 {
		t.Fatalf("missing = %+v", missing)
	}
	encoded, _ := json.Marshal(result)
	if strings.Contains(string(encoded), "mail-secret-value") || strings.Contains(string(encoded), "ghp_secretvalue") {
		t.Fatal("the plan contains a credential")
	}
}

func TestAdoptCustomPlayerReleasePolicy(t *testing.T) {
	const name = "TILECAST_PLAYER_RELEASE_ML_DSA_POLICY"
	key, err := mldsa.GenerateKey(mldsa.MLDSA65())
	if err != nil {
		t.Fatal(err)
	}
	policy := "ML-DSA-65:2800099:" + base64.StdEncoding.EncodeToString(key.PublicKey().Bytes())
	snapshot := containerFixture()
	server := &snapshot.Containers[0]
	server.Env = append(server.Env, name+"="+policy)
	result := plan(t, snapshot, testInputs())
	if !result.Ready || result.Desired == nil {
		t.Fatalf("adoption blocked: %+v", result.Blockers)
	}
	if result.Desired.Settings[name] != policy || result.Translation.Settings[name] != policy {
		t.Fatal("adoption did not preserve the policy")
	}
	server.Env = replaceEnv(server.Env, name, "ML-DSA-65:2800099:invalid")
	result = plan(t, snapshot, testInputs())
	if result.Ready || result.Desired != nil || !slices.Contains(codes(result.Blockers), "invalid_setting") {
		t.Fatalf("invalid signing policy was not blocked: %+v", result.Blockers)
	}
}

// No generated credential ever reaches the encoded plan, whatever the
// rest of the configuration is.
func TestPlanNeverEncodesCredentials(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		secret := func(label string) string {
			return "S3CR3T" + rapid.StringMatching(`[A-Za-z0-9]{40,60}`).Draw(t, label)
		}
		password, smtp, token, github := secret("password"), secret("smtp"), secret("token"), secret("github")
		snapshot := containerFixture()
		server := &snapshot.Containers[0]
		server.Env = replaceEnv(server.Env, "TILECAST_DATABASE_URL", "postgres://tilecast:"+password+"@postgres:5432/tilecast?sslmode=disable")
		snapshot.Containers[1].Env[3] = "POSTGRES_PASSWORD=" + password
		server.Env = replaceEnv(server.Env, "TILECAST_SMTP_HOST", "smtp.example.org")
		server.Env = replaceEnv(server.Env, "TILECAST_SMTP_PASSWORD", smtp)
		server.Env = append(server.Env, "TILECAST_SMTP_USERNAME=signage")
		server.Env = replaceEnv(server.Env, "TILECAST_GITHUB_TOKEN", github)
		if rapid.Bool().Draw(t, "tunnel") {
			snapshot.Containers = append(snapshot.Containers, Container{ID: "cf", Name: "cf", Project: "tilecast", Image: "cloudflare/cloudflared:latest", Env: []string{"TUNNEL_TOKEN=" + token}})
			server.Env = replaceEnv(server.Env, "TILECAST_PUBLIC_URL", "https://signage.example.org")
		}
		inputs := testInputs()
		inputs.Network.TunnelID = "3f0b4a8e-8a3b-4b8c-9d2e-1f2a3b4c5d6e"
		result := plan(&testing.T{}, snapshot, inputs)
		encoded, err := json.Marshal(result)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(encoded), "S3CR3T") {
			t.Fatalf("encoded plan contains a credential")
		}
		snapshotJSON, _ := json.Marshal(snapshot)
		if strings.Contains(string(snapshotJSON), "S3CR3T") {
			t.Fatalf("encoded snapshot contains a credential")
		}
	})
}

// FuzzTranslate feeds untrusted container environments to the
// translation. It must not panic, must carry only valid settings, and
// must never put the database password into the result.
func FuzzTranslate(f *testing.F) {
	f.Add("TILECAST_MEDIA_WORKERS=8\nTILECAST_PUBLIC_URL=https://x.example.org", "0.0.0.0", "8080")
	f.Add("TILECAST_SESSION_TTL=1h\nTILECAST_PRESENTATION_NETWORK_KEY=abc", "192.168.1.20", "80")
	f.Add("TILECAST_SMTP_HOST=mail\nTILECAST_SMTP_PORT=x", "", "65535")
	f.Fuzz(func(t *testing.T, env, hostIP, port string) {
		snapshot := containerFixture()
		server := &snapshot.Containers[0]
		server.Env = append(server.Env, strings.Split(env, "\n")...)
		hostPort := 0
		for _, r := range port {
			if r >= '0' && r <= '9' && hostPort < 100000 {
				hostPort = hostPort*10 + int(r-'0')
			}
		}
		server.Ports = []Port{{HostIP: hostIP, HostPort: hostPort, ContainerPort: 8080, Protocol: "tcp"}}
		translation, _ := Translate(*server, snapshot.Containers[1], nil, testInputs().Network)
		for name, value := range translation.Settings {
			setting, ok := deployment.LookupServerSetting(name)
			if !ok || setting.Validate(value) != nil {
				t.Fatalf("carried invalid setting %s=%q", name, value)
			}
		}
		encoded, _ := json.Marshal(translation)
		if strings.Contains(string(encoded), testPassword) {
			t.Fatal("translation contains the database password")
		}
	})
}
