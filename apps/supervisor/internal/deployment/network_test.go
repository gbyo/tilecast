package deployment

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/compose-spec/compose-go/v2/types"
)

const testToken = "eyJhIjoiMDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWYiLCJ0IjoiNmZmNDJhZTItNzY1ZC00YWRmLTgxMTItMzFjNTVjMTU1MWVmIiwicyI6IkFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUEifQ=="

func localNetwork() Network {
	return Network{
		RecoveryPort: 8080,
		Local:        LocalAccess{Enabled: true, Address: "192.168.1.10", Port: 8080},
		Remote:       RemoteAccess{Mode: RemoteNone},
	}
}

func managedHTTPS() Network {
	network := localNetwork()
	network.Remote = RemoteAccess{Mode: RemoteManagedHTTPS, Hostname: "signage.example.org", ProxyAddresses: []string{"192.168.1.10"}}
	return network
}

func tunnel() Network {
	network := localNetwork()
	network.Remote = RemoteAccess{Mode: RemoteCloudflareTunnel, Hostname: "signage.example.org", TunnelID: "6ff42ae2-765d-4adf-8112-31c55c1551ef", TokenSet: true}
	return network
}

func external() Network {
	network := localNetwork()
	network.Remote = RemoteAccess{Mode: RemoteExternalProxy, Hostname: "signage.example.org", UpstreamAddress: "127.0.0.1"}
	return network
}

func TestNetworkOriginsAndBindings(t *testing.T) {
	cases := map[string]struct {
		network  Network
		studio   string
		local    string
		bindings []Binding
	}{
		"local": {localNetwork(), "http://192.168.1.10:8080", "http://192.168.1.10:8080",
			[]Binding{{"127.0.0.1", 8080}, {"192.168.1.10", 8080}}},
		"loopback only": {Network{RecoveryPort: 8080, Remote: RemoteAccess{Mode: RemoteNone}}, "http://127.0.0.1:8080", "",
			[]Binding{{"127.0.0.1", 8080}}},
		"local hostname on port 80": {Network{RecoveryPort: 8080, Local: LocalAccess{Enabled: true, Address: "10.0.0.5", Port: 80, Hostname: "signage.local"}, Remote: RemoteAccess{Mode: RemoteNone}},
			"http://signage.local", "http://signage.local", []Binding{{"127.0.0.1", 8080}, {"10.0.0.5", 80}}},
		"IPv6 with local hostname": {Network{RecoveryPort: 8080, Local: LocalAccess{Enabled: true, Address: "fd00::10", Port: 8080, Hostname: "signage.local"}, Remote: RemoteAccess{Mode: RemoteNone}},
			"http://signage.local:8080", "http://signage.local:8080", []Binding{{"127.0.0.1", 8080}, {"fd00::10", 8080}}},
		"managed HTTPS with local Players": {managedHTTPS(), "https://signage.example.org", "http://192.168.1.10:8080",
			[]Binding{{"127.0.0.1", 8080}, {"192.168.1.10", 8080}}},
		"external proxy on another port": {func() Network {
			network := external()
			network.Remote.Port = 8443
			network.Local = LocalAccess{}
			return network
		}(), "https://signage.example.org:8443", "", []Binding{{"127.0.0.1", 8080}}},
		"external proxy on another host": {func() Network {
			network := external()
			network.Remote.UpstreamAddress = "192.168.1.10"
			return network
		}(), "https://signage.example.org", "http://192.168.1.10:8080", []Binding{{"127.0.0.1", 8080}, {"192.168.1.10", 8080}}},
	}
	for name, test := range cases {
		if err := test.network.Validate(); err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		if got := test.network.StudioOrigin(); got != test.studio {
			t.Errorf("%s: studio = %s, want %s", name, got, test.studio)
		}
		if got := test.network.LocalPlayerOrigin(); got != test.local {
			t.Errorf("%s: local = %s, want %s", name, got, test.local)
		}
		if got := test.network.Bindings(); !slices.Equal(got, test.bindings) {
			t.Errorf("%s: bindings = %v, want %v", name, got, test.bindings)
		}
	}
	if origins := managedHTTPS().PlayerOrigins(); !slices.Equal(origins, []string{"http://192.168.1.10:8080", "https://signage.example.org"}) {
		t.Fatalf("Player origins = %v", origins)
	}
	if managedHTTPS().TLSMode() != TLSManaged || tunnel().TLSMode() != TLSCloudflare || localNetwork().TLSMode() != TLSNone {
		t.Fatal("TLS modes")
	}
}

