// @vitest-environment jsdom
/**
 * Website failure policies on the host-view path: `skip`, `fallback_image`,
 * `placeholder` and `last_success` behave distinctly, `prepare()` always
 * settles, and the presentation machine is never left waiting.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ManualClock } from "../clock/scheduler";
import type {
  RemoteWebCreateResultV1,
  RemoteWebEventV1,
  RemoteWebSurfaceSpecV1,
  RuntimeRemoteWebSpecV1,
} from "../host/contract";
import { RemoteWebPort } from "../remote-web/port";
import {
  normalizeFailureBehavior,
  specFromWebDescriptor,
} from "../remote-web/spec";
import { HostRemoteWebSurface } from "./remote-web-surface";
import { Stage } from "./stage";
import type {
  SurfaceEnvironment,
  SurfaceReadiness,
  SurfaceSink,
} from "./surface";

const FALLBACK = "tcmedia://cap/" + "f".repeat(64);

it.each(["remoteWeb", "website"] as const)(
  "stages a Website fallback from %s without advertising remote web",
  async (shape) => {
    const a = document.createElement("div");
    const b = document.createElement("div");
    const send = vi.fn();
    const stage = new Stage(a, b, {
      clock: new ManualClock({ wallMs: 0 }),
      capabilities: {
        remoteWeb: null,
        synchronizedPlayback: true,
        setup: false,
        discovery: false,
      },
      send,
      animationScale: 0,
    });
    try {
      stage.update({
        mount: 1,
        generation: 1,
        phase: "preparing",
        transition: "none",
        restarts: 0,
        item: {
          id: "site",
          kind: "website",
          src: "https://example.com/signage",
          durationMs: 30_000,
          fitMode: "fill",
          audioEnabled: false,
          volume: 0,
          videoStartOffsetMs: null,
          videoEndOffsetMs: null,
          ...(shape === "remoteWeb"
            ? { remoteWeb: spec("fallback_image", FALLBACK) }
            : {
                // This is the Website configuration produced by the native
                // offline projector, rather than an already normalized spec.
                website: {
                  loadTimeoutSeconds: 20,
                  refreshIntervalSeconds: null,
                  zoomPercent: 100,
                  javascriptEnabled: true,
                  domStorageEnabled: true,
                  cookiePolicy: "first_party",
                  reloadPolicy: "on_each_activation",
                  customUserAgent: "",
                  scrollX: 0,
                  scrollY: 0,
                  backgroundColor: "#0E141B",
                  failureBehavior: "fallback_image",
                  fallbackSrc: FALLBACK,
                  allowedHosts: ["example.com"],
                },
              }),
        },
      });
      await flush();
      expect(send).toHaveBeenCalledWith({
        type: "WEBSITE_FAILED",
        mount: 1,
        reason: "unavailable",
        fallback: true,
      });
      const fallback = b.querySelector("img.tc-website-fallback");
      expect(fallback?.getAttribute("src")).toBe(FALLBACK);
      fallback?.dispatchEvent(new Event("load"));
      await flush();
      expect(send).toHaveBeenCalledWith({ type: "FALLBACK_SHOWN", mount: 1 });
      expect(send).toHaveBeenCalledWith({ type: "SURFACE_READY", mount: 1 });
    } finally {
      stage.clear();
    }
  },
);

function spec(
  failureBehavior: string,
  fallbackSrc: string | null = null,
): RuntimeRemoteWebSpecV1 {
  return {
    content: {
      kind: "page",
      url: "https://example.com/signage",
      allowedHosts: ["example.com"],
      javascriptEnabled: true,
      domStorageEnabled: true,
      cookiePolicy: "first_party",
      userAgent: "",
      zoomPercent: 100,
      scrollX: 0,
      scrollY: 0,
      backgroundColor: "#0E141B",
    },
    presentation: {
      loadTimeoutSeconds: 20,
      reloadIntervalSeconds: null,
      lifecycle: "destroy_on_hide",
      warmSeconds: 0,
      onlineOnly: false,
      failureBehavior,
      fallbackSrc,
      playUntilEnd: false,
    },
  };
}

interface ScriptedHost {
  createImpl: (
    spec: RemoteWebSurfaceSpecV1,
  ) => Promise<RemoteWebCreateResultV1>;
  destroyed: string[];
  muted: Array<{ id: string; muted: boolean }>;
}

function scriptedHost(): {
  state: ScriptedHost;
  remoteWeb: NonNullable<
    import("../host/contract").TilecastRuntimeHostV1["remoteWeb"]
  >;
} {
  const state: ScriptedHost = {
    createImpl: () =>
      Promise.resolve({
        ok: true,
        target: { kind: "media-uri", uri: "tcweb://cap/1" },
      }),
    destroyed: [],
    muted: [],
  };
  return {
    state,
    remoteWeb: {
      reportRecovered: () => undefined,
      create: (s) => state.createImpl(s),
      updateViewport: () => undefined,
      setVisible: () => undefined,
      setMuted: (surfaceId, muted) => {
        state.muted.push({ id: surfaceId, muted });
      },
      reload: () => undefined,
      destroy: (surfaceId) => {
        state.destroyed.push(surfaceId);
      },
    },
  };
}

interface Harness {
  surface: HostRemoteWebSurface;
  port: RemoteWebPort;
  host: ReturnType<typeof scriptedHost>;
  clock: ManualClock;
  sink: SurfaceSink & {
    websiteFailures: Array<{ reason: string; fallback: boolean }>;
    fallbackShownCount: number;
    recovered: number;
    unverifiedRecoveries: number;
    failures: string[];
  };
  settled: () => string;
  preparePromise: Promise<void | SurfaceReadiness>;
}

function harness(
  behavior: string,
  fallbackSrc: string | null = null,
  createImpl: (
    spec: RemoteWebSurfaceSpecV1,
  ) => Promise<RemoteWebCreateResultV1> = () =>
    Promise.resolve({
      ok: true,
      target: { kind: "media-uri", uri: "tcweb://cap/1" },
    }),
  presentationSpec?: RuntimeRemoteWebSpecV1,
): Harness {
  const clock = new ManualClock({ wallMs: 1_000_000 });
  const sink = {
    websiteFailures: [] as Array<{ reason: string; fallback: boolean }>,
    fallbackShownCount: 0,
    recovered: 0,
    unverifiedRecoveries: 0,
    failures: [] as string[],
    ended: () => undefined,
    failed: (message: string) => {
      sink.failures.push(message);
    },
    resumed: () => undefined,
    evidence: () => undefined,
    websiteFailed: (reason: string, fallback: boolean) => {
      sink.websiteFailures.push({ reason, fallback });
    },
    websiteRecovered: (unverifiable?: boolean) => {
      sink.recovered += 1;
      if (unverifiable === true) sink.unverifiedRecoveries += 1;
    },
    fallbackShown: () => {
      sink.fallbackShownCount += 1;
    },
    zoneFailed: () => undefined,
    widgetEmpty: () => undefined,
  };
  const env: SurfaceEnvironment = { clock, sink, animationScale: 0 };
  const host = scriptedHost();
  host.state.createImpl = createImpl;
  const port = new RemoteWebPort(host.remoteWeb, clock);
  const surface = new HostRemoteWebSurface({
    spec: presentationSpec ?? spec(behavior, fallbackSrc),
    audioEnabled: false,
    port,
    env,
  });
  let settled = "pending";
  const preparePromise = surface.prepare();
  preparePromise.then(
    () => (settled = "resolved"),
    () => (settled = "rejected"),
  );
  return {
    surface,
    port,
    host,
    clock,
    sink,
    settled: () => settled,
    preparePromise,
  };
}

async function flush(times = 5): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await Promise.resolve();
  }
}

function surfaceIdOf(h: Harness): string {
  const described = h.surface.describe();
  expect(typeof described.surfaceId).toBe("string");
  return described.surfaceId as string;
}

/** Drive a surface to loaded + first frame: the reference "has content". */
async function loadWithFrame(h: Harness): Promise<string> {
  await flush();
  const id = surfaceIdOf(h);
  h.port.receive({ surfaceId: id, kind: "loaded" });
  h.port.receive({ surfaceId: id, kind: "stream-ready" });
  const video = h.surface.element.querySelector("video");
  expect(video).not.toBeNull();
  video!.dispatchEvent(new Event("timeupdate"));
  await flush();
  expect(h.settled()).toBe("resolved");
  return id;
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {
        /* no-op */
      }
      unobserve(): void {
        /* no-op */
      }
      disconnect(): void {
        /* no-op */
      }
    },
  );
  if (!HTMLMediaElement.prototype.play) {
    Object.defineProperty(HTMLMediaElement.prototype, "play", {
      configurable: true,
      value: () => Promise.resolve(),
    });
  } else {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() =>
      Promise.resolve(),
    );
  }
  return () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  };
});

