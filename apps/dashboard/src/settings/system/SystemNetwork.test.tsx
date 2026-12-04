// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  InstallationStatus,
  ManagedNetworkView,
} from "../../api/domains/installation";
import { SystemNetwork } from "./SystemNetwork";
import "../../i18n";

const auth = vi.hoisted(() => ({ role: "owner" }));
vi.mock("../../auth/AuthProvider", () => ({
  useAuth: () => ({
    status: {
      authenticated: true,
      user: { role: auth.role },
      csrfToken: "csrf",
    },
  }),
}));
vi.mock("../../auth/capabilities", () => ({
  useCapabilities: () => ({ isOwner: auth.role === "owner", can: () => true }),
}));

const now = "2026-12-01T12:00:00Z";
const token = "eyJhIjoi" + "x".repeat(120);
const installation = (method: "managed" | "container"): InstallationStatus => ({
  method,
  health: "healthy",
  maintenance: false,
  server: {
    version: "0.28.0",
    channel: "stable",
    commit: "",
    buildDate: "",
    uptimeSeconds: 10,
  },
  release: {
    verification: method === "managed" ? "verified" : "not_applicable",
    channel: "stable",
    version: "0.28.0",
  },
  ...(method === "managed"
    ? { connection: { state: "connected" as const, checkedAt: now } }
    : {}),
  operations: [],
  issues: [],
  services: [],
  checks: [],
  checkedAt: now,
});

let method: "managed" | "container";
let network: ManagedNetworkView;
let requests: {
  path: string;
  method: string;
  body?: unknown;
  csrf: string | null;
}[];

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
  discovery: {
    state: "advertising",
    name: "Tilecast - Springfield",
    since: now,
  },
});

function respond(data: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(status < 400 ? { data } : data), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

beforeEach(() => {
  auth.role = "owner";
  method = "managed";
  network = baseView();
  requests = [];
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
      requests.push({
        path,
        method: verb,
        body,
        csrf: new Headers(init?.headers).get("X-CSRF-Token"),
      });
      if (path.endsWith("/system/installation"))
        return respond(installation(method));
      if (path.endsWith("/system/configuration"))
        return respond({
          method,
          settings: [
            {
              key: "TILECAST_PUBLIC_URL",
              section: "network",
              owner: "external",
              secret: false,
              configured: true,
              matchesDefault: false,
              restartRequired: true,
              value: "https://signage.example.org",
            },
          ],
        });
      if (path.endsWith("/managed/network/interfaces"))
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
                  dynamic: true,
                  dynamicKnown: true,
                  usable: true,
                },
              ],
            },
          ],
          recommendation: {
            interface: "eth0",
            address: "192.168.1.10",
            dynamic: true,
          },
        });
      if (path.endsWith("/managed/network/plan"))
        return respond({
          plan: {
            revision: 5,
            network: network.network,
            studioOrigin: "https://signage.example.org",
            previousOrigin: network.studioOrigin,
            playerOrigins: [
              { kind: "local", url: "http://192.168.1.10:8080" },
              { kind: "remote", url: "https://signage.example.org" },
            ],
            requiresConfirmation: true,
            ready: true,
            checks: [
              {
                id: "dns",
                status: "pass",
                code: "dns_resolved",
                value: "198.51.100.7",
              },
              {
                id: "local-address",
                status: "warn",
                code: "address_dynamic",
                value: "eth0",
              },
            ],
          },
          passkeys: {
            changes: false,
            affectedUsers: 0,
            ownerHasFallback: true,
            blocked: false,
          },
        });
      if (path.endsWith("/managed/network/changes"))
        return respond(
          {
            id: "job-1",
            kind: "network-change",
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
          kind: "network-change",
          status: "running",
          phase: "awaiting-confirmation",
          progress: 95,
          requester: "studio",
          createdAt: now,
        });
      if (
        path.endsWith("/managed/network/transaction/confirm") ||
        path.endsWith("/managed/network/transaction/cancel")
      )
        return respond({ id: "tx-1" });
      if (path.endsWith("/managed/network")) return respond(network);
      return respond(
        { error: { code: "not_found", message: "Not found" } },
        404,
      );
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.search}</output>;
}