func TestNetworkValidationRefusesUnsafeSettings(t *testing.T) {
	cases := map[string]Network{
		"unsupported local hostname": func() Network {
			network := localNetwork()
			network.Local.Hostname = "signage.lan"
			return network
		}(),
		"IPv6 literal": func() Network {
			network := localNetwork()
			network.Local.Address = "fd00::10"
			return network
		}(),
		"shared IPv4 literal": func() Network {
			network := localNetwork()
			network.Local.Address = "100.72.1.9"
			return network
		}(),
		"public plaintext": func() Network {
			network := localNetwork()
			network.Local.Address = "203.0.113.5"
			return network
		}(),
		"every interface": func() Network {
			network := localNetwork()
			network.Local.Address = "0.0.0.0"
			return network
		}(),
		"link-local": func() Network {
			network := localNetwork()
			network.Local.Address = "169.254.10.10"
			return network
		}(),
		"loopback as local": func() Network {
			network := localNetwork()
			network.Local.Address = "127.0.0.1"
			return network
		}(),
		"proxy on every interface": func() Network {
			network := managedHTTPS()
			network.Remote.ProxyAddresses = []string{"0.0.0.0"}
			return network
		}(),
		"proxy port collision": func() Network {
			network := managedHTTPS()
			network.Local.Port = 443
			return network
		}(),
		"wildcard hostname": func() Network {
			network := managedHTTPS()
			network.Remote.Hostname = "*.example.org"
			return network
		}(),
		"hostname injection": func() Network {
			network := managedHTTPS()
			network.Remote.Hostname = "signage.example.org/../admin"
			return network
		}(),
		"mDNS name for a certificate": func() Network {
			network := managedHTTPS()
			network.Remote.Hostname = "tilecast.local"
			return network
		}(),
		"IP as public name": func() Network {
			network := managedHTTPS()
			network.Remote.Hostname = "198.51.100.7"
			return network
		}(),
		"single label": func() Network {
			network := managedHTTPS()
			network.Remote.Hostname = "signage"
			return network
		}(),
		"upper case": func() Network {
			network := managedHTTPS()
			network.Remote.Hostname = "Signage.Example.org"
			return network
		}(),
		"tunnel without token": func() Network {
			network := tunnel()
			network.Remote.TokenSet = false
			return network
		}(),
		"mixed fields": func() Network {
			network := tunnel()
			network.Remote.ProxyAddresses = []string{"192.168.1.10"}
			return network
		}(),
		"public upstream": func() Network {
			network := external()
			network.Remote.UpstreamAddress = "198.51.100.7"
			return network
		}(),
		"discovery without local access": func() Network {
			network := tunnel()
			network.Local = LocalAccess{}
			network.Discovery = Discovery{Enabled: true}
			return network
		}(),
		"interface injection": func() Network {
			network := localNetwork()
			network.Discovery = Discovery{Enabled: true, Interface: "eth0; rm -rf /"}
			return network
		}(),
		"unknown mode": func() Network {
			network := localNetwork()
			network.Remote.Mode = "port-forward"
			return network
		}(),
	}
	for name, network := range cases {
		if err := network.Validate(); !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: Validate = %v", name, err)
		}
	}
	// Shared and unique-local addresses require a Player-compatible name.
	for _, address := range []string{"100.72.1.9", "fd12:3456::10", "172.20.4.4"} {
		network := localNetwork()
		network.Local.Address = address
		network.Local.Hostname = "signage.local"
		if err := network.Validate(); err != nil {
			t.Errorf("%s: %v", address, err)
		}
	}
}

