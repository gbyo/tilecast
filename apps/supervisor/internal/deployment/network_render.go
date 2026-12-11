package deployment

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"slices"
	"strconv"

	"github.com/compose-spec/compose-go/v2/types"
)

// ProxyAdminTarget is where the managed proxy sees its admin socket
// directory.
const ProxyAdminTarget = "/run/caddy-admin"

// ProxyAdminSocket is the admin socket inside the proxy container. Caddy
// reads it from CADDY_ADMIN at its first start and from every
// configuration the Supervisor loads.
const ProxyAdminSocket = ProxyAdminTarget + "/admin.sock"

// DefaultProxyAdminDir is the host directory of the proxy admin socket.
// It is root-only and is never mounted into the Server.
const DefaultProxyAdminDir = "/run/tilecast/proxy"

// TunnelTokenLabel changes when the tunnel token changes, so Compose
// recreates the connector with the new secret file. The value is a
// truncated hash of a high-entropy token.
const TunnelTokenLabel = "org.tilecast.tunnel-token"

// trustedProxyService identifies only the connector in the managed
// project's isolated proxy-to-server network, never the old Compose CIDR.
func trustedProxyService(desired DesiredState) string {
	if usesTunnel(desired) {
		return ServiceTunnel
	}
	if usesProxy(desired) {
		return ServiceProxy
	}
	return ""
}

func usesProxy(desired DesiredState) bool {
	return desired.Network != nil && desired.Network.Remote.Mode == RemoteManagedHTTPS
}

func usesTunnel(desired DesiredState) bool {
	return desired.Network != nil && desired.Network.Remote.Mode == RemoteCloudflareTunnel
}

// projectVolumes are the named volumes a desired state uses.
func projectVolumes(desired DesiredState) []string {
	volumes := []string{"postgres_data", "tilecast_data"}
	if usesProxy(desired) {
		volumes = append(volumes, "caddy_config", "caddy_data")
	}
	slices.Sort(volumes)
	return volumes
}

// projectNetworks are the networks a desired state uses.
func projectNetworks(desired DesiredState) []string {
	networks := []string{"backend", "egress"}
	if usesProxy(desired) {
		networks = append(networks, "proxy", "proxy_public")
	}
	if usesTunnel(desired) {
		networks = append(networks, "tunnel", "tunnel_egress")
	}
	slices.Sort(networks)
	return networks
}

func serviceNetworksFor(service string, desired DesiredState) []string {
	switch service {
	case ServicePostgres:
		return []string{"backend"}
	case ServiceProxy:
		return []string{"proxy", "proxy_public"}
	case ServiceTunnel:
		return []string{"tunnel", "tunnel_egress"}
	}
	networks := []string{"backend", "egress"}
	if usesProxy(desired) {
		networks = append(networks, "proxy")
	}
	if usesTunnel(desired) {
		networks = append(networks, "tunnel")
	}
	slices.Sort(networks)
	return networks
}

// applyNetwork removes the optional services that the network settings do
// not use and adds the typed values of those they use: the networks of
// the Server, the published proxy ports, the proxy admin mount, the local
// Player address, and the tunnel token label.
func applyNetwork(project *types.Project, desired DesiredState, secrets *Secrets, policy Policy) error {
	keep := desired.ProjectServices()
	for name := range project.Services {
		if !slices.Contains(keep, name) {
			delete(project.Services, name)
		}
	}
	for name := range project.Networks {
		if !slices.Contains(projectNetworks(desired), name) {
			delete(project.Networks, name)
		}
	}
	for name := range project.Volumes {
		if !slices.Contains(projectVolumes(desired), name) {
			delete(project.Volumes, name)
		}
	}
	if !usesTunnel(desired) {
		delete(project.Secrets, "tunnel_token")
	}

	server := project.Services[ServiceServer]
	for name := range server.Networks {
		if !slices.Contains(serviceNetworksFor(ServiceServer, desired), name) {
			delete(server.Networks, name)
		}
	}
	for _, name := range serviceNetworksFor(ServiceServer, desired) {
		if _, ok := server.Networks[name]; !ok {
			if server.Networks == nil {
				server.Networks = map[string]*types.ServiceNetworkConfig{}
			}
			server.Networks[name] = nil
		}
	}
	if desired.Network != nil {
		if local := desired.Network.LocalPlayerOrigin(); local != "" {
			server.Environment["TILECAST_LOCAL_PLAYER_URL"] = &local
		}
	}
	if proxy := trustedProxyService(desired); proxy != "" {
		server.Environment["TILECAST_TRUSTED_PROXY_SERVICE"] = &proxy
	}
	project.Services[ServiceServer] = server

	if usesProxy(desired) {
		if policy.ProxyAdminDir == "" {
			return fmt.Errorf("%w: managed HTTPS needs the proxy admin directory", ErrInvalid)
		}
		proxy := project.Services[ServiceProxy]
		proxy.Ports = nil
		httpPort, httpsPort := policy.ProxyPorts()
		for _, address := range desired.Network.Remote.ProxyAddresses {
			for _, port := range [][2]int{{httpPort, ProxyHTTPPort}, {httpsPort, ProxyHTTPSPort}} {
				proxy.Ports = append(proxy.Ports, types.ServicePortConfig{
					Mode: "ingress", HostIP: address, Target: uint32(port[1]), Published: strconv.Itoa(port[0]), Protocol: "tcp",
				})
			}
		}
		proxy.Volumes = append(proxy.Volumes, types.ServiceVolumeConfig{
			Type:   types.VolumeTypeBind,
			Source: policy.ProxyAdminDir,
			Target: ProxyAdminTarget,
			Bind:   &types.ServiceVolumeBind{CreateHostPath: true},
		})
		project.Services[ServiceProxy] = proxy
	}
	if usesTunnel(desired) {
		if secrets != nil && secrets.TunnelToken == "" {
			return fmt.Errorf("%w: the tunnel token secret is missing", ErrInvalid)
		}
		if secrets != nil {
			tunnel := project.Services[ServiceTunnel]
			tunnel.Labels = tunnel.Labels.Add(TunnelTokenLabel, tokenFingerprint(secrets.TunnelToken))
			project.Services[ServiceTunnel] = tunnel
		}
	}
	return nil
}

func tokenFingerprint(token string) string {
	sum := sha256.Sum256([]byte("tilecast-tunnel-token-v1\x00" + token))
	return hex.EncodeToString(sum[:8])
}
