import type {
  ManagedInterfaceReport,
  ManagedNetwork,
  ManagedNetworkRequest,
  ManagedNetworkView,
  RemoteMode,
} from "../../../api/domains/installation";

/**
 * The setups an Owner chooses from. "mixed" is one of the remote modes
 * with local Players turned on: staff use the public address while
 * screens on the site keep using the local network.
 */
export const SETUPS = [
  "local",
  "mixed",
  "cloudflare-tunnel",
  "managed-https",
  "external-proxy",
] as const;
export type Setup = (typeof SETUPS)[number];

export const REMOTE_MODES = [
  "cloudflare-tunnel",
  "managed-https",
  "external-proxy",
] as const satisfies readonly RemoteMode[];

export type WizardState = {
  setup: Setup;
  /** The remote mode of a mixed setup. */
  mixedMode: (typeof REMOTE_MODES)[number];
  localAddress: string;
  localPort: string;
  localHostname: string;
  discovery: boolean;
  hostname: string;
  proxyAddresses: string[];
  acmeEmail: string;
  upstream: "host" | "network";
  upstreamAddress: string;
  publicPort: string;
  token: string;
};

/** The setup the current settings describe. */
export function setupOf(network: ManagedNetwork): Setup {
  const mode = network.remote.mode;
  if (mode === "none") return "local";
  return network.local.enabled ? "mixed" : mode;
}

/** The remote mode a setup uses. */
export function remoteModeOf(state: WizardState): RemoteMode {
  if (state.setup === "local") return "none";
  if (state.setup === "mixed") return state.mixedMode;
  return state.setup;
}

/** Local access is part of the local and mixed setups. */
export function usesLocal(state: WizardState) {
  return state.setup === "local" || state.setup === "mixed";
}

function usableAddresses(
  report: ManagedInterfaceReport | undefined,
  allowPublic = false,
) {
  return (report?.interfaces ?? [])
    .filter((item) => !item.excluded && item.up)
    .flatMap((item) =>
      item.addresses
        .filter(
          (address) =>
            address.usable || (allowPublic && address.reason === "public"),
        )
        .map((address) => ({
          ...address,
          interface: item.name,
          vpn: item.requiresExplicit,
        })),
    );
}

/** Addresses an Owner may choose, with VPN addresses last. */
export function addressChoices(report: ManagedInterfaceReport | undefined) {
  return usableAddresses(report).sort((a, b) => Number(a.vpn) - Number(b.vpn));
}

/** HTTPS can bind public host addresses; plain HTTP cannot. */
export function proxyAddressChoices(
  report: ManagedInterfaceReport | undefined,
) {
  return usableAddresses(report, true).sort(
    (a, b) => Number(a.vpn) - Number(b.vpn),
  );
}

/** Initial wizard values from the current settings and host. */
export function initialState(
  view: ManagedNetworkView,
  report: ManagedInterfaceReport | undefined,
): WizardState {
  const network = view.network;
  const recommended =
    report?.recommendation?.address ?? addressChoices(report)[0]?.address ?? "";
  const localAddress = network.local.enabled
    ? (network.local.address ?? recommended)
    : recommended;
  const mode = network.remote.mode;
  return {
    setup: setupOf(network),
    mixedMode: mode === "none" ? "cloudflare-tunnel" : mode,
    localAddress,
    localPort: String(network.local.port ?? 8080),
    localHostname: network.local.hostname ?? "",
    discovery: network.local.enabled ? network.discovery.enabled : true,
    hostname: network.remote.hostname ?? "",
    proxyAddresses:
      network.remote.proxyAddresses ?? (localAddress ? [localAddress] : []),
    acmeEmail: network.remote.acmeEmail ?? "",
    upstream:
      network.remote.upstreamAddress &&
      network.remote.upstreamAddress !== "127.0.0.1" &&
      network.remote.upstreamAddress !== "::1"
        ? "network"
        : "host",
    upstreamAddress:
      network.remote.upstreamAddress &&
      network.remote.upstreamAddress !== "127.0.0.1"
        ? network.remote.upstreamAddress
        : localAddress,
    publicPort: String(network.remote.port ?? 443),
    token: "",
  };
}

/** Turns the wizard values into the request the Server expects. */
export function buildRequest(
  view: ManagedNetworkView,
  state: WizardState,
): ManagedNetworkRequest {
  const mode = remoteModeOf(state);
  const local = usesLocal(state);
  const network: ManagedNetwork = {
    recoveryPort: view.network.recoveryPort,
    local: local
      ? {
          enabled: true,
          address: state.localAddress,
          port: Number(state.localPort),
          ...(state.localHostname.trim()
            ? { hostname: state.localHostname.trim().toLowerCase() }
            : {}),
        }
      : { enabled: false },
    remote: { mode },
    discovery:
      local && state.discovery ? { enabled: true } : { enabled: false },
  };
  const hostname = state.hostname.trim().toLowerCase().replace(/\.$/, "");
  if (mode !== "none") network.remote.hostname = hostname;
  if (mode === "managed-https") {
    network.remote.proxyAddresses = state.proxyAddresses;
    if (state.acmeEmail.trim())
      network.remote.acmeEmail = state.acmeEmail.trim();
  }
  if (mode === "external-proxy") {
    network.remote.upstreamAddress =
      state.upstream === "host" ? "127.0.0.1" : state.upstreamAddress;
    const port = Number(state.publicPort);
    if (port && port !== 443) network.remote.port = port;
  }
  const token = state.token.trim();
  const tunnelStored =
    view.network.remote.mode === "cloudflare-tunnel" &&
    view.network.remote.tokenSet === true;
  let tokenAction: ManagedNetworkRequest["tokenAction"] = "keep";
  if (mode === "cloudflare-tunnel" && token) tokenAction = "replace";
  else if (mode !== "cloudflare-tunnel" && tunnelStored) tokenAction = "remove";
  return {
    revision: view.revision,
    network,
    tokenAction,
    ...(tokenAction === "replace" ? { token } : {}),
  };
}

