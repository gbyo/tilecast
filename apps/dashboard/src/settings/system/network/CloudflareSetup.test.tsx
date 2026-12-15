// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CloudflareOperation,
  InstallationStatus,
  ManagedNetworkView,
} from "../../../api/domains/installation";
import { SystemNetwork } from "../SystemNetwork";
import { accountTokenLink, userTokenLink } from "./cloudflare";
import { CloudflareSetup } from "./CloudflareSetup";
import "../../../i18n";

vi.mock("../../../auth/AuthProvider", () => ({
  useAuth: () => ({
    status: { authenticated: true, user: { role: "owner" }, csrfToken: "csrf" },
  }),
}));
vi.mock("../../../auth/capabilities", () => ({
  useCapabilities: () => ({ isOwner: true, can: () => true }),
}));

const now = "2026-12-01T12:00:00Z";
const apiToken = "cf-api-token-0123456789abcdefghijklmnopqrstuv";
const zone = "a1b2c3d4e5f60718293a4b5c6d7e8f90";

const installation = (operations: string[]): InstallationStatus => ({
  method: "managed",
  health: "healthy",
  maintenance: false,
  server: {
    version: "0.28.0",
    channel: "stable",
    commit: "",
    buildDate: "",
    uptimeSeconds: 10,
  },
  release: { verification: "verified", channel: "stable", version: "0.28.0" },
  connection: { state: "connected", checkedAt: now },
  operations,
  issues: [],
  services: [],
  checks: [],
  checkedAt: now,
});

const baseView = (): ManagedNetworkView => ({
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
  discovery: { state: "advertising", since: now },
});

const authorization = {
  id: "auth-1",
  kind: "account",
  source: "studio",
  createdAt: now,
  expiresAt: "2026-12-01T12:30:00Z",
  truncated: false,
  zones: [
    {
      id: zone,
      name: "example.org",
      accountId: "acct",
      accountName: "Example",
      usable: true,
    },
    {
      id: "f0e1d2c3b4a5968778695a4b3c2d1e0f",
      name: "example.net",
      accountId: "other",
      accountName: "Other",
      usable: false,
      reason: "tunnel_permission",
    },
  ],
};

const resource = (
  kind: CloudflareOperation["tunnel"]["kind"],
  name: string,
  state: CloudflareOperation["tunnel"]["state"],
) => ({ kind, name, state });

let operations: string[];
let view: ManagedNetworkView;
let hostAuthorization: boolean;
let taken: boolean;
let requests: { path: string; method: string; body?: unknown }[];

