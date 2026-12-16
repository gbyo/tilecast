# LAN discovery

Tilecast Container advertises `_tilecast._tcp.local` from the Server when `TILECAST_MDNS_ENABLED=true`. TXT records contain this information:

- `path=/api/v1/system/identity`
- `base-url` from `TILECAST_PUBLIC_URL`
- `api-version=v1`
- `installation-id` as a UUID

Tilecast Managed sets `TILECAST_MDNS_ENABLED=false` in the Server. The
Supervisor advertises the same service type and TXT keys through the Avahi
daemon of the host, with the Avahi D-Bus API. Its base URL is the local
Player origin, not the public Studio origin. It advertises only on the
interface of the local address. See
[Tilecast Managed](tilecast-managed.md#discovery).

Android Player uses the standard `NsdManager` DNS-SD APIs.

When Managed has a separate HTTPS Studio origin, the Supervisor adds
`studio-url` to the same record. The value can contain up to 244 bytes.
During a network change, the previous origin stays in use until commit.
The Player port and `base-url` do not change. Edge, Windows and Android
read `base-url` and ignore the extra key. Container and local-only
installations need only the four required keys.

The [iOS app](ios-app.md#nearby-servers) checks the selected origin
against the public identity endpoint. A failed HTTPS check stops setup.

Multicast discovery is an optional aid. Network configuration can block it. Examples include VLAN boundaries, AP isolation, and multicast filters.

If discovery does not operate, enter the Studio address manually in the app or the Player address on a display.

To test the Server DNS-SD advertisement, use a test network that permits multicast. From `apps/server`, run:

```sh
TILECAST_TEST_MDNS=1 go test ./internal/discovery -run TestAdvertiseDNSService
```

## Device checks

On an iPhone and an iPad, open Add Server with Local Network access
unset. Start a search and grant access. Check these cases:

1. Advertise a Container server and a local Managed server. Check that
   each appears once. Stop one advertiser and check that its row goes away.
2. Enable remote access on Managed. Check that the app shows the HTTPS
   address and Edge, Windows and Android still find the local address.
3. Make the HTTPS origin unreachable. Check that the app reports the
   error and does not try HTTP. Scan the Studio code and cancel before Add.
4. Change Wi-Fi networks, block multicast, then revoke Local Network
   access. Check the list after each change. Check that manual entry
   still works with a reachable public HTTPS server.

## Player discovery

Tilecast Edge uses Avahi's `org.freedesktop.Avahi.Server.ServiceBrowserNew` method. It subscribes to browser signals before it creates the browser so it can receive cached results. The Server interface works on Avahi versions before and after 0.8. [Avahi release notes](https://github.com/avahi/avahi/releases/tag/v0.8)

If the signal stream fails or ends before the browse completes, Edge reports that discovery is unavailable. A browse can also complete at its time limit and return the results it collected.

[Phone setup](phone-setup.md) is a third source of the server address, enabled by default for early rollout on supported native Players. The draft hybrid protocol and physical devices still require qualification.