/** The upstream an external proxy forwards to. */
export function upstreamOf(state: WizardState, recoveryPort: number) {
  if (state.upstream === "host") return `http://127.0.0.1:${recoveryPort}`;
  if (!state.upstreamAddress) return "";
  const port =
    state.upstreamAddress === state.localAddress && usesLocal(state)
      ? state.localPort
      : String(recoveryPort);
  const host = state.upstreamAddress.includes(":")
    ? `[${state.upstreamAddress}]`
    : state.upstreamAddress;
  return `http://${host}:${port}`;
}

export const PROXY_KINDS = ["caddy", "nginx", "traefik", "apache"] as const;
export type ProxyKind = (typeof PROXY_KINDS)[number];

/**
 * A working configuration for a reverse proxy the administrator runs. It
 * forwards everything, keeps WebSockets open, allows large uploads, and
 * passes the forwarded headers.
 */
export function proxyExample(
  kind: ProxyKind,
  hostname: string,
  upstream: string,
): string {
  const host = hostname || "signage.example.org";
  if (!upstream) return "";
  let target: URL;
  try {
    target = new URL(upstream);
  } catch {
    return "";
  }
  switch (kind) {
    case "caddy":
      return `${host} {
\treverse_proxy ${target.host}
}`;
    case "nginx":
      return `server {
    listen 443 ssl;
    server_name ${host};
    # ssl_certificate and ssl_certificate_key for ${host}

    client_max_body_size 0;

    location / {
        proxy_pass ${upstream};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 1h;
        proxy_buffering off;
        proxy_request_buffering off;
    }
}

# In the http block:
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}`;
    case "traefik":
      return `http:
  routers:
    tilecast:
      rule: "Host(\`${host}\`)"
      entryPoints: [websecure]
      service: tilecast
      tls:
        certResolver: letsencrypt
  services:
    tilecast:
      loadBalancer:
        servers:
          - url: "${upstream}"`;
    case "apache":
      return `<VirtualHost *:443>
    ServerName ${host}
    # SSLEngine on, SSLCertificateFile and SSLCertificateKeyFile for ${host}

    ProxyPreserveHost On
    ProxyRequests Off
    RequestHeader set X-Forwarded-Proto "https"
    ProxyPass / ${upstream}/ upgrade=websocket timeout=3600
    ProxyPassReverse / ${upstream}/
</VirtualHost>
# Needs mod_proxy, mod_proxy_http, mod_headers, and Apache 2.4.47 or later.`;
  }
}

/** The command that installs a Linux Player against an origin. */
export function linuxInstallCommand(origin: string, local: boolean) {
  // The local installer writes the local address into the Player. The
  // URL is quoted because a shell expands "?".
  if (local)
    return `curl -fsSL '${origin}/install.sh?network=local' | sudo bash`;
  return `curl -fsSL ${origin}/install.sh | sudo bash`;
}

const labelPattern = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** The same host name rule the Supervisor applies to a public name. */
export function hostnameProblem(
  value: string,
): "required" | "format" | "notPublic" | undefined {
  const name = value.trim().toLowerCase().replace(/\.$/, "");
  if (!name) return "required";
  if (name.length > 253) return "format";
  const labels = name.split(".");
  if (!labels.every((label) => labelPattern.test(label))) return "format";
  if (/^[0-9.]+$/.test(name) || name.includes(":")) return "format";
  if (labels.length < 2) return "notPublic";
  const last = labels[labels.length - 1] ?? "";
  if (
    [
      "local",
      "localhost",
      "internal",
      "invalid",
      "test",
      "example",
      "home",
      "lan",
      "arpa",
    ].includes(last)
  )
    return "notPublic";
  return undefined;
}

/** Minutes and seconds left until a deadline. */
export function remaining(deadline: string | undefined, now: number) {
  if (!deadline) return undefined;
  const seconds = Math.max(0, Math.round((Date.parse(deadline) - now) / 1000));
  return {
    minutes: Math.floor(seconds / 60),
    seconds: seconds % 60,
    total: seconds,
  };
}

/** The Network page path, appended to a candidate origin. */
export const NETWORK_PATH = "/settings/system/network";

export const KNOWN_CHECK_CODES = [
  "address_present",
  "address_missing",
  "address_dynamic",
  "interface_down",
  "interface_internal",
  "interfaces_unreadable",
  "discovery_interface",
  "discovery_interface_missing",
  "port_free",
  "port_in_use",
  "ports_unknown",
  "dns_resolved",
  "dns_unresolved",
  "dns_local",
  "route_ok",
  "tls_invalid",
  "timeout",
  "unreachable",
  "unsafe_target",
  "cloudflare_access",
  "cloudflare_challenge",
  "cloudflare_blocked",
  "tunnel_no_route",
  "tunnel_bad_origin",
  "redirected",
  "http_status",
  "not_tilecast",
  "identity_mismatch",
] as const;
