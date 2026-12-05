# LAN discovery

Tilecast Container advertises `_tilecast._tcp.local` from the Server when `TILECAST_MDNS_ENABLED=true`. TXT records contain this information:

- Identity path
- Base URL
- API version
- Installation ID

Tilecast Managed sets `TILECAST_MDNS_ENABLED=false` in the Server. The
Supervisor advertises the same service type and TXT keys through the Avahi
daemon of the host, with the Avahi D-Bus API. Its base URL is the local
Player origin, not the public Studio origin. It advertises only on the
interface of the local address. See
[Tilecast Managed](tilecast-managed.md#discovery).

Android Player uses the standard `NsdManager` DNS-SD APIs.

Multicast discovery is an optional aid. Network configuration can block it. Examples include VLAN boundaries, AP isolation, and multicast filters.

If discovery does not operate, enter the local server URL manually. Discovery does not downgrade HTTPS or find Cloudflare Tunnel hostnames.

To test the Server DNS-SD advertisement, use a test network that permits multicast. From `apps/server`, run:

```sh
TILECAST_TEST_MDNS=1 go test ./internal/discovery -run TestAdvertiseDNSService
```

Tilecast Edge uses Avahi's `org.freedesktop.Avahi.Server.ServiceBrowserNew` method. It subscribes to browser signals before it creates the browser so it can receive cached results. The Server interface works on Avahi versions before and after 0.8. [Avahi release notes](https://github.com/avahi/avahi/releases/tag/v0.8)

If the signal stream fails or ends before the browse completes, Edge reports that discovery is unavailable. A browse can also complete at its time limit and return the results it collected.

[Phone setup](phone-setup.md) is a third source of the server address, enabled by default for early rollout on supported native Players. The draft hybrid protocol and physical devices still require qualification.
