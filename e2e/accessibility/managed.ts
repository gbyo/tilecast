import type { Page, Route } from "@playwright/test";
import type { components } from "@tilecast/api-schema/generated/openapi";
import { studioOrigin } from "./environment.mjs";

// The Tilecast Supervisor's answers, as the Server forwards them. The suite
// runs a real Server without a Supervisor, so these routes stand in for the
// host side of a Tilecast Managed installation. Every value is typed by the
// generated API contract. All other API calls reach the real Server.

type Schemas = components["schemas"];
const now = new Date().toISOString();
const earlier = new Date(Date.now() - 86_400_000).toISOString();

export type ManagedState = {
  connected: boolean;
  issues: boolean;
  runningJob?: "adoption" | "update";
};

const job = (
  kind: string,
  phase: string,
  progress: number,
): Schemas["ManagedJob"] => ({
  id: `job-${kind}`,
  kind,
  status: "running",
  phase,
  progress,
  requester: "studio",
  createdAt: now,
  startedAt: now,
  resources: [
    {
      id: "server",
      text: "Tilecast Server",
      state: "Working",
      percent: progress,
    },
  ],
});

const issue: Schemas["ManagedIssue"] = {
  key: "low-disk-disk-docker",
  severity: "warning",
  title: "Little free space for Docker",
  since: earlier,
  repairs: ["repair"],
  freeBytes: 2_000_000_000,
};

export function installation(
  state: ManagedState,
): Schemas["InstallationStatus"] {
  return {
    method: "managed",
    health: state.issues ? "attention" : "healthy",
    maintenance: false,
    server: {
      version: "0.28.0",
      channel: "stable",
      commit: "a".repeat(40),
      buildDate: earlier,
      uptimeSeconds: 3600,
    },
    release: {
      verification: "verified",
      channel: "stable",
      version: "0.28.0",
      verifiedAt: earlier,
    },
    connection: state.connected
      ? { state: "connected", checkedAt: now, lastContactAt: now }
      : {
          state: "unavailable",
          reason: "unreachable",
          checkedAt: now,
          lastContactAt: earlier,
        },
    supervisor: { version: "0.28.0", protocol: 1 },
    operations: state.connected
      ? [
          "diagnostics",
          "jobs",
          "logs",
          "repair",
          "restart",
          "email-settings",
          "resources",
          "network",
          "network-change",
          "network-cloudflare",
        ]
      : [],
    ...(state.runningJob
      ? {
          runningJob:
            state.runningJob === "adoption"
              ? job("adoption", "creating-backup", 35)
              : job("server-update", "downloading-update", 60),
        }
      : {}),
    issues: state.issues ? [issue] : [],
    services: [
      {
        service: "server",
        state: "running",
        health: "healthy",
        startedAt: earlier,
        restarts: 0,
      },
      {
        service: "postgres",
        state: "running",
        health: "healthy",
        startedAt: earlier,
        restarts: 0,
      },
    ],
    checks: [
      { id: "server", status: "pass" },
      { id: "database", status: "pass" },
      { id: "media", status: "pass" },
    ],
    checkedAt: now,
  };
}

const network: Schemas["ManagedNetworkView"] = {
  revision: 5,
  schemaVersion: 2,
  legacy: false,
  tlsMode: "none",
  network: {
    recoveryPort: 8080,
    local: { enabled: true, address: "192.168.1.10", port: 8080 },
    remote: { mode: "none" },
    discovery: { enabled: true },
  },
  studioOrigin: "http://192.168.1.10:8080",
  playerOrigins: [{ kind: "local", url: "http://192.168.1.10:8080" }],
  recoveryUrl: "http://127.0.0.1:8080",
  available: { managedHttps: true, cloudflareTunnel: true },
  discovery: {
    state: "advertising",
    name: "Tilecast - Springfield",
    since: earlier,
  },
};

const interfaces: Schemas["ManagedInterfaceReport"] = {
  interfaces: [
    {
      name: "eth0",
      kind: "ethernet",
      up: true,
      defaultRoute: true,
      excluded: false,
      requiresExplicit: false,
      addresses: [
        {
          address: "192.168.1.10",
          prefix: 24,
          family: "ipv4",
          scope: "private",
          dynamic: false,
          dynamicKnown: true,
          usable: true,
        },
      ],
    },
  ],
  recommendation: {
    interface: "eth0",
    address: "192.168.1.10",
    dynamic: false,
  },
};