describe("normalizeFailureBehavior", () => {
  it("keeps the four Studio policies and fails safe otherwise", () => {
    for (const known of [
      "skip",
      "fallback_image",
      "placeholder",
      "last_success",
    ]) {
      expect(normalizeFailureBehavior(known)).toBe(known);
    }
    for (const unknown of ["", "banana", null, undefined, 0, "SKIP"]) {
      expect(normalizeFailureBehavior(unknown)).toBe("placeholder");
    }
  });
});

describe("Website failure policies", () => {
  it("reloads a Canva descriptor and cancels timers while keeping the hidden surface warm", async () => {
    const canva = specFromWebDescriptor({
      mode: "remote",
      url: "https://www.canva.com/design/DAGabcdefgh/view?embed=",
      allowedHosts: ["www.canva.com"],
      lifecycle: "keep_warm",
      warmSeconds: 60,
      reload: { mode: "periodic", intervalSeconds: 60 },
      onlineOnly: true,
      fallbackBehavior: "placeholder",
    })!;
    const h = harness("placeholder", null, undefined, canva);
    const reload = vi.spyOn(h.host.remoteWeb, "reload");
    const id = await loadWithFrame(h);
    await h.surface.activate();
    for (let second = 0; second < 60; second++) {
      h.clock.advance(1_000);
      h.surface.element
        .querySelector("video")!
        .dispatchEvent(new Event("timeupdate"));
    }
    expect(reload).toHaveBeenCalledWith(id);
    h.surface.dispose();
    expect(h.port.describe().warm).toBe(1);
    h.clock.advance(60_000);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(h.host.state.destroyed).toContain(id);
  });
  it("skip clears the surface and finishes through the failure path", async () => {
    const h = harness("skip", null, () =>
      Promise.resolve({ ok: false, code: "helper_terminated" }),
    );
    await flush(10);
    expect(h.sink.websiteFailures).toEqual([
      { reason: "helper_terminated", fallback: false },
    ]);
    expect(h.surface.element.childElementCount).toBe(0);
    expect(h.settled()).toBe("rejected");
    await expect(h.preparePromise).rejects.toThrow("helper_terminated");
  });

  it("fallback_image shows the fallback and reports fallback evidence", async () => {
    const h = harness("fallback_image", FALLBACK, () =>
      Promise.resolve({ ok: false, code: "rejected_code" }),
    );
    await flush(10);
    const image = h.surface.element.querySelector("img.tc-website-fallback");
    expect(image).not.toBeNull();
    expect(image!.getAttribute("src")).toBe(FALLBACK);
    expect(h.sink.websiteFailures).toEqual([
      { reason: "rejected_code", fallback: true },
    ]);
    image!.dispatchEvent(new Event("load"));
    await flush();
    expect(h.sink.fallbackShownCount).toBe(1);
    expect(h.settled()).toBe("resolved");
    await h.preparePromise;
  });

  it("fallback_image with an unloadable image fails deterministically", async () => {
    const h = harness("fallback_image", FALLBACK, () =>
      Promise.resolve({ ok: false, code: "rejected_code" }),
    );
    await flush(10);
    const image = h.surface.element.querySelector("img.tc-website-fallback");
    expect(image).not.toBeNull();
    expect(h.sink.websiteFailures).toEqual([
      { reason: "rejected_code", fallback: true },
    ]);
    image!.dispatchEvent(new Event("error"));
    await flush();
    // No fallback evidence, no hang: prepare rejects into SURFACE_FAILED.
    expect(h.sink.fallbackShownCount).toBe(0);
    expect(h.settled()).toBe("rejected");
    await expect(h.preparePromise).rejects.toThrow("fallback_unavailable");
  });

  it("placeholder renders Website unavailable instead of skipping", async () => {
    const h = harness("placeholder", FALLBACK);
    await flush();
    const id = surfaceIdOf(h);
    h.port.receive({ surfaceId: id, kind: "failed", code: "load_failed" });
    await flush();
    // The configured fallback image is ignored: only fallback_image uses it.
    expect(
      h.surface.element.querySelector("img.tc-website-fallback"),
    ).toBeNull();
    const placeholder = h.surface.element.querySelector(
      ".tc-website-placeholder",
    );
    expect(placeholder).not.toBeNull();
    expect(placeholder!.textContent).toContain("Website unavailable");
    expect(h.sink.websiteFailures).toEqual([
      { reason: "load_failed", fallback: false },
    ]);
    expect(h.settled()).toBe("rejected");
  });

  it("last_success before the first frame shows a placeholder, not emptiness", async () => {
    const h = harness("last_success");
    await flush();
    const id = surfaceIdOf(h);
    h.port.receive({ surfaceId: id, kind: "failed", code: "load_failed" });
    await flush();
    expect(
      h.surface.element.querySelector(".tc-website-placeholder"),
    ).not.toBeNull();
    expect(h.sink.websiteFailures).toEqual([
      { reason: "load_failed", fallback: false },
    ]);
    expect(h.settled()).toBe("rejected");
  });

  it("last_success after a frame keeps the video and stays on the item", async () => {
    const h = harness("last_success");
    const id = await loadWithFrame(h);
    h.port.receive({ surfaceId: id, kind: "failed", code: "http_error" });
    await flush();
    // The only retained image is not destroyed.
    expect(h.surface.element.querySelector("video")).not.toBeNull();
    expect(h.sink.websiteFailures).toEqual([
      { reason: "http_error", fallback: true },
    ]);
    expect(h.settled()).toBe("resolved");
    await h.preparePromise;
  });

  it("reload failure after a load follows the configured policy", async () => {
    const kept = harness("last_success");
    const keptId = await loadWithFrame(kept);
    kept.port.receive({
      surfaceId: keptId,
      kind: "failed",
      code: "reload_failed",
    });
    await flush();
    expect(kept.surface.element.querySelector("video")).not.toBeNull();
    expect(kept.sink.websiteFailures).toEqual([
      { reason: "reload_failed", fallback: true },
    ]);

    const skipped = harness("skip");
    const skippedId = await loadWithFrame(skipped);
    skipped.port.receive({
      surfaceId: skippedId,
      kind: "failed",
      code: "reload_failed",
    });
    await flush();
    expect(skipped.surface.element.querySelector("video")).toBeNull();
    expect(skipped.sink.websiteFailures).toEqual([
      { reason: "reload_failed", fallback: false },
    ]);
  });

  it("helper process termination fails live surfaces through the policy", async () => {
    const h = harness("placeholder");
    const id = await loadWithFrame(h);
    expect(id).toBeTruthy();
    h.port.receive({ surfaceId: null, kind: "process-terminated" });
    await flush();
    expect(
      h.surface.element.querySelector(".tc-website-placeholder"),
    ).not.toBeNull();
    expect(h.surface.element.querySelector("video")).toBeNull();
    expect(h.sink.websiteFailures).toEqual([
      { reason: "helper_terminated", fallback: false },
    ]);
  });

  it("placeholder after a load replaces the video", async () => {
    const h = harness("placeholder");
    const id = await loadWithFrame(h);
    h.port.receive({ surfaceId: id, kind: "failed", code: "renderer_crash" });
    await flush();
    expect(h.surface.element.querySelector("video")).toBeNull();
    expect(
      h.surface.element.querySelector(".tc-website-placeholder"),
    ).not.toBeNull();
    expect(h.sink.websiteFailures).toEqual([
      { reason: "renderer_crash", fallback: false },
    ]);
  });

  it("load timeout fails through the policy without stalling", async () => {
    const h = harness("placeholder");
    await flush();
    surfaceIdOf(h);
    h.clock.advance(20_000);
    await flush(10);
    expect(h.sink.websiteFailures).toEqual([
      { reason: "load timeout (page_not_loaded)", fallback: false },
    ]);
    expect(
      h.surface.element.querySelector(".tc-website-placeholder"),
    ).not.toBeNull();
    expect(h.settled()).toBe("rejected");
    await expect(h.preparePromise).rejects.toThrow("load timeout");
  });

  // Field case (Dec 2026): every Website start that failed on a Gen6 display
  // reported the same "load timeout", whether the page never loaded, the
  // helper sent no frame, or the frames never reached the screen.
  it("load timeout names the step that did not finish", async () => {
    const timeoutReason = async (
      steps: (h: Harness, id: string) => void,
      createImpl?: (
        spec: RemoteWebSurfaceSpecV1,
      ) => Promise<RemoteWebCreateResultV1>,
    ): Promise<string> => {
      const h = harness("placeholder", null, createImpl);
      await flush();
      const described = h.surface.describe();
      steps(h, described.surfaceId as string);
      h.clock.advance(20_000);
      await flush(10);
      expect(h.sink.websiteFailures).toHaveLength(1);
      return h.sink.websiteFailures[0]!.reason;
    };
    const never = () => new Promise<RemoteWebCreateResultV1>(() => undefined);
    expect(await timeoutReason(() => undefined, never)).toBe(
      "load timeout (surface_not_created)",
    );
    expect(await timeoutReason(() => undefined)).toBe(
      "load timeout (page_not_loaded)",
    );
    expect(
      await timeoutReason((h, id) =>
        h.port.receive({ surfaceId: id, kind: "loaded" }),
      ),
    ).toBe("load timeout (no_frames)");
    expect(
      await timeoutReason((h, id) => {
        h.port.receive({ surfaceId: id, kind: "loaded" });
        h.port.receive({ surfaceId: id, kind: "stream-ready" });
      }),
    ).toBe("load timeout (frame_not_presented)");
  });

  it("a successful load resolves prepare with the stream showing", async () => {
    const h = harness("placeholder");
    await loadWithFrame(h);
    expect(h.surface.element.querySelector("video")).not.toBeNull();
    expect(h.sink.websiteFailures).toEqual([]);
    await h.preparePromise;
  });
});