func TestLegacyNetworkDescribesPhaseThreeInstallations(t *testing.T) {
	legacy := testLegacyDesired()
	network := LegacyNetwork(legacy)
	if !reflect.DeepEqual(network, localNetwork()) {
		t.Fatalf("network = %+v", network)
	}
	legacy.PublicURL = "https://signage.example.org"
	network = LegacyNetwork(legacy)
	if network.Remote.Mode != RemoteExternalProxy || network.Remote.UpstreamAddress != "192.168.1.10" || network.StudioOrigin() != "https://signage.example.org" {
		t.Fatalf("network = %+v", network)
	}
	if err := network.Validate(); err != nil {
		t.Fatal(err)
	}
	legacy.PublicURL = "http://signage.local:8080"
	if network := LegacyNetwork(legacy); network.Local.Hostname != "signage.local" || network.StudioOrigin() != "http://signage.local:8080" {
		t.Fatalf("network = %+v", network)
	}
	// A schema 1 state renders exactly as before.
	project, err := Render(context.Background(), testLegacyDesired(), testSecrets(), DefaultPolicy(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if len(project.Services) != 2 || project.Services[ServiceServer].Environment["TILECAST_LOCAL_PLAYER_URL"] != nil {
		t.Fatal("a schema 1 state changed its project")
	}
}

func withNetwork(network Network) DesiredState {
	return testDesired().WithNetwork(network)
}

func tunnelSecrets() Secrets {
	secrets := testSecrets()
	secrets.TunnelToken = testToken
	return secrets
}

func TestManagedHTTPSRendersAnIsolatedProxy(t *testing.T) {
	desired := withNetwork(managedHTTPS())
	if err := desired.Validate(); err != nil {
		t.Fatal(err)
	}
	project, err := Render(context.Background(), desired, testSecrets(), DefaultPolicy(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	proxy := project.Services[ServiceProxy]
	if proxy.Image != testProxyImage || !slices.Equal([]string(proxy.Command), []string{"caddy", "run", "--resume"}) {
		t.Fatalf("proxy = %s %v", proxy.Image, proxy.Command)
	}
	var ports []string
	for _, port := range proxy.Ports {
		ports = append(ports, port.HostIP+":"+port.Published)
	}
	if !slices.Equal(ports, []string{"192.168.1.10:80", "192.168.1.10:443"}) {
		t.Fatalf("proxy ports = %v", ports)
	}
	if networks := slices.Sorted(func(yield func(string) bool) {
		for name := range proxy.Networks {
			if !yield(name) {
				return
			}
		}
	}); !slices.Equal(networks, []string{"proxy", "proxy_public"}) {
		t.Fatalf("proxy networks = %v", networks)
	}
	if !project.Networks["proxy"].Internal {
		t.Fatal("the proxy network has a route outside the project")
	}
	var adminMount bool
	for _, volume := range proxy.Volumes {
		if volume.Type == types.VolumeTypeBind {
			adminMount = volume.Source == DefaultProxyAdminDir && volume.Target == ProxyAdminTarget
		}
	}
	if !adminMount {
		t.Fatal("the proxy admin socket directory is not mounted")
	}
	server := project.Services[ServiceServer]
	for _, volume := range server.Volumes {
		if volume.Source == DefaultProxyAdminDir {
			t.Fatal("the Server can reach the proxy admin socket")
		}
	}
	if _, ok := project.Services[ServicePostgres].Networks["proxy"]; ok {
		t.Fatal("PostgreSQL shares a network with the proxy")
	}
	if value := server.Environment["TILECAST_PUBLIC_URL"]; value == nil || *value != "https://signage.example.org" {
		t.Fatal("public URL")
	}
	if value := server.Environment["TILECAST_COOKIE_SECURE"]; value == nil || *value != "true" {
		t.Fatal("secure cookies")
	}
	if _, ok := project.Services[ServiceTunnel]; ok {
		t.Fatal("the tunnel runs with managed HTTPS")
	}
}

func TestCloudflareTunnelRendersAContainedConnector(t *testing.T) {
	desired := withNetwork(tunnel())
	project, err := Render(context.Background(), desired, tunnelSecrets(), DefaultPolicy(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if got := project.Services[ServiceServer].Environment["TILECAST_TRUSTED_PROXY_SERVICE"]; got == nil || *got != ServiceTunnel {
		t.Fatalf("server trusted proxy service = %v", got)
	}
	if _, ok := project.Services[ServiceServer].Environment["TILECAST_TRUSTED_PROXIES"]; ok {
		t.Fatal("server trusts an entire network instead of the connector")
	}
	connector := project.Services[ServiceTunnel]
	if len(connector.Ports) > 0 || len(connector.Volumes) > 0 || len(connector.Environment) > 0 || connector.Privileged || connector.NetworkMode != "" {
		t.Fatalf("connector = %+v", connector)
	}
	if !slices.Contains([]string(connector.Command), "--token-file") || strings.Contains(strings.Join(connector.Command, " "), testToken) {
		t.Fatalf("command = %v", connector.Command)
	}
	if len(connector.Secrets) != 1 || connector.Secrets[0].Source != "tunnel_token" || connector.Secrets[0].UID != "65532" {
		t.Fatalf("secrets = %+v", connector.Secrets)
	}
	if _, ok := connector.Networks["backend"]; ok {
		t.Fatal("the connector reaches PostgreSQL")
	}
	if !project.Networks["tunnel"].Internal {
		t.Fatal("the tunnel network has a route outside the project")
	}
	for name, service := range project.Services {
		if name == ServiceTunnel {
			continue
		}
		for _, secret := range service.Secrets {
			if secret.Source == "tunnel_token" {
				t.Fatalf("%s receives the tunnel token", name)
			}
		}
	}
	yaml, _ := project.MarshalYAML()
	if strings.Contains(string(yaml), testToken) {
		t.Fatal("the serialized project contains the token")
	}
	if _, err := Render(context.Background(), desired, testSecrets(), DefaultPolicy(), t.TempDir()); err == nil {
		t.Fatal("rendered a tunnel without its token")
	}
}

func TestPolicyRefusesModifiedNetworkServices(t *testing.T) {
	cases := map[string]struct {
		network Network
		mutate  func(*types.Project)
	}{
		"proxy admin on the Server": {managedHTTPS(), func(p *types.Project) {
			server := p.Services[ServiceServer]
			server.Volumes = append(server.Volumes, types.ServiceVolumeConfig{Type: types.VolumeTypeBind, Source: DefaultProxyAdminDir, Target: "/run/caddy"})
			p.Services[ServiceServer] = server
		}},
		"proxy mounts the host": {managedHTTPS(), func(p *types.Project) {
			proxy := p.Services[ServiceProxy]
			proxy.Volumes[len(proxy.Volumes)-1].Source = "/etc"
			p.Services[ServiceProxy] = proxy
		}},
		"proxy on every interface": {managedHTTPS(), func(p *types.Project) {
			proxy := p.Services[ServiceProxy]
			proxy.Ports[0].HostIP = ""
			p.Services[ServiceProxy] = proxy
		}},
		"proxy TCP admin": {managedHTTPS(), func(p *types.Project) {
			proxy := p.Services[ServiceProxy]
			value := "0.0.0.0:2019"
			proxy.Environment["CADDY_ADMIN"] = &value
			p.Services[ServiceProxy] = proxy
		}},
		"proxy Caddyfile command": {managedHTTPS(), func(p *types.Project) {
			proxy := p.Services[ServiceProxy]
			proxy.Command = types.ShellCommand{"caddy", "run", "--config", "/data/evil"}
			p.Services[ServiceProxy] = proxy
		}},
		"proxy capability": {managedHTTPS(), func(p *types.Project) {
			proxy := p.Services[ServiceProxy]
			proxy.CapAdd = []string{"NET_ADMIN"}
			p.Services[ServiceProxy] = proxy
		}},
		"connector reaches PostgreSQL": {tunnel(), func(p *types.Project) {
			connector := p.Services[ServiceTunnel]
			connector.Networks["backend"] = nil
			p.Services[ServiceTunnel] = connector
		}},
		"connector host network": {tunnel(), func(p *types.Project) {
			connector := p.Services[ServiceTunnel]
			connector.NetworkMode = "host"
			p.Services[ServiceTunnel] = connector
		}},
		"token in environment": {tunnel(), func(p *types.Project) {
			connector := p.Services[ServiceTunnel]
			value := testToken
			connector.Environment = types.MappingWithEquals{"TUNNEL_TOKEN": &value}
			p.Services[ServiceTunnel] = connector
		}},
		"token on the command line": {tunnel(), func(p *types.Project) {
			connector := p.Services[ServiceTunnel]
			connector.Command = types.ShellCommand{"tunnel", "run", "--token", testToken}
			p.Services[ServiceTunnel] = connector
		}},
		"connector Docker socket": {tunnel(), func(p *types.Project) {
			connector := p.Services[ServiceTunnel]
			connector.Volumes = append(connector.Volumes, types.ServiceVolumeConfig{Type: types.VolumeTypeBind, Source: "/var/run/docker.sock", Target: "/var/run/docker.sock"})
			p.Services[ServiceTunnel] = connector
		}},
		"unapproved tunnel image": {tunnel(), func(p *types.Project) {
			connector := p.Services[ServiceTunnel]
			connector.Image = "docker.io/attacker/cloudflared@sha256:" + strings.Repeat("a", 64)
			p.Services[ServiceTunnel] = connector
		}},
		"tunnel network opened": {tunnel(), func(p *types.Project) {
			network := p.Networks["tunnel"]
			network.Internal = false
			p.Networks["tunnel"] = network
		}},
	}
	for name, test := range cases {
		t.Run(name, func(t *testing.T) {
			desired := withNetwork(test.network)
			project, err := Render(context.Background(), desired, tunnelSecrets(), DefaultPolicy(), t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			test.mutate(project)
			if err := CheckProject(project, desired, DefaultPolicy()); !errors.Is(err, ErrInvalid) {
				t.Fatalf("CheckProject = %v, want ErrInvalid", err)
			}
		})
	}
}

func TestOptionalServicesNeedTheirImages(t *testing.T) {
	desired := withNetwork(managedHTTPS())
	desired.Images.Proxy = ""
	if err := desired.Validate(); !errors.Is(err, ErrInvalid) {
		t.Fatalf("Validate = %v", err)
	}
	desired = withNetwork(tunnel())
	desired.Images.Tunnel = "docker.io/cloudflare/cloudflared:latest"
	if err := desired.Validate(); !errors.Is(err, ErrInvalid) {
		t.Fatalf("mutable tag Validate = %v", err)
	}
	// A mode change keeps the pinned images for later.
	if next := withNetwork(managedHTTPS()).WithNetwork(localNetwork()); next.Images.Proxy != testProxyImage || next.Images.Tunnel != testTunnelImage {
		t.Fatal("WithNetwork dropped the approved images")
	}
}
