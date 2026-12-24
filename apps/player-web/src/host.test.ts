import { afterEach, describe, expect, it, vi } from "vitest";
import { runtimeHost } from "./host";

const callbacks = () => ({
  ready: () => {},
  evidence: () => {},
  error: () => {},
  result: () => {},
  interaction: () => {},
  info: {
    host: "tilecast-player-web",
    hostVersion: "0.1.0",
    engine: "test",
    engineVersion: "0",
  },
});

describe("runtime host frame capability", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("advertises external frames only under a controlling service worker", () => {
    vi.stubGlobal("navigator", { serviceWorker: { controller: {} } });
    const capabilities = runtimeHost(callbacks()).host.capabilities;
    expect(capabilities.externalFrames).toBe(true);
    // Response sandboxing rides the same gate: bare navigations reach
    // the worker, which serves the grant with the sandbox directive.
    expect(capabilities.externalFrameSandbox).toBe("response");
    // External Plugin surface frames use the same worker and gate.
    expect(capabilities.externalPluginFrames).toBe(true);
    vi.stubGlobal("navigator", { serviceWorker: {} });
    expect(runtimeHost(callbacks()).host.capabilities.externalFrames).toBe(
      false,
    );
    expect(
      runtimeHost(callbacks()).host.capabilities.externalPluginFrames,
    ).toBe(false);
    vi.stubGlobal("navigator", {});
    expect(runtimeHost(callbacks()).host.capabilities.externalFrames).toBe(
      false,
    );
  });

  it("reads the controller live on every access", () => {
    const serviceWorker: { controller?: object } = {};
    vi.stubGlobal("navigator", { serviceWorker });
    const host = runtimeHost(callbacks()).host;
    expect(host.capabilities.externalFrames).toBe(false);
    serviceWorker.controller = {};
    expect(host.capabilities.externalFrames).toBe(true);
  });
});

describe("plugin frame grants at the Runtime boundary", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("resolves stored worker paths to absolute URIs on this page's origin", () => {
    vi.stubGlobal("location", { href: "https://signage.example.org/player/" });
    const { host, send } = runtimeHost(callbacks());
    const seen: unknown[] = [];
    host.subscribe((message) => seen.push(message));
    send({
      type: "plugins",
      plugins: [],
      clockOffsetMs: 0,
      pluginFrames: [
        {
          packageId: "acme.presence",
          packageDigest: `sha256:${"f".repeat(64)}`,
          frameDigest: "e".repeat(64),
          uri: "/player/plugin-frame/1/33333333-3333-4333-8333-333333333333",
        },
      ],
    });
    expect(seen.at(-1)).toMatchObject({
      pluginFrames: [
        {
          uri: "https://signage.example.org/player/plugin-frame/1/33333333-3333-4333-8333-333333333333",
        },
      ],
    });
  });
});
