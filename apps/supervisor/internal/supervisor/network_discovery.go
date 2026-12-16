package supervisor

import (
	"context"
	"net"
	"time"

	"github.com/tilecast/tilecast/apps/supervisor/internal/deployment"
	"github.com/tilecast/tilecast/apps/supervisor/internal/discovery"
	"github.com/tilecast/tilecast/apps/supervisor/internal/netinfo"
	"github.com/tilecast/tilecast/apps/supervisor/internal/proxy"
	"github.com/tilecast/tilecast/apps/supervisor/internal/state"
)

// discoveryInterval is how often the Supervisor checks that the advertised
// address still belongs to the host, for example after a DHCP renewal.
const discoveryInterval = 30 * time.Second

type discoveryIdentity struct {
	installationID string
	organization   string
}

// RunDiscovery keeps the Avahi advertisement in line with the desired
// network settings until ctx ends.
func (s *Supervisor) RunDiscovery(ctx context.Context) {
	go s.advertiser.Run(ctx)
	ticker := time.NewTicker(discoveryInterval)
	defer ticker.Stop()
	for {
		s.refreshDiscovery(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// refreshDiscovery computes the advertisement of the desired generation.
// It advertises the service only on the interface that
// holds it (or the one an Owner chose), and only while the address is
// present on the host.
func (s *Supervisor) refreshDiscovery(ctx context.Context) {
	generation, err := s.store.Desired()
	if err != nil {
		s.advertiser.Disable(discovery.StateDisabled, "")
		return
	}
	network := generation.Desired.Network
	if network == nil || !network.Discovery.Enabled || !network.Local.Enabled {
		s.advertiser.Disable(discovery.StateDisabled, "")
		return
	}
	ad, state, detail := s.advertisement(ctx, generation, *network)
	if ad == nil {
		s.advertiser.Disable(state, detail)
		return
	}
	s.advertiser.Set(ad)
}

func (s *Supervisor) advertisement(ctx context.Context, generation state.Generation, network deployment.Network) (*discovery.Advertisement, string, string) {
	report, err := s.inspectInterfaces()
	if err != nil {
		return nil, discovery.StateNotAvailable, "The host interfaces could not be read."
	}
	holder, _, ok := report.Lookup(network.Local.Address)
	if !ok {
		return nil, discovery.StateNotAvailable, "The local address " + network.Local.Address + " is no longer on this host. It may have changed after a DHCP renewal. Choose the current address in Settings, System, Network."
	}
	name := network.Discovery.Interface
	if name == "" {
		name = holder.Name
	}
	iface, err := net.InterfaceByName(name)
	if err != nil {
		return nil, discovery.StateNotAvailable, "The interface " + name + " does not exist."
	}
	if iface.Flags&net.FlagMulticast == 0 {
		return nil, discovery.StateNotAvailable, "The interface " + name + " does not support multicast, so Players cannot discover Tilecast on it."
	}
	identity := s.discoveryIdentity(ctx, generation.Desired)
	if identity.installationID == "" {
		return nil, discovery.StateNotAvailable, "Tilecast Server is not ready, so its installation identity is not known yet."
	}
	// A proposed origin may still fail verification or be rolled back.
	studio := network.StudioOrigin()
	if pending, err := s.readTransaction(); err != nil {
		studio = ""
	} else if pending != nil {
		studio = pending.View.PreviousOrigin
	}
	return &discovery.Advertisement{
		InterfaceIndex: int32(iface.Index), Interface: name,
		Name: discovery.InstanceName(identity.organization), Port: uint16(network.Local.Port),
		BaseURL: network.LocalPlayerOrigin(), InstallationID: identity.installationID,
		StudioURL: studio,
	}, "", ""
}

// discoveryIdentity reads the installation identity through the recovery
// binding and keeps it, so a Server restart does not withdraw the record.
func (s *Supervisor) discoveryIdentity(ctx context.Context, desired deployment.DesiredState) discoveryIdentity {
	probeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	result, err := s.prober.Identity(probeCtx, IdentityRequest{Origin: serverURL(desired), AllowLoopback: true})
	s.networkMu.Lock()
	defer s.networkMu.Unlock()
	if err == nil && result.Status == 200 && result.Product == "tilecast" && result.InstallationID != "" {
		s.identityCache = discoveryIdentity{installationID: result.InstallationID, organization: result.OrganizationName}
	}
	return s.identityCache
}

// DiscoveryHealth reports the advertisement for diagnostics.
func (s *Supervisor) DiscoveryHealth() discovery.Health { return s.advertiser.Health() }

// SetInterfaceInspector replaces the host interface reader. Tests use it.
func (s *Supervisor) SetInterfaceInspector(inspect func() (netinfo.Report, error)) {
	s.inspectInterfaces = inspect
}

// SetDiscoveryDialer replaces the Avahi connection. Tests use it.
func (s *Supervisor) SetDiscoveryDialer(dial discovery.Dialer) {
	s.advertiser = discovery.NewAdvertiser(dial, s.logger.With("component", "discovery"))
}

// SetNetworkTiming shortens the confirmation window and route waits.
// Tests use it.
func (s *Supervisor) SetNetworkTiming(confirm, routeWait, routeRetry time.Duration) {
	s.confirmWindow, s.routeWait, s.routeRetry = confirm, routeWait, routeRetry
}

// SetProxyIssuer selects the certificate authority of the managed proxy.
// Only integration tests select the internal test CA.
func (s *Supervisor) SetProxyIssuer(issuer proxy.Issuer) { s.proxyIssuer = issuer }

// networkIssues reports the health of the network configuration.
func (s *Supervisor) networkIssues(ctx context.Context, generation state.Generation, check func(string, string, string, string), issue func(string, Severity, string, string, ...string)) {
	if record, err := s.readTransaction(); err == nil && record != nil {
		issue("network-change-pending", SeverityInfo, "A network change is waiting",
			"Open Studio at "+record.View.CandidateOrigin+" to confirm it, or run tilecast-admin network cancel on the host.")
	}
	network := generation.Desired.Network
	if network == nil {
		return
	}
	if network.Discovery.Enabled {
		health := s.advertiser.Health()
		switch health.State {
		case discovery.StateAdvertising:
			check("discovery", "Local network discovery", "pass", health.Name)
		case discovery.StateStarting:
			check("discovery", "Local network discovery", "skip", "starting")
		default:
			check("discovery", "Local network discovery", "warn", health.Detail)
			issue("discovery-unavailable", SeverityWarning, "Players cannot discover Tilecast on the local network",
				health.Detail+" Players can still connect when you type "+network.LocalPlayerOrigin()+".")
		}
	}
	if network.RemoteEnabled() {
		certificate := s.certificate(ctx, *network, generation.Number)
		switch certificate.State {
		case "valid":
			check("certificate", "HTTPS certificate", "pass", "valid until "+certificate.NotAfter.Format(time.RFC3339))
		case "expiring":
			check("certificate", "HTTPS certificate", "warn", "expires "+certificate.NotAfter.Format(time.RFC3339))
			if network.Remote.Mode == deployment.RemoteManagedHTTPS {
				issue("certificate-expiring", SeverityWarning, "The HTTPS certificate expires soon",
					"Caddy renews certificates automatically. Renewal needs port 80 or 443 reachable from the Internet and the DNS record of "+network.Remote.Hostname+" pointing at this site.")
			}
		default:
			check("certificate", "HTTPS certificate", "fail", certificate.Detail)
			issue("remote-access-unavailable", SeverityWarning, "Studio is not reachable at "+network.StudioOrigin(),
				certificate.Detail+" Local Players are not affected.")
		}
	}
}