function setup(entry = "/settings/system/network") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <SystemNetwork />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("SystemNetwork", () => {
  it("shows the addresses, discovery, and screen instructions", async () => {
    setup();
    expect(
      await screen.findByText("Off: local network only"),
    ).toBeInTheDocument();
    expect(
      screen.getAllByText("http://192.168.1.10:8080").length,
    ).toBeGreaterThan(0);
    expect(
      screen.getByText("On, as “Tilecast - Springfield”"),
    ).toBeInTheDocument();
    expect(screen.getByText("http://127.0.0.1:8080")).toBeInTheDocument();
    expect(
      screen.getByText(/Do not run a script downloaded over HTTP/),
    ).toBeInTheDocument();
  });

  it("opens the guided setup once from the onboarding link", async () => {
    const user = userEvent.setup();
    setup("/settings/system/network?setup=1");
    expect(
      await screen.findByRole("radio", {
        name: /Local screens, remote Studio/,
      }),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("location")).toHaveTextContent(/^$/),
    );
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      await screen.findByRole("button", { name: "Change setup" }),
    ).toBeInTheDocument();
  });

  it("does not open the guided setup for an administrator", async () => {
    auth.role = "admin";
    setup("/settings/system/network?setup=1");
    expect(
      await screen.findByText("Off: local network only"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("radio", { name: /Local screens, remote Studio/ }),
    ).not.toBeInTheDocument();
  });

  it("offers local and remote installers for mixed access", async () => {
    network = {
      ...baseView(),
      network: {
        ...baseView().network,
        remote: {
          mode: "cloudflare-tunnel",
          hostname: "signage.example.org",
          tunnelId: "6ff42ae2-765d-4adf-8112-31c55c1551ef",
          tokenSet: true,
        },
      },
      studioOrigin: "https://signage.example.org",
      tlsMode: "cloudflare",
      playerOrigins: [
        { kind: "local", url: "http://192.168.1.10:8080" },
        { kind: "remote", url: "https://signage.example.org" },
      ],
      certificate: {
        hostname: "signage.example.org",
        state: "valid",
        notAfter: "2027-02-01T00:00:00Z",
        checkedAt: now,
      },
    };
    setup();
    expect(
      await screen.findByText(
        "curl --disable --globoff --proto '=https' -fsS 'https://signage.example.org/install-edge.sh?network=local' | sudo bash",
      ),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Elsewhere" }));
    expect(
      await screen.findByText(
        "curl --disable --globoff --proto '=https' -fsS 'https://signage.example.org/install-edge.sh' | sudo bash",
      ),
    ).toBeInTheDocument();
  });

  it("sets up a Cloudflare Tunnel with local screens and never keeps the token", async () => {
    const user = userEvent.setup();
    setup();
    await user.click(
      await screen.findByRole("button", { name: "Change setup" }),
    );
    await user.click(
      await screen.findByRole("radio", {
        name: /Local screens, remote Studio/,
      }),
    );
    await user.click(screen.getByRole("button", { name: "Next" }));
    await user.type(
      await screen.findByLabelText("Public host name"),
      "signage.example.org",
    );
    await user.click(screen.getByRole("button", { name: "Check" }));
    expect(
      await screen.findByText("Paste the tunnel token."),
    ).toBeInTheDocument();
    expect(requests.some((request) => request.path.endsWith("/plan"))).toBe(
      false,
    );
    await user.type(screen.getByLabelText("Tunnel token"), token);
    await user.click(screen.getByRole("button", { name: "Check" }));

    expect(
      await screen.findByText("The name resolves to 198.51.100.7"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("You will confirm the new address"),
    ).toBeInTheDocument();
    const plan = requests.find((request) => request.path.endsWith("/plan"));
    expect(plan?.csrf).toBe("csrf");
    expect(plan?.body).toMatchObject({
      revision: 5,
      tokenAction: "replace",
      token,
      network: {
        local: { enabled: true, address: "192.168.1.10", port: 8080 },
        remote: { mode: "cloudflare-tunnel", hostname: "signage.example.org" },
        discovery: { enabled: true },
      },
    });

    await user.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() =>
      expect(
        requests.some((request) => request.path.endsWith("/network/changes")),
      ).toBe(true),
    );
    expect(
      await screen.findByRole("link", { name: "Open the new address" }),
    ).toHaveAttribute(
      "href",
      "https://signage.example.org/settings/system/network",
    );
    const change = requests.find((request) =>
      request.path.endsWith("/network/changes"),
    );
    expect(change?.body).toMatchObject({
      confirm: true,
      tokenAction: "replace",
    });
    for (const storage of [sessionStorage, localStorage])
      for (let index = 0; index < storage.length; index++)
        expect(storage.getItem(storage.key(index) ?? "")).not.toContain(token);
  });

  it("refuses a change that would lock the Owner out of their second factor", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.mocked(fetch);
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : (input as Request).url;
      if (url.includes("/managed/network/plan"))
        return respond({
          plan: {
            revision: 5,
            network: network.network,
            studioOrigin: "https://signage.example.org",
            previousOrigin: network.studioOrigin,
            playerOrigins: [],
            requiresConfirmation: true,
            ready: true,
            checks: [],
          },
          passkeys: {
            changes: true,
            affectedUsers: 1,
            ownerHasFallback: false,
            blocked: true,
          },
        });
      return original(input, init);
    });
    setup();
    await user.click(
      await screen.findByRole("button", { name: "Change setup" }),
    );
    await user.click(
      await screen.findByRole("radio", { name: /Your reverse proxy/ }),
    );
    await user.click(screen.getByRole("button", { name: "Next" }));
    await user.type(
      await screen.findByLabelText("Public host name"),
      "signage.example.org",
    );
    await user.click(screen.getByRole("button", { name: "Check" }));
    expect(
      await screen.findByText("Add another sign-in method first"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
  });

  it("keeps distinct network checks with repeated legacy IDs", async () => {
    network = {
      ...baseView(),
      transaction: {
        id: "tx-checks",
        jobId: "",
        phase: "awaiting-confirmation",
        previousGeneration: 5,
        candidateGeneration: 6,
        previousOrigin: "http://192.168.1.10:8080",
        candidateOrigin: "https://signage.example.org",
        requiresConfirmation: true,
        checks: [
          {
            id: "port",
            status: "pass",
            code: "port_free",
            value: "192.168.1.10:80",
          },
          {
            id: "port",
            status: "pass",
            code: "port_free",
            value: "192.168.1.10:443",
          },
          {
            id: "port",
            status: "pass",
            code: "port_free",
            value: "192.168.1.10:80",
          },
        ],
        createdAt: now,
        updatedAt: now,
      },
    };
    setup();
    expect(await screen.findByText(/192\.168\.1\.10:80\b/)).toBeInTheDocument();
    expect(screen.getByText(/192\.168\.1\.10:443/)).toBeInTheDocument();
  });

  it("confirms a pending change only from the new address and can cancel it", async () => {
    const user = userEvent.setup();
    const pending = {
      id: "tx-1",
      jobId: "job-1",
      phase: "awaiting-confirmation" as const,
      previousGeneration: 5,
      candidateGeneration: 6,
      previousOrigin: "http://192.168.1.10:8080",
      candidateOrigin: "https://signage.example.org",
      requiresConfirmation: true,
      deadline: new Date(Date.now() + 5 * 60_000).toISOString(),
      checks: [],
      createdAt: now,
      updatedAt: now,
    };
    network = { ...baseView(), transaction: pending };
    const view = setup();
    expect(
      await screen.findByText("Confirm the new address"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Keep this address" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open the new address" }),
    ).toHaveAttribute(
      "href",
      "https://signage.example.org/settings/system/network",
    );
    await user.click(
      screen.getByRole("button", { name: "Cancel and restore" }),
    );
    await waitFor(() =>
      expect(
        requests.some((request) =>
          request.path.endsWith("/transaction/cancel"),
        ),
      ).toBe(true),
    );
    view.unmount();

    network = {
      ...baseView(),
      transaction: { ...pending, candidateOrigin: window.location.origin },
    };
    setup();
    await user.click(
      await screen.findByRole("button", { name: "Keep this address" }),
    );
    await waitFor(() =>
      expect(
        requests.some((request) =>
          request.path.endsWith("/transaction/confirm"),
        ),
      ).toBe(true),
    );
    expect(
      requests.find((request) => request.path.endsWith("/transaction/confirm"))
        ?.body,
    ).toEqual({ id: "tx-1" });
  });

  it("does not offer changes to administrators or on Tilecast Container", async () => {
    auth.role = "administrator";
    const view = setup();
    expect(
      await screen.findByText("Off: local network only"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Change setup" }),
    ).not.toBeInTheDocument();
    view.unmount();

    auth.role = "owner";
    method = "container";
    requests = [];
    setup();
    expect(
      (await screen.findAllByText("https://signage.example.org")).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText("On")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Change setup" }),
    ).not.toBeInTheDocument();
    expect(
      requests.some((request) => request.path.endsWith("/managed/network")),
    ).toBe(false);
  });
});