describe("frame-uri targets", () => {
  const frameTarget = () =>
    Promise.resolve<RemoteWebCreateResultV1>({
      ok: true,
      target: {
        kind: "frame-uri",
        uri: "/player/remote-web/0123456789abcdef0123456789abcdef",
      },
    });
  const keepWarm = (): RuntimeRemoteWebSpecV1 => {
    const base = spec("last_success");
    return {
      ...base,
      presentation: {
        ...base.presentation,
        lifecycle: "keep_warm",
        warmSeconds: 60,
      },
    };
  };

  it("frames the host's document in its own layout and is ready once the host reports both", async () => {
    const h = harness("placeholder", null, frameTarget);
    await flush();
    const id = surfaceIdOf(h);
    const frame = h.surface.element.querySelector("iframe");
    expect(frame?.getAttribute("src")).toBe(
      "/player/remote-web/0123456789abcdef0123456789abcdef",
    );
    // The runtime never sandboxes or scripts the host document.
    expect(frame?.hasAttribute("sandbox")).toBe(false);
    h.port.receive({ surfaceId: id, kind: "stream-ready" });
    await flush();
    expect(h.settled()).toBe("pending");
    h.port.receive({ surfaceId: id, kind: "loaded" });
    await flush();
    expect(h.settled()).toBe("resolved");
  });

  it("tells a frame load the host verified from one it could not", async () => {
    const verified = harness("last_success", null, frameTarget);
    await flush();
    const first = surfaceIdOf(verified);
    verified.port.receive({ surfaceId: first, kind: "stream-ready" });
    verified.port.receive({ surfaceId: first, kind: "loaded" });
    await expect(verified.preparePromise).resolves.toEqual({});

    const attempted = harness("last_success", null, frameTarget);
    await flush();
    const id = surfaceIdOf(attempted);
    attempted.port.receive({ surfaceId: id, kind: "stream-ready" });
    attempted.port.receive({
      surfaceId: id,
      kind: "loaded",
      presentation: "unverifiable",
    });
    await expect(attempted.preparePromise).resolves.toEqual({
      unverifiable: true,
    });
    // A later reload that the host could not verify says so too.
    attempted.surface.activate();
    attempted.port.receive({
      surfaceId: id,
      kind: "loaded",
      presentation: "unverifiable",
    });
    expect(attempted.sink.recovered).toBe(1);
    expect(attempted.sink.unverifiedRecoveries).toBe(1);
  });

  it("never keeps a frame warm: its page lives in the element being disposed", async () => {
    const h = harness("last_success", null, frameTarget, keepWarm());
    await flush();
    const id = surfaceIdOf(h);
    h.port.receive({ surfaceId: id, kind: "stream-ready" });
    h.port.receive({ surfaceId: id, kind: "loaded" });
    await flush();
    h.surface.dispose();
    expect(h.host.state.destroyed).toEqual([id]);
    expect(h.port.describe()).toEqual({ live: 0, warm: 0 });
  });

  it("keeps the shown page when a later reload fails under last_success", async () => {
    const h = harness("last_success", null, frameTarget);
    await flush();
    const id = surfaceIdOf(h);
    h.port.receive({ surfaceId: id, kind: "stream-ready" });
    h.port.receive({ surfaceId: id, kind: "loaded" });
    await flush();
    h.port.receive({ surfaceId: id, kind: "failed", code: "offline" });
    expect(h.surface.element.querySelector("iframe")).not.toBeNull();
    expect(h.sink.websiteFailures).toEqual([
      { reason: "offline", fallback: true },
    ]);
  });

  it("drops a page its host refused to navigate: the frame shows an error document", async () => {
    const h = harness("last_success", null, frameTarget);
    await flush();
    const id = surfaceIdOf(h);
    h.port.receive({ surfaceId: id, kind: "stream-ready" });
    h.port.receive({ surfaceId: id, kind: "loaded" });
    await flush();
    h.port.receive({
      surfaceId: id,
      kind: "navigation-blocked",
      code: "blocked_navigation",
    });
    expect(h.surface.element.querySelector("iframe")).toBeNull();
    expect(h.sink.websiteFailures).toEqual([
      { reason: "blocked_navigation", fallback: false },
    ]);
  });

  it("is not held behind the startup layer: it draws inside the document", async () => {
    const visible: Array<[string, boolean]> = [];
    const h = harness("placeholder", null, frameTarget);
    h.host.remoteWeb.setVisible = (surfaceId, value) => {
      visible.push([surfaceId, value]);
    };
    h.port.holdHostLayers(true);
    await flush();
    const id = surfaceIdOf(h);
    await h.surface.activate();
    expect(visible).toContainEqual([id, true]);
  });
});

