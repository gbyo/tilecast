// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  InstallationStatus,
  ManagedNetworkView,
} from "../../api/domains/installation";
import { NetworkStep } from "./NetworkStep";
import "../../i18n";

vi.mock("../../auth/AuthProvider", () => ({
  useAuth: () => ({
    status: { authenticated: true, user: { role: "owner" }, csrfToken: "csrf" },
  }),
}));
vi.mock("../../auth/capabilities", () => ({
  useCapabilities: () => ({ isOwner: true, can: () => true }),
}));

const now = "2026-12-01T12:00:00Z";
const token = "eyJhIjoi" + "x".repeat(120);
let network: ManagedNetworkView;
let plans: unknown[];
let operations: string[];

const installation = (): InstallationStatus => ({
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
  discovery: { state: "advertising", name: "Tilecast", since: now },
});

function respond(data: unknown) {
  return Promise.resolve(
    new Response(JSON.stringify({ data }), {
      headers: { "Content-Type": "application/json" },
    }),
  );
}

beforeEach(() => {
  network = baseView();
  plans = [];
  operations = ["network", "network-change"];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.url;
      const path = new URL(url, "http://localhost").pathname;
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
                  dynamic: false,
                  dynamicKnown: true,
                  usable: true,
                },
              ],
            },
          ],
          recommendation: { interface: "eth0", address: "192.168.1.10" },
        });
      if (path.endsWith("/managed/network/plan")) {
        if (typeof init?.body === "string") plans.push(JSON.parse(init.body));
        return new Promise(() => undefined);
      }
      if (path.endsWith("/managed/network")) return respond(network);
      if (path.endsWith("/system/installation")) return respond(installation());
      return Promise.reject(new Error(`unexpected request ${path}`));
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(onContinue = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <NetworkStep managed onBack={vi.fn()} onContinue={onContinue} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return onContinue;
}

describe("onboarding network step", () => {
  it("continues on the local network without a change", async () => {
    const onContinue = setup();
    expect(
      await screen.findByRole("radio", { name: /Only on this network/ }),
    ).toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(onContinue).toHaveBeenCalled();
    expect(plans).toHaveLength(0);
  });

  it("sets up remote access in the step, keeping local access", async () => {
    setup();
    await userEvent.click(
      await screen.findByRole("radio", { name: /Also away from this site/ }),
    );
    expect(
      await screen.findByRole("heading", {
        name: "Choose how staff reach Studio",
      }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Continue" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("radio", { name: /Cloudflare Tunnel/ }),
    ).toBeChecked();
    expect(screen.getByText("Recommended")).toBeVisible();
    expect(
      screen.queryByRole("radio", { name: /HTTPS with your domain/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("radio", { name: /Local network only/ }),
    ).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Other ways" }));
    expect(
      screen.getByRole("radio", { name: /HTTPS with your domain/ }),
    ).toBeVisible();
    expect(
      screen.getByRole("radio", { name: /Your reverse proxy/ }),
    ).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: /Next/ }));
    expect(
      screen.getByText(
        "Screens at this site keep using http://192.168.1.10:8080.",
      ),
    ).toBeVisible();
    expect(screen.queryByLabelText("Address")).not.toBeInTheDocument();
    await userEvent.type(
      screen.getByLabelText("Public host name"),
      "signage.example.org",
    );
    await userEvent.type(screen.getByLabelText("Tunnel token"), token);
    await userEvent.click(screen.getByRole("button", { name: /Check/ }));
    await waitFor(() => expect(plans).toHaveLength(1));
    expect(plans[0]).toMatchObject({
      network: {
        local: { enabled: true, address: "192.168.1.10", port: 8080 },
        remote: { mode: "cloudflare-tunnel", hostname: "signage.example.org" },
        discovery: { enabled: true },
      },
      tokenAction: "replace",
    });
  });

  it("suggests automatic Cloudflare setup when the release offers it", async () => {
    operations = ["network", "network-change", "network-cloudflare"];
    setup();
    await userEvent.click(
      await screen.findByRole("radio", { name: /Also away from this site/ }),
    );
    expect(
      await screen.findByRole("radio", { name: /Automatic Cloudflare setup/ }),
    ).toBeChecked();
    expect(screen.getByText("Recommended")).toBeVisible();
    expect(
      screen.queryByRole("radio", { name: /^Cloudflare Tunnel/ }),
    ).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Other ways" }));
    expect(
      screen.getByRole("radio", { name: /^Cloudflare Tunnel/ }),
    ).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Other ways" }));
    expect(
      screen.getByRole("radio", { name: /Automatic Cloudflare setup/ }),
    ).toBeChecked();

    await userEvent.click(screen.getByRole("button", { name: /Next/ }));
    expect(
      await screen.findByRole("heading", { name: "Authorize Cloudflare" }),
    ).toBeVisible();
    // Setup shows its own step; the wizard adds no second counter.
    expect(screen.queryByText(/^Step \d/)).not.toBeInTheDocument();
  });

  it("waits while automatic Cloudflare setup runs", async () => {
    network = {
      ...baseView(),
      cloudflare: {
        operation: {
          id: "op-1",
          jobId: "job-1",
          phase: "provisioning",
          accountId: "acct",
          zoneId: "zone",
          zoneName: "example.org",
          hostname: "signage.example.org",
          displays: "local",
          compatibility: false,
          tunnel: {
            kind: "tunnel",
            name: "tilecast-signage",
            state: "planned",
          },
          route: {
            kind: "tunnel-route",
            name: "signage.example.org",
            state: "planned",
          },
          dns: {
            kind: "dns-record",
            name: "signage.example.org",
            state: "planned",
          },
          createdAt: now,
          updatedAt: now,
        },
      },
    };
    setup();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled(),
    );
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  });

  it("goes back to the question when the setup is cancelled", async () => {
    setup();
    await userEvent.click(
      await screen.findByRole("radio", { name: /Also away from this site/ }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Cancel" }),
    );
    expect(
      screen.getByRole("radio", { name: /Only on this network/ }),
    ).toBeChecked();
    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
  });

  it("confirms a moved address back in setup", async () => {
    network = {
      ...baseView(),
      transaction: {
        id: "tx-1",
        jobId: "",
        phase: "awaiting-confirmation",
        previousGeneration: 5,
        candidateGeneration: 6,
        previousOrigin: "http://192.168.1.10:8080",
        candidateOrigin: "https://signage.example.org",
        requiresConfirmation: true,
        checks: [],
        createdAt: now,
        updatedAt: now,
      },
    };
    setup();
    expect(
      await screen.findByRole("link", { name: "Open the new address" }),
    ).toHaveAttribute(
      "href",
      "https://signage.example.org/welcome?step=network",
    );
    expect(
      screen.queryByRole("radio", { name: /Only on this network/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  });

  it("does not ask again once remote access is on", async () => {
    network = {
      ...baseView(),
      network: {
        ...baseView().network,
        remote: {
          mode: "cloudflare-tunnel",
          hostname: "signage.example.org",
          tokenSet: true,
        },
      },
      studioOrigin: "https://signage.example.org",
    };
    setup();
    expect(await screen.findByText("Cloudflare Tunnel")).toBeVisible();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
  });
});