const networkPlan: Schemas["ManagedNetworkPlan"] = {
  revision: 5,
  network: {
    ...network.network,
    local: { enabled: true, address: "192.168.1.10", port: 8081 },
  },
  studioOrigin: "http://192.168.1.10:8081",
  previousOrigin: "http://192.168.1.10:8080",
  playerOrigins: [{ kind: "local", url: "http://192.168.1.10:8081" }],
  requiresConfirmation: true,
  checks: [
    { id: "port", status: "pass", code: "port_free" },
    {
      id: "players",
      status: "warn",
      code: "players_move",
      detail: "Players follow the new address after the change.",
    },
  ],
  ready: true,
};

const available: Schemas["ManagedAvailableRelease"] = {
  version: "0.29.0",
  channel: "stable",
  releaseCommit: "b".repeat(40),
  serverCommit: "b".repeat(40),
  inheritedServer: false,
  assessment: {
    version: "0.29.0",
    channel: "stable",
    newer: true,
    installable: true,
    requiresSupervisor: false,
    blockers: [],
    warnings: [],
    changes: ["server"],
  },
};
const installed = {
  version: "0.28.0",
  channel: "stable" as const,
  verified: true,
  generation: 3,
};

const updates: Schemas["ManagedUpdates"] = {
  installed,
  configured: true,
  policy: { channel: "stable", automaticChecks: true },
  check: { checkedAt: now, succeeded: true, channel: "stable", available },
  history: [],
  supervisor: {
    version: "0.28.0",
    protocol: 1,
    pending: false,
    development: false,
  },
};

const updatePlan: Schemas["ManagedUpdatePlan"] = {
  installed,
  target: available,
  installable: true,
  checks: [
    { id: "release", status: "pass" },
    { id: "provenance", status: "pass" },
    { id: "storage", status: "pass" },
  ],
  recoveryEstimateBytes: 1_500_000_000,
  restarts: ["server"],
};

const offsite: Schemas["ManagedOffsite"] = {
  configured: true,
  description: "/backup/tilecast",
  retention: { keepDaily: 7, keepWeekly: 4, keepMonthly: 12 },
  automaticCopies: true,
  passwordSet: true,
  credentialsSet: false,
  approvedRoots: ["/backup"],
  resticAvailable: true,
  sameDisk: true,
  status: {},
};

const snapshots: Schemas["ManagedOffsiteSnapshot"][] = [
  {
    id: "a".repeat(64),
    shortId: "aaaaaaaa",
    time: earlier,
    archive: "tilecast-backup-20261201T020000Z-scheduled.tar",
    sizeBytes: 52_000_000,
    protected: true,
  },
];

const recoveryPoints: Schemas["ManagedRecoveryPoint"][] = [
  {
    archive: "tilecast-backup-20261201T020000Z-pre-update.tar",
    sizeBytes: 52_000_000,
    schemaVersion: 139,
    serverVersion: "0.27.0",
    createdAt: earlier,
    verifiedAt: earlier,
    protected: true,
  },
];

const diagnostics: Schemas["ManagedDiagnostics"] = {
  checks: [
    { id: "docker", status: "pass" },
    { id: "disk", status: "warn" },
    { id: "time", status: "pass" },
  ],
  issues: [issue],
};

const configuration: Schemas["ConfigurationReport"] = {
  method: "managed",
  settings: [
    {
      key: "TILECAST_PUBLIC_URL",
      section: "network",
      owner: "installation",
      secret: false,
      configured: true,
      matchesDefault: false,
      restartRequired: true,
      value: "http://192.168.1.10:8080",
    },
    {
      key: "TILECAST_SMTP_PASSWORD",
      section: "email",
      owner: "installation",
      secret: true,
      configured: true,
      matchesDefault: false,
      editableThrough: "email",
      restartRequired: false,
    },
  ],
};

const email: Schemas["ManagedEmailView"] = {
  revision: 2,
  email: {
    host: "smtp.example.org",
    port: 587,
    username: "signage",
    tls: "starttls",
    passwordSet: true,
    allowInsecure: false,
    allowPlaintextAuth: false,
  },
};

const logs: Schemas["ManagedLogs"] = {
  service: "server",
  lines: [
    '{"level":"INFO","msg":"HTTP request","path":"/readyz","status":200}',
  ],
  truncated: false,
};

const fulfill = (route: Route, data: unknown, status = 200) =>
  route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(status < 400 ? { data } : data),
  });

