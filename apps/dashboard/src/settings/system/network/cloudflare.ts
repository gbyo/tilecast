import type {
  CloudflareOperation,
  CloudflareResource,
  CloudflareSetupRequest,
  ManagedNetworkView,
} from "../../../api/domains/installation";

/**
 * Automatic Cloudflare setup. Tilecast asks for a temporary API token
 * with only the permissions setup needs, keeps it in Supervisor memory
 * for one setup, and discards it after the new address is confirmed.
 */

/**
 * Cloudflare permission group IDs for an account-owned token. Cloudflare
 * resolves a group by ID even when its display name changes. Configuration
 * Rules are a separate, optional permission.
 */
export const ACCOUNT_PERMISSIONS = {
  tunnel: "c07321b023e944ff818fec44d8203567",
  zone: "c8fed203ed3043cba015a93ad1616f1f",
  dns: "4755a26eedb94da69e1066d98aa820be",
  rules: "06f0526e6e464647bd61b63c54935235",
} as const;

const TOKEN_NAME = "Tilecast remote access setup";

function permissionKeys(entries: { key: string; type: "read" | "edit" }[]) {
  return encodeURIComponent(JSON.stringify(entries));
}

/**
 * The Cloudflare dashboard page that creates an account-owned token with
 * the setup permissions filled in. The Owner chooses the account and the
 * domains, sets an expiry, and creates the token there.
 */
export function accountTokenLink(rules: boolean) {
  const entries: { key: string; type: "read" | "edit" }[] = [
    { key: ACCOUNT_PERMISSIONS.tunnel, type: "edit" },
    { key: ACCOUNT_PERMISSIONS.zone, type: "read" },
    { key: ACCOUNT_PERMISSIONS.dns, type: "edit" },
  ];
  if (rules) entries.push({ key: ACCOUNT_PERMISSIONS.rules, type: "edit" });
  return `https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=${permissionKeys(entries)}&name=${encodeURIComponent(TOKEN_NAME)}`;
}

/**
 * The page that creates a user-owned token. User token templates accept
 * only short permission keys. There is none for tunnels or Configuration
 * Rules, so the Owner adds those permissions on that page.
 */
export function userTokenLink() {
  const entries: { key: string; type: "read" | "edit" }[] = [
    { key: "zone", type: "read" },
    { key: "dns", type: "edit" },
  ];
  return `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${permissionKeys(entries)}&accountId=*&zoneId=all&name=${encodeURIComponent(TOKEN_NAME)}`;
}

/**
 * A page can collect a token only when the browser treats it as secure:
 * HTTPS, or a loopback address on the host or through an SSH tunnel. The
 * Server enforces the same rule.
 */
export function canEnterToken() {
  return window.isSecureContext;
}

/** The SSH command that forwards the recovery port to this computer. */
export function sshCommand(view: ManagedNetworkView) {
  const port = view.network.recoveryPort;
  return `ssh -L ${port}:127.0.0.1:${port} <user>@<host>`;
}

/** Where to open Studio through the SSH tunnel. */
export function loopbackSetupURL(view: ManagedNetworkView) {
  return `http://127.0.0.1:${view.network.recoveryPort}/settings/system/network?setup=cloudflare`;
}

export const HOST_COMMAND = "sudo tilecast-admin network cloudflare authorize";

const labelPattern = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** Checks the name under the domain, for example "signage". */
export function labelProblem(label: string): "empty" | "format" | undefined {
  const value = label.trim().toLowerCase();
  if (!value) return "empty";
  if (!labelPattern.test(value)) return "format";
  return undefined;
}

export type CloudflareState = {
  zoneId: string;
  label: string;
  displays: CloudflareSetupRequest["displays"];
  localAddress: string;
  discovery: boolean;
  compatibility: boolean;
};

export function initialCloudflareState(
  view: ManagedNetworkView,
  recommended: string,
): CloudflareState {
  const local = view.network.local;
  return {
    zoneId: "",
    label: "signage",
    displays: "local",
    localAddress: local.enabled ? (local.address ?? recommended) : recommended,
    discovery: local.enabled ? view.network.discovery.enabled : true,
    compatibility: false,
  };
}

export function cloudflareRequest(
  view: ManagedNetworkView,
  authorizationId: string,
  state: CloudflareState,
): CloudflareSetupRequest {
  const local = view.network.local;
  const keepLocal = state.displays === "local";
  return {
    authorizationId,
    zoneId: state.zoneId,
    label: state.label.trim().toLowerCase(),
    revision: view.revision,
    displays: state.displays,
    local: keepLocal
      ? {
          enabled: true,
          address: state.localAddress,
          port: local.port ?? 8080,
          ...(local.hostname ? { hostname: local.hostname } : {}),
        }
      : { enabled: false },
    discovery: keepLocal
      ? {
          enabled: state.discovery,
          ...(view.network.discovery.interface
            ? { interface: view.network.discovery.interface }
            : {}),
        }
      : { enabled: false },
    compatibility: state.compatibility,
  };
}

/** Phases in which the operation still changes Cloudflare or the host. */
export function operationActive(operation: CloudflareOperation | undefined) {
  return (
    operation?.phase === "provisioning" ||
    operation?.phase === "applying" ||
    operation?.phase === "cleaning"
  );
}

/** The resources of an operation, in the order setup creates them. */
export function operationResources(
  operation: CloudflareOperation,
): CloudflareResource[] {
  return [
    operation.tunnel,
    operation.route,
    operation.dns,
    ...(operation.rule ? [operation.rule] : []),
  ];
}

/** Resources that cleanup did not remove. */
export function remainingResources(operation: CloudflareOperation) {
  return operationResources(operation).filter(
    (resource) =>
      resource.state === "created" ||
      resource.state === "unknown" ||
      resource.state === "kept",
  );
}

/** Supervisor codes that Studio explains in its own words. */
export const CLOUDFLARE_CODES = [
  "token_format",
  "token_invalid",
  "token_inactive",
  "no_zones",
  "permission_tunnel",
  "permission_zone",
  "permission_dns",
  "permission_missing",
  "dns_record_exists",
  "zone_unavailable",
  "hostname_invalid",
  "rate_limited",
  "quota",
  "conflict",
  "cloudflare_unavailable",
  "cancelled",
  "interrupted",
  "confirmation_expired",
] as const;
export type CloudflareCode = (typeof CLOUDFLARE_CODES)[number];

export function knownCode(code: string | undefined) {
  const bare = code?.replace(/^cloudflare_/, "");
  return CLOUDFLARE_CODES.find((item) => item === bare);
}