describe("host-layer failures", () => {
  const hostLayer = () =>
    Promise.resolve<RemoteWebCreateResultV1>({
      ok: true,
      target: { kind: "host-layer" },
    });

  async function failWhileShown(
    behavior: string,
    fallbackSrc: string | null,
  ): Promise<{ h: Harness; visible: boolean[] }> {
    const visible: boolean[] = [];
    const h = harness(behavior, fallbackSrc, hostLayer);
    h.host.remoteWeb.setVisible = (_surfaceId, value) => {
      visible.push(value);
    };
    await flush();
    const id = surfaceIdOf(h);
    h.port.receive({ surfaceId: id, kind: "stream-ready" });
    h.port.receive({ surfaceId: id, kind: "loaded" });
    await flush();
    await h.surface.activate();
    h.port.receive({ surfaceId: id, kind: "failed", code: "offline" });
    return { h, visible };
  }

  it("hides the host view so it cannot cover the fallback image", async () => {
    const { h, visible } = await failWhileShown("fallback_image", FALLBACK);
    expect(visible).toEqual([true, false]);
    expect(h.surface.element.querySelector("img")).not.toBeNull();
    await h.surface.activate();
    expect(visible).toEqual([true, false, false]);
  });

  it("keeps the last page on screen for last_success", async () => {
    const { visible } = await failWhileShown("last_success", null);
    expect(visible).toEqual([true]);
  });
});