/** Answer the Supervisor-backed routes for a Managed installation. */
export async function stubManaged(page: Page, state: ManagedState) {
  await page.route(
    /\/api\/v1\/system\/(installation|configuration|managed\/.*)$|\/api\/v1\/system\/managed\/[^?]*\?.*$/,
    (route) => {
      const path = new URL(route.request().url()).pathname.replace(
        "/api/v1/system/",
        "",
      );
      const method = route.request().method();
      if (path === "installation") return fulfill(route, installation(state));
      if (!state.connected)
        return fulfill(
          route,
          {
            error: {
              code: "supervisor_unavailable",
              message: "The Tilecast Supervisor is not reachable.",
            },
          },
          503,
        );
      if (path === "configuration") return fulfill(route, configuration);
      const answers: Record<string, unknown> = {
        "managed/diagnostics": diagnostics,
        "managed/jobs": {
          items: state.runningJob ? [installation(state).runningJob] : [],
        },
        "managed/logs": logs,
        "managed/email": email,
        "managed/network": network,
        "managed/network/interfaces": interfaces,
        "managed/network/plan": networkPlan,
        "managed/updates": updates,
        "managed/updates/plan": updatePlan,
        "managed/backups/offsite": offsite,
        "managed/backups/offsite/snapshots": snapshots,
        "managed/backups/recovery-points": recoveryPoints,
      };
      if (method === "GET" || path.endsWith("/plan")) {
        if (path in answers) return fulfill(route, answers[path]);
        const running = installation(state).runningJob;
        if (running && path === `managed/jobs/${running.id}`)
          return fulfill(route, running);
      }
      return fulfill(
        route,
        { error: { code: "not_stubbed", message: `${method} ${path}` } },
        501,
      );
    },
  );
}

const cloudflareZone = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
const cloudflareResource = (
  kind: Schemas["ManagedCloudflareResource"]["kind"],
  name: string,
  state: Schemas["ManagedCloudflareResource"]["state"],
  target?: string,
): Schemas["ManagedCloudflareResource"] => ({
  kind,
  name,
  state,
  ...(target ? { target } : {}),
});

/**
 * Answer automatic Cloudflare setup as the Supervisor does. The tunnel
 * address stands in for the Studio origin of the test, so Studio can
 * confirm the change from the address it moves to. Register after
 * stubManaged: later routes answer first.
 */