function respond(data: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(status < 400 ? { data } : data), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

function setSecure(value: boolean) {
  Object.defineProperty(window, "isSecureContext", {
    value,
    configurable: true,
  });
}

beforeEach(() => {
  operations = ["network", "network-change", "network-cloudflare"];
  view = baseView();
  hostAuthorization = false;
  taken = false;
  requests = [];
  setSecure(true);
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.url;
      const path = new URL(url, "http://localhost").pathname;
      const verb = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" && init.body
          ? (JSON.parse(init.body) as unknown)
          : undefined;
      requests.push({ path, method: verb, body });
      if (path.endsWith("/system/installation"))
        return respond(installation(operations));
      if (path.endsWith("/system/configuration"))
        return respond({ method: "managed", settings: [] });
      if (path.endsWith("/network/interfaces"))
        return respond({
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
          recommendation: { interface: "eth0", address: "192.168.1.10" },
        });
      if (path.endsWith("/cloudflare/authorization") && verb === "GET")
        return hostAuthorization
          ? respond({ ...authorization, source: "host" })
          : respond(
              {
                error: {
                  code: "cloudflare_authorization_required",
                  message: "Authorize Cloudflare again.",
                },
              },
              409,
            );
      if (path.endsWith("/cloudflare/authorization"))
        return respond(authorization);
      if (path.endsWith("/cloudflare/hostname"))
        return respond(
          taken
            ? {
                hostname: "signage.example.org",
                available: false,
                code: "dns_record_exists",
                recordTypes: ["A"],
              }
            : { hostname: "signage.example.org", available: true },
        );
      if (path.endsWith("/cloudflare/plan"))
        return respond({
          plan: {
            hostname: "signage.example.org",
            zone: authorization.zones[0],
            ready: true,
            checks: [],
            resources: [
              resource(
                "tunnel",
                "tilecast-signage-example-org-1a2b3c4d",
                "planned",
              ),
              {
                ...resource("tunnel-route", "signage.example.org", "planned"),
                target: "http://server:8080",
              },
              {
                ...resource("dns-record", "signage.example.org", "planned"),
                target: "CNAME to the tunnel",
              },
            ],
            network: {
              revision: 5,
              network: view.network,
              studioOrigin: "https://signage.example.org",
              previousOrigin: view.studioOrigin,
              playerOrigins: [
                { kind: "local", url: "http://192.168.1.10:8080" },
                { kind: "remote", url: "https://signage.example.org" },
              ],
              requiresConfirmation: true,
              ready: true,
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
      if (path.endsWith("/cloudflare/provision"))
        return respond(
          {
            id: "job-1",
            kind: "cloudflare-provision",
            status: "queued",
            progress: 0,
            requester: "studio",
            createdAt: now,
          },
          202,
        );
      if (path.endsWith("/cloudflare/cleanup"))
        return respond(
          {
            id: "job-2",
            kind: "cloudflare-cleanup",
            status: "queued",
            progress: 0,
            requester: "studio",
            createdAt: now,
          },
          202,
        );
      if (path.includes("/managed/jobs/"))
        return respond({
          id: "job-1",
          kind: "cloudflare-provision",
          status: "running",
          phase: "cloudflare-tunnel",
          progress: 15,
          requester: "studio",
          createdAt: now,
        });
      if (path.endsWith("/managed/network")) return respond(view);
      return respond({ error: { code: "not_found", message: path } }, 404);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(path = "/settings/system/network?setup=remote") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <SystemNetwork />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("token links", () => {
  it("prefill only the setup permissions", () => {
    const account = new URL(accountTokenLink(false));
    const keys = JSON.parse(
      account.searchParams.get("permissionGroupKeys") ?? "[]",
    ) as { key: string; type: string }[];
    expect(account.origin).toBe("https://dash.cloudflare.com");
    expect(keys.map((key) => key.type)).toEqual(["edit", "read", "edit"]);
    expect(
      JSON.parse(
        new URL(accountTokenLink(true)).searchParams.get(
          "permissionGroupKeys",
        ) ?? "[]",
      ),
    ).toHaveLength(4);
    const user = new URL(userTokenLink());
    expect(user.pathname).toBe("/profile/api-tokens");
    expect(user.searchParams.get("permissionGroupKeys")).toBe(
      JSON.stringify([
        { key: "zone", type: "read" },
        { key: "dns", type: "edit" },
      ]),
    );
  });
});

describe("automatic Cloudflare setup", () => {
  it("is recommended for remote access and creates only what the review lists", async () => {
    const user = userEvent.setup();
    setup();
    const automatic = await screen.findByRole("radio", {
      name: /Automatic Cloudflare setup/,
    });
    expect(automatic).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Next" }));

    await user.type(await screen.findByLabelText("API token"), apiToken);
    await user.click(screen.getByRole("button", { name: "Verify token" }));
    const authorize = requests.find(
      (request) =>
        request.path.endsWith("/cloudflare/authorization") &&
        request.method === "POST",
    );
    expect(authorize?.body).toEqual({ token: apiToken });

    expect(
      await screen.findByRole("option", {
        name: "example.net (no tunnel permission)",
      }),
    ).toBeDisabled();
    taken = true;
    await user.click(screen.getByRole("button", { name: "Check name" }));
    expect(
      await screen.findByText(/signage\.example\.org already has DNS records/),
    ).toBeInTheDocument();
    taken = false;
    await user.click(screen.getByRole("button", { name: "Check name" }));
    await user.click(
      await screen.findByRole("radio", {
        name: /Screens at this site use the local network/,
      }),
    );
    await user.click(screen.getByRole("button", { name: "Check" }));

    expect(
      await screen.findByText("tilecast-signage-example-org-1a2b3c4d"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Points to http://server:8080"),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Start setup" }));
    await waitFor(() =>
      expect(
        requests.some((request) => request.path.endsWith("/provision")),
      ).toBe(true),
    );
    const provision = requests.find((request) =>
      request.path.endsWith("/provision"),
    );
    expect(provision?.body).toEqual({
      authorizationId: "auth-1",
      zoneId: zone,
      label: "signage",
      revision: 5,
      displays: "local",
      local: { enabled: true, address: "192.168.1.10", port: 8080 },
      discovery: { enabled: true },
      compatibility: false,
      acknowledgePasskeys: false,
      confirm: true,
    });
    // Only the authorization request carries the API token.
    for (const request of requests)
      if (!request.path.endsWith("/cloudflare/authorization"))
        expect(JSON.stringify(request.body ?? "")).not.toContain(apiToken);
    for (const storage of [sessionStorage, localStorage])
      for (let index = 0; index < storage.length; index++)
        expect(storage.getItem(storage.key(index) ?? "")).not.toContain(
          apiToken,
        );
  });

  it("keeps local access as it is inside first-run setup", async () => {
    const user = userEvent.setup();
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <CloudflareSetup
            view={baseView()}
            report={undefined}
            guided
            onBack={() => {}}
            onClose={() => {}}
            onStarted={() => {}}
            onApplying={() => {}}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await user.type(await screen.findByLabelText("API token"), apiToken);
    await user.click(screen.getByRole("button", { name: "Verify token" }));
    await user.click(await screen.findByRole("button", { name: "Check name" }));
    expect(
      await screen.findByText(
        "Screens at this site keep using http://192.168.1.10:8080.",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Check" }));
    await user.click(
      await screen.findByRole("button", { name: "Start setup" }),
    );
    await waitFor(() =>
      expect(
        requests.some((request) => request.path.endsWith("/provision")),
      ).toBe(true),
    );
    expect(
      requests.find((request) => request.path.endsWith("/provision"))?.body,
    ).toMatchObject({
      displays: "local",
      local: { enabled: true, address: "192.168.1.10", port: 8080 },
      discovery: { enabled: true },
    });
  });

  it("never asks for a token over plain HTTP", async () => {
    setSecure(false);
    const user = userEvent.setup();
    setup();
    await user.click(await screen.findByRole("button", { name: "Next" }));
    expect(
      await screen.findByText("Enter the token over a secure connection"),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("API token")).not.toBeInTheDocument();
    expect(
      screen.getByText("sudo tilecast-admin network cloudflare authorize"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("ssh -L 8080:127.0.0.1:8080 <user>@<host>"),
    ).toBeInTheDocument();
    // The page continues with the authorization made on the host.
    hostAuthorization = true;
    await user.click(
      await screen.findByRole(
        "button",
        { name: "Continue with this authorization" },
        { timeout: 5000 },
      ),
    );
    expect(await screen.findByLabelText("Public name")).toBeInTheDocument();
  });

  it("is not offered when the Supervisor cannot run it", async () => {
    operations = ["network", "network-change"];
    setup("/settings/system/network?setup=1");
    expect(
      await screen.findByRole("radio", { name: /Local network only/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("radio", { name: /Automatic Cloudflare setup/ }),
    ).not.toBeInTheDocument();
  });

  it("removes what an interrupted setup left after a new authorization", async () => {
    view.cloudflare = {
      operation: {
        id: "op-1",
        jobId: "job-0",
        phase: "cleanup-required",
        accountId: "acct",
        zoneId: zone,
        zoneName: "example.org",
        hostname: "signage.example.org",
        displays: "local",
        compatibility: false,
        code: "interrupted",
        cleanupCode: "authorization_needed",
        tunnel: resource(
          "tunnel",
          "tilecast-signage-example-org-1a2b3c4d",
          "created",
        ),
        route: resource("tunnel-route", "signage.example.org", "created"),
        dns: resource("dns-record", "signage.example.org", "unknown"),
        createdAt: now,
        updatedAt: now,
      },
    };
    const user = userEvent.setup();
    setup("/settings/system/network");
    expect(
      await screen.findByText("Cloudflare resources need cleanup"),
    ).toBeInTheDocument();
    expect(screen.getByText("May have been created")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Change setup" }),
    ).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("API token"), apiToken);
    await user.click(screen.getByRole("button", { name: "Verify token" }));
    await user.click(
      await screen.findByRole("button", { name: "Remove resources" }),
    );
    await waitFor(() =>
      expect(
        requests.find((request) => request.path.endsWith("/cloudflare/cleanup"))
          ?.body,
      ).toEqual({ id: "op-1", authorizationId: "auth-1" }),
    );
  });
});
