import { describe, expect, it } from "vitest";
import type {
  ManagedInterfaceReport,
  ManagedNetworkView,
} from "../../../api/domains/installation";
import {
  addressChoices,
  buildRequest,
  hostnameProblem,
  initialState,
  linuxInstallCommand,
  proxyAddressChoices,
  proxyExample,
  setupOf,
  upstreamOf,
} from "./model";

const view = (
  overrides: Partial<ManagedNetworkView["network"]> = {},
): ManagedNetworkView => ({
  revision: 4,
  schemaVersion: 2,
  legacy: false,
  tlsMode: "none",
  network: {
    recoveryPort: 8080,
    local: { enabled: true, address: "192.168.1.10", port: 8080 },
    remote: { mode: "none" },
    discovery: { enabled: true },
    ...overrides,
  },
  studioOrigin: "http://192.168.1.10:8080",
  playerOrigins: [{ kind: "local", url: "http://192.168.1.10:8080" }],
  recoveryUrl: "http://127.0.0.1:8080",
  available: { managedHttps: true, cloudflareTunnel: true },
  discovery: { state: "advertising", since: "2026-12-01T00:00:00Z" },
});

const report: ManagedInterfaceReport = {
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
    {
      name: "docker0",
      kind: "container",
      up: true,
      defaultRoute: false,
      excluded: true,
      requiresExplicit: false,
      addresses: [
        {
          address: "172.17.0.1",
          prefix: 16,
          family: "ipv4",
          scope: "private",
          dynamic: false,
          dynamicKnown: true,
          usable: false,
          reason: "internal",
        },
      ],
    },
  ],
  recommendation: { interface: "eth0", address: "192.168.1.10", dynamic: true },
};

describe("network setup model", () => {
  it("offers public IPv4 and IPv6 only for managed HTTPS", () => {
    const publicOnly: ManagedInterfaceReport = {
      interfaces: [
        {
          ...report.interfaces[0]!,
          addresses: [
            {
              ...report.interfaces[0]!.addresses[0]!,
              address: "203.0.113.10",
              scope: "public",
              usable: false,
              reason: "public",
            },
            {
              ...report.interfaces[0]!.addresses[0]!,
              address: "2001:db8::10",
              family: "ipv6",
              scope: "public",
              usable: false,
              reason: "public",
            },
          ],
        },
      ],
    };
    expect(addressChoices(publicOnly)).toEqual([]);
    expect(proxyAddressChoices(publicOnly).map((item) => item.address)).toEqual([
      "203.0.113.10",
      "2001:db8::10",
    ]);
  });

  it("does not build proxy examples before an upstream is selected", () => {
    const state = {
      ...initialState(view(), undefined),
      upstream: "network" as const,
      upstreamAddress: "",
    };
    expect(upstreamOf(state, 8080)).toBe("");
    expect(proxyExample("caddy", "signage.example.org", "")).toBe("");
    expect(proxyExample("nginx", "signage.example.org", "http://:8080")).toBe(
      "",
    );
    expect(
      proxyExample("caddy", "signage.example.org", "http://192.168.1.10:65536"),
    ).toBe("");
  });
  it("maps each setup to typed settings", () => {
    const local = initialState(view(), report);
    expect(setupOf(view().network)).toBe("local");
    expect(buildRequest(view(), local)).toEqual({
      revision: 4,
      network: {
        recoveryPort: 8080,
        local: { enabled: true, address: "192.168.1.10", port: 8080 },
        remote: { mode: "none" },
        discovery: { enabled: true },
      },
      tokenAction: "keep",
    });

    const mixed = {
      ...local,
      setup: "mixed" as const,
      mixedMode: "cloudflare-tunnel" as const,
      hostname: "Signage.Example.org.",
      token: " eyJ" + "a".repeat(80) + " ",
    };
    const request = buildRequest(view(), mixed);
    expect(request.network.local.enabled).toBe(true);
    expect(request.network.remote).toEqual({
      mode: "cloudflare-tunnel",
      hostname: "signage.example.org",
    });
    expect(request.tokenAction).toBe("replace");
    expect(request.token).toBe("eyJ" + "a".repeat(80));

    const https = {
      ...local,
      setup: "managed-https" as const,
      hostname: "signage.example.org",
      acmeEmail: "it@example.org",
    };
    expect(buildRequest(view(), https).network).toEqual({
      recoveryPort: 8080,
      local: { enabled: false },
      remote: {
        mode: "managed-https",
        hostname: "signage.example.org",
        proxyAddresses: ["192.168.1.10"],
        acmeEmail: "it@example.org",
      },
      discovery: { enabled: false },
    });

    const proxy = {
      ...local,
      setup: "external-proxy" as const,
      hostname: "signage.example.org",
      publicPort: "8443",
    };
    expect(buildRequest(view(), proxy).network.remote).toEqual({
      mode: "external-proxy",
      hostname: "signage.example.org",
      upstreamAddress: "127.0.0.1",
      port: 8443,
    });
  });

  it("keeps, replaces, or removes the stored tunnel token", () => {
    const tunnel = view({
      remote: {
        mode: "cloudflare-tunnel",
        hostname: "signage.example.org",
        tunnelId: "6ff42ae2-765d-4adf-8112-31c55c1551ef",
        tokenSet: true,
      },
    });
    const state = initialState(tunnel, report);
    expect(state.setup).toBe("mixed");
    expect(buildRequest(tunnel, state).tokenAction).toBe("keep");
    expect(buildRequest(tunnel, state).network.remote).not.toHaveProperty(
      "tunnelId",
    );
    expect(buildRequest(tunnel, { ...state, setup: "local" }).tokenAction).toBe(
      "remove",
    );
  });

  it("checks public host names like the Supervisor", () => {
    expect(hostnameProblem("")).toBe("required");
    expect(hostnameProblem("signage")).toBe("notPublic");
    expect(hostnameProblem("tilecast.local")).toBe("notPublic");
    expect(hostnameProblem("192.168.1.10")).toBe("format");
    expect(hostnameProblem("*.example.org")).toBe("format");
    expect(hostnameProblem("signage.example.org/admin")).toBe("format");
    expect(hostnameProblem("signage.example.org")).toBeUndefined();
  });

  it("writes proxy examples for the upstream with WebSockets and uploads", () => {
    const state = {
      ...initialState(view(), report),
      setup: "external-proxy" as const,
      upstream: "network" as const,
    };
    const upstream = upstreamOf(state, 8080);
    expect(upstream).toBe("http://192.168.1.10:8080");
    const nginx = proxyExample("nginx", "signage.example.org", upstream);
    expect(nginx).toContain("proxy_pass http://192.168.1.10:8080");
    expect(nginx).toContain("Upgrade $http_upgrade");
    expect(nginx).toContain("client_max_body_size 0");
    expect(proxyExample("caddy", "signage.example.org", upstream)).toContain(
      "reverse_proxy 192.168.1.10:8080",
    );
    expect(proxyExample("apache", "signage.example.org", upstream)).toContain(
      "upgrade=websocket",
    );
    expect(proxyExample("traefik", "signage.example.org", upstream)).toContain(
      "Host(`signage.example.org`)",
    );
  });

  it("quotes the local installer address", () => {
    expect(linuxInstallCommand("https://signage.example.org", false)).toBe(
      "curl -fsSL https://signage.example.org/install.sh | sudo bash",
    );
    expect(linuxInstallCommand("http://192.168.1.10:8080", true)).toBe(
      "curl -fsSL 'http://192.168.1.10:8080/install.sh?network=local' | sudo bash",
    );
  });
});