export async function stubCloudflare(page: Page) {
  let phase: "idle" | "applying" | "committed" = "idle";
  const tunnel = "tilecast-signage-example-org-1a2b3c4d";
  const operation = (
    current: Schemas["ManagedCloudflareOperation"]["phase"],
  ): Schemas["ManagedCloudflareOperation"] => ({
    id: "cf-op-1",
    jobId: "job-cloudflare",
    phase: current,
    accountId: "0123456789abcdef0123456789abcdef",
    zoneId: cloudflareZone,
    zoneName: "example.org",
    hostname: "signage.example.org",
    displays: "local",
    compatibility: false,
    transactionId: "tx-cloudflare",
    tunnel: cloudflareResource("tunnel", tunnel, "created"),
    route: cloudflareResource(
      "tunnel-route",
      "signage.example.org",
      "created",
      "http://server:8080",
    ),
    dns: cloudflareResource("dns-record", "signage.example.org", "created"),
    createdAt: now,
    updatedAt: now,
  });
  const view = (): Schemas["ManagedNetworkView"] => {
    if (phase === "idle") return network;
    if (phase === "applying")
      return {
        ...network,
        transaction: {
          id: "tx-cloudflare",
          jobId: "job-cloudflare",
          phase: "awaiting-confirmation",
          previousGeneration: 3,
          candidateGeneration: 4,
          previousOrigin: network.studioOrigin,
          candidateOrigin: studioOrigin,
          requiresConfirmation: true,
          deadline: new Date(Date.now() + 600_000).toISOString(),
          checks: [{ id: "route", status: "pass", code: "route_verified" }],
          createdAt: now,
          updatedAt: now,
        },
        cloudflare: { operation: operation("applying") },
      };
    return {
      ...network,
      tlsMode: "cloudflare",
      network: {
        ...network.network,
        remote: {
          mode: "cloudflare-tunnel",
          hostname: "signage.example.org",
          tokenSet: true,
          tunnelId: "6ff42ae2-765d-4adf-8112-31c55c1551ef",
        },
      },
      studioOrigin: "https://signage.example.org",
      playerOrigins: [
        { kind: "local", url: "http://192.168.1.10:8080" },
        { kind: "remote", url: "https://signage.example.org" },
      ],
      cloudflare: { result: operation("committed") },
    };
  };
  const authorization: Schemas["ManagedCloudflareAuthorization"] = {
    id: "cf-auth-1",
    kind: "account",
    source: "studio",
    createdAt: now,
    expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
    truncated: false,
    zones: [
      {
        id: cloudflareZone,
        name: "example.org",
        accountId: "0123456789abcdef0123456789abcdef",
        accountName: "Springfield Library",
        usable: true,
      },
    ],
  };
  await page.route(
    /\/api\/v1\/system\/managed\/(network|network\/cloudflare\/.*|network\/transaction\/confirm|jobs\/job-cloudflare)$/,
    (route) => {
      const path = new URL(route.request().url()).pathname.replace(
        "/api/v1/system/managed/",
        "",
      );
      const method = route.request().method();
      switch (path) {
        case "network":
          return fulfill(route, view());
        case "network/cloudflare/authorization":
          return method === "GET"
            ? fulfill(
                route,
                {
                  error: {
                    code: "cloudflare_authorization_required",
                    message: "Authorize Cloudflare again.",
                  },
                },
                409,
              )
            : fulfill(route, authorization);
        case "network/cloudflare/hostname":
          return fulfill(route, {
            hostname: "signage.example.org",
            available: true,
          });
        case "network/cloudflare/plan":
          return fulfill(route, {
            plan: {
              hostname: "signage.example.org",
              zone: authorization.zones[0],
              ready: true,
              checks: [],
              resources: [
                cloudflareResource("tunnel", tunnel, "planned"),
                cloudflareResource(
                  "tunnel-route",
                  "signage.example.org",
                  "planned",
                  "http://server:8080",
                ),
                cloudflareResource(
                  "dns-record",
                  "signage.example.org",
                  "planned",
                  "CNAME to the tunnel",
                ),
              ],
              network: {
                ...networkPlan,
                network: view().network,
                studioOrigin: "https://signage.example.org",
                previousOrigin: network.studioOrigin,
                playerOrigins: [
                  { kind: "local", url: "http://192.168.1.10:8080" },
                  { kind: "remote", url: "https://signage.example.org" },
                ],
                checks: [],
              },
            },
            passkeys: {
              changes: false,
              affectedUsers: 0,
              ownerHasFallback: true,
              blocked: false,
            },
          });
        case "network/cloudflare/provision":
          phase = "applying";
          return fulfill(
            route,
            job("cloudflare-provision", "cloudflare-connector", 45),
            202,
          );
        case "jobs/job-cloudflare":
          return fulfill(route, {
            ...job("cloudflare-provision", "awaiting-confirmation", 95),
            id: "job-cloudflare",
          });
        case "network/transaction/confirm":
          phase = "committed";
          return fulfill(route, { id: "tx-cloudflare" });
      }
      return fulfill(
        route,
        { error: { code: "not_stubbed", message: `${method} ${path}` } },
        501,
      );
    },
  );
}

const archive: Schemas["RecoveryArchive"] = {
  id: "3f0e5a2b-6f5e-4a39-9a51-1f7d8a0c2b11",
  fileName: "tilecast-backup-20261201T020000Z-manual.tar",
  kind: "imported",
  status: "complete",
  sizeBytes: 52_000_000,
  archiveSha256: "c".repeat(64),
  tilecastVersion: "0.27.0",
  schemaVersion: 139,
  installationId: "6b1f0c4e-2f43-4c5c-8f1e-0f4e7d8c9a10",
  verification: "verified",
  verifiedAt: earlier,
  createdAt: earlier,
};

/**
 * Offer a first-run restore, as a Server linked to a Supervisor does, and
 * answer the recovery session routes.
 */
export async function stubRecovery(page: Page) {
  await page.route("**/api/v1/auth/status", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { data: Record<string, unknown> };
    await route.fulfill({
      response,
      json: { data: { ...body.data, restoreAvailable: true } },
    });
  });
  await page.route("**/api/v1/setup/recovery/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace(
      "/api/v1/setup/recovery/",
      "",
    );
    const method = route.request().method();
    if (path === "session" && method === "POST")
      return fulfill(route, {
        token: `tc_recovery_${"d".repeat(64)}`,
        expiresAt: new Date(Date.now() + 7_200_000).toISOString(),
      });
    if (path === "session") return fulfill(route, {});
    if (path === "archives") return fulfill(route, [archive]);
    if (path === "offsite")
      return fulfill(route, { ...offsite, configured: false });
    if (path === "installations") return fulfill(route, []);
    return fulfill(
      route,
      { error: { code: "not_stubbed", message: `${method} ${path}` } },
      501,
    );
  });
}
