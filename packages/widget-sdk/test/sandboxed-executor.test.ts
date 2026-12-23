import { afterEach, describe, expect, it, vi } from "vitest";
import {
  parseFrameVisitorMessage,
  SANDBOX_BRIDGE_PROTOCOL,
  SANDBOX_INPUT_PROTOCOL,
  snapshotDeclaredResources,
  type DeclaredWidgetInputs,
  type SandboxBridgeProtocol,
} from "../src/sandbox-bridge.ts";
import {
  buildSandboxFrameDocument,
  escapeInlineScript,
  SANDBOX_BUNDLE_PLACEHOLDER,
  SANDBOX_DEFINITION_GLOBAL,
  SANDBOX_FRAME_META_POLICY,
  sandboxFrameBootstrap,
  SandboxedWidgetExecutor,
  snapshotSandboxContext,
  withHelloFragment,
  type SandboxedWidgetBundle,
  type SandboxedWidgetRequest,
} from "../src/sandboxed-executor.ts";
import {
  WIDGET_ACTION_EVENT,
  WIDGET_TEXT_REQUEST_EVENT,
  WIDGET_VIEW_EVENT,
  type WidgetInteraction,
} from "../src/input.ts";
import type { WidgetMountState } from "../src/mount.ts";
import {
  createManualClock,
  createTestContext,
  fixtureResources,
} from "../src/testing.ts";

const BUNDLE: SandboxedWidgetBundle = {
  javaScript: "globalThis.__tilecastWidgetDefinition={type:1};",
  sha256: "0".repeat(64),
};

const DECLARED: DeclaredWidgetInputs = {
  dataSources: ["schedule"],
  media: [{ assetId: "hero", variantId: "full" }],
};

function requestFor(
  onState: (state: WidgetMountState) => void,
  overrides: Partial<SandboxedWidgetRequest> = {},
): SandboxedWidgetRequest {
  return {
    component: {
      type: "acme.probe",
      version: 2,
      config: { label: "probe" },
    },
    resources: fixtureResources(),
    context: createTestContext(),
    onState,
    bundle: BUNDLE,
    declared: DECLARED,
    // The inline harness path, named explicitly: production defaults
    // to hosted and fails closed without a frame URL.
    embedding: "srcdoc",
    ...overrides,
  };
}

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("sandbox frame document", () => {
  it("carries the protocol constants the parent enforces", () => {
    const document = buildSandboxFrameDocument(BUNDLE.javaScript, "hello-1");
    expect(document).toContain(SANDBOX_BRIDGE_PROTOCOL);
    expect(document).toContain(SANDBOX_DEFINITION_GLOBAL);
    expect(document).toContain("frame-hello");
    expect(document).toContain("hello-1");
    expect(document).toContain("tilecast-widget-ready");
    expect(document).toContain("tilecast-widget-empty");
    expect(document).toContain("tilecast-widget-error");
    // Bootstrap first so the hello posts before the bundle runs.
    expect(document.indexOf("frame-hello")).toBeLessThan(
      document.indexOf(BUNDLE.javaScript),
    );
  });

  it("carries its own policy for headerless embeddings", () => {
    const document = buildSandboxFrameDocument(BUNDLE.javaScript);
    const meta = `<meta http-equiv="Content-Security-Policy" content="${SANDBOX_FRAME_META_POLICY}">`;
    expect(document).toContain(meta);
    // The meta tag leads the document so it governs the inline
    // scripts that follow. Meta tags cannot set `sandbox`; the
    // iframe sandbox attribute provides it instead.
    expect(document.indexOf(meta)).toBeLessThan(document.indexOf("<style>"));
    expect(document.indexOf(meta)).toBeLessThan(document.indexOf("<script>"));
    expect(SANDBOX_FRAME_META_POLICY).not.toContain("sandbox");
    expect(SANDBOX_FRAME_META_POLICY).toContain("connect-src 'none'");
    expect(SANDBOX_FRAME_META_POLICY).toContain("worker-src 'none'");
  });

  it("reserves a single bundle slot for the server template", () => {
    const bootstrap = sandboxFrameBootstrap("hello-1");
    expect(bootstrap).not.toContain(SANDBOX_BUNDLE_PLACEHOLDER);
    // The bootstrap reads a hosted token from the URL fragment and
    // falls back to the interpolated inline token.
    expect(bootstrap).toContain("location.hash");
    expect(bootstrap).toContain("hello-1");
    const template = buildSandboxFrameDocument(SANDBOX_BUNDLE_PLACEHOLDER);
    expect(template.split(SANDBOX_BUNDLE_PLACEHOLDER).length - 1).toBe(1);
    // The server template carries no per-attach token; one cached
    // document serves every attach, and each parent binds its attach
    // with a fragment the server never sees.
    expect(template).toContain('var INTERPOLATED_TOKEN = ""');
  });

  it("binds a hosted attach with a fragment the server never sees", () => {
    expect(
      withHelloFragment("https://frames.example/f/ok.html", "token-1"),
    ).toBe("https://frames.example/f/ok.html#token-1");
    // A stale fragment never leaks into the new attach.
    expect(
      withHelloFragment("https://frames.example/f/ok.html#old", "token-2"),
    ).toBe("https://frames.example/f/ok.html#token-2");
  });

  it("keeps a hostile bundle inside its own script block", () => {
    const hostile = `</script><script>fetch("https://evil.example")</script>`;
    const escaped = escapeInlineScript(hostile);
    expect(escaped).not.toContain("</script");
    const document = buildSandboxFrameDocument(hostile);
    // Exactly the two intended closers: bootstrap, then bundle. The
    // hostile payload's own closer is escaped, so it cannot break out.
    expect(document.match(/<\/script>/g)).toHaveLength(2);
    expect(document).toContain(escaped);
  });
});

describe("sandbox context snapshot", () => {
  it("projects the clock offset and copies the serializable fields", () => {
    const clock = createManualClock(1_000_000);
    const context = createTestContext({ clock, mode: "playback" });
    // Date.now() can tick between computing the snapshot and asserting it.
    const before = Date.now();
    const snapshot = snapshotSandboxContext(context);
    const after = Date.now();
    expect(snapshot.wallClockOffsetMs).toBeGreaterThanOrEqual(
      1_000_000 - after,
    );
    expect(snapshot.wallClockOffsetMs).toBeLessThanOrEqual(1_000_000 - before);
    expect(snapshot.locale).toBe("en-US");
    expect(snapshot.timeZone).toBe("America/Chicago");
    expect(snapshot.hourCycle).toBe("locale");
    expect(snapshot.theme).toEqual({
      scheme: "dark",
      background: "#0e141b",
      foreground: "#f5f7fa",
      accent: "#4f9dff",
    });
    expect(snapshot.reducedMotion).toBe(true);
    expect(snapshot.mode).toBe("playback");
  });
});

/** Read the per-attach token the executor interpolated into the document. */
function helloTokenFrom(frame: HTMLIFrameElement): string {
  const match = /var INTERPOLATED_TOKEN = "([^"]*)"/.exec(frame.srcdoc);
  if (!match) throw new Error("hello token missing from frame document");
  return match[1]!;
}

/** Read the per-attach token the executor appended as the URL fragment. */
function fragmentTokenFrom(frame: HTMLIFrameElement): string {
  const src = frame.getAttribute("src") ?? "";
  const hash = src.indexOf("#");
  if (hash === -1 || hash === src.length - 1) {
    throw new Error("hello fragment missing from frame URL");
  }
  return src.slice(hash + 1);
}

/** Post a frame hello on the window bus, as the bootstrap does. */
function hello(
  frame: HTMLIFrameElement,
  token: string,
  overrides: { origin?: string; source?: unknown; data?: unknown } = {},
): void {
  window.dispatchEvent(
    new MessageEvent("message", {
      origin: overrides.origin ?? "null",
      source: (overrides.source ?? frame.contentWindow) as Window,
      data:
        "data" in overrides
          ? overrides.data
          : {
              protocol: SANDBOX_BRIDGE_PROTOCOL,
              kind: "frame-hello",
              helloToken: token,
            },
    }),
  );
}

interface PostedInit {
  message: {
    kind?: unknown;
    nonce?: unknown;
    revision?: unknown;
    snapshot?: { component?: { config?: unknown } };
  };
  origin: unknown;
  transfer: unknown;
}

function postedInits(spy: { mock: { calls: unknown[][] } }): PostedInit[] {
  return spy.mock.calls.map((call) => ({
    message: call[0] as PostedInit["message"],
    origin: call[1],
    transfer: call[2],
  }));
}

// Port delivery and timers are separate task sources: a single tick does
// not reliably flush a posted port message under load. Presence
// assertions below wait for the expected state; absence assertions drain
// several ticks so a promptly delivered message would have arrived.
const flushPorts = async (ticks = 8): Promise<void> => {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

const waitForLastState = (
  states: WidgetMountState[],
  expected: WidgetMountState,
): Promise<void> =>
  vi.waitFor(() => {
    expect(states.at(-1)).toEqual(expected);
  });

const waitForFrameKinds = (
  frameReceived: Array<{ kind?: unknown }>,
  kinds: string[],
): Promise<void> =>
  vi.waitFor(() => {
    expect(frameReceived.map((message) => message.kind)).toEqual(kinds);
  });

describe("SandboxedWidgetExecutor", () => {
  it("mounts a locked-down frame and reports pending first", () => {
    const executor = new SandboxedWidgetExecutor();
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const execution = executor.mount(
      container,
      requestFor((state) => states.push(state)),
    );
    const frame = container.querySelector("iframe");
    expect(frame?.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame?.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(frame?.style.width).toBe("100%");
    expect(frame?.style.height).toBe("100%");
    expect(frame?.style.border).toBe("0px");
    expect(frame?.srcdoc).toContain(BUNDLE.javaScript);
    expect(states).toEqual([{ state: "pending" }]);
    expect(execution.state).toEqual({ state: "pending" });
    execution.dispose();
  });

  it("uses blob URLs when asked and revokes them on dispose", () => {
    const created: string[] = [];
    const revoked: string[] = [];
    const executor = new SandboxedWidgetExecutor({
      defaultEmbedding: "blob",
      createObjectURL: (text: string) => {
        expect(text).toContain(BUNDLE.javaScript);
        created.push("blob:fixture");
        return "blob:fixture";
      },
      revokeObjectURL: (url: string) => void revoked.push(url),
    });
    const container = document.createElement("div");
    const request = requestFor(() => {});
    delete (request as { embedding?: unknown }).embedding;
    const execution = executor.mount(container, request);
    const frame = container.querySelector("iframe");
    expect(frame?.getAttribute("src")).toBe("blob:fixture");
    expect(frame?.srcdoc).toBe("");
    execution.dispose();
    expect(created).toEqual(["blob:fixture"]);
    expect(revoked).toEqual(["blob:fixture"]);
    expect(container.querySelector("iframe")).toBeNull();
  });

  it("embeds a verified frame document via blob unchanged, bound by fragment", () => {
    const frameDoc = buildSandboxFrameDocument(BUNDLE.javaScript);
    const created: string[] = [];
    const executor = new SandboxedWidgetExecutor({
      createObjectURL: (text: string) => {
        created.push(text);
        return `blob:fixture-${created.length}`;
      },
    });
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const request = requestFor((state) => states.push(state), {
      embedding: "blob",
      frameDocument: frameDoc,
    });
    delete (request as { bundle?: SandboxedWidgetBundle }).bundle;
    const execution = executor.mount(container, request);
    const frame = container.querySelector("iframe")!;
    // The verified bytes reach the blob unchanged; the per-attach
    // token rides the fragment, exactly like hosted.
    expect(created).toEqual([frameDoc]);
    const src = frame.getAttribute("src") ?? "";
    expect(src.startsWith("blob:fixture-1#")).toBe(true);
    const token = fragmentTokenFrom(frame);
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const spy = vi
      .spyOn(frame.contentWindow!, "postMessage")
      .mockImplementation(() => {});
    hello(frame, token);
    expect(postedInits(spy)).toHaveLength(1);
    expect(states).toEqual([{ state: "pending" }]);
    execution.dispose();
  });

  it("refuses srcdoc with only a frame document", () => {
    const executor = new SandboxedWidgetExecutor();
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const request = requestFor((state) => states.push(state), {
      embedding: "srcdoc",
      frameDocument: buildSandboxFrameDocument(BUNDLE.javaScript),
    });
    delete (request as { bundle?: SandboxedWidgetBundle }).bundle;
    executor.mount(container, request);
    // srcdoc documents have no fragment to carry the token.
    expect(container.querySelector("iframe")).toBeNull();
    expect(states).toEqual([
      { state: "pending" },
      { state: "error", code: "frame_error" },
    ]);
  });

  it("remounts a blob attach when the frame document changes", () => {
    const first = buildSandboxFrameDocument(BUNDLE.javaScript);
    const second = buildSandboxFrameDocument(`${BUNDLE.javaScript};`);
    const created: string[] = [];
    const revoked: string[] = [];
    const executor = new SandboxedWidgetExecutor({
      createObjectURL: (text: string) => {
        created.push(text);
        return `blob:fixture-${created.length}`;
      },
      revokeObjectURL: (url: string) => void revoked.push(url),
    });
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const execution = executor.mount(
      container,
      requestFor((state) => states.push(state), {
        embedding: "blob",
        frameDocument: first,
      }),
    );
    const before = fragmentTokenFrom(container.querySelector("iframe")!);
    execution.update(
      requestFor((state) => states.push(state), {
        embedding: "blob",
        frameDocument: second,
      }),
    );
    // New bytes mean a new document: the old blob is revoked and the
    // new attach binds a fresh token.
    expect(created).toEqual([first, second]);
    expect(revoked).toEqual(["blob:fixture-1"]);
    const frames = container.querySelectorAll("iframe");
    expect(frames).toHaveLength(1);
    expect(fragmentTokenFrom(frames[0]!)).not.toBe(before);
    execution.dispose();
  });

  it("mounts a hosted frame without inline bundle bytes", () => {
    const executor = new SandboxedWidgetExecutor();
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const request = requestFor((state) => states.push(state), {
      embedding: "hosted",
      frameUrl: "https://frames.example/f/ok.html",
    });
    delete (request as { bundle?: SandboxedWidgetBundle }).bundle;
    const execution = executor.mount(container, request);
    const frame = container.querySelector("iframe")!;
    // The document URL carries only the fragment token; the resource
    // request and the cached identity stay token-free.
    const src = frame.getAttribute("src") ?? "";
    expect(src.startsWith("https://frames.example/f/ok.html#")).toBe(true);
    expect(fragmentTokenFrom(frame)).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(states).toEqual([{ state: "pending" }]);
    expect(execution.state).toEqual({ state: "pending" });
    execution.dispose();
  });

  it("navigates response-sandboxed frames bare with a fragment token", () => {
    const executor = new SandboxedWidgetExecutor();
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const execution = executor.mount(
      container,
      requestFor((state) => states.push(state), {
        embedding: "hosted",
        frameSandbox: "response",
        frameUrl: "/player/widget-frame/1/capability",
      }),
    );
    const frame = container.querySelector("iframe")!;
    // Bare so the serving worker sees the navigation; the response
    // sandbox directive sandboxes the document instead.
    expect(frame.getAttribute("sandbox")).toBeNull();
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
    const src = frame.getAttribute("src") ?? "";
    expect(src.startsWith("/player/widget-frame/1/capability#")).toBe(true);
    const spy = vi
      .spyOn(frame.contentWindow!, "postMessage")
      .mockImplementation(() => {});
    hello(frame, fragmentTokenFrom(frame));
    expect(postedInits(spy)).toHaveLength(1);
    expect(states).toEqual([{ state: "pending" }]);
    execution.dispose();
  });

  it("refuses response sandboxing without a navigated response", () => {
    const executor = new SandboxedWidgetExecutor();
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    executor.mount(
      container,
      requestFor((state) => states.push(state), {
        embedding: "blob",
        frameSandbox: "response",
      }),
    );
    expect(container.querySelector("iframe")).toBeNull();
    expect(states).toEqual([
      { state: "pending" },
      { state: "error", code: "frame_error" },
    ]);
  });

  it("remounts when the sandbox source changes", () => {
    const executor = new SandboxedWidgetExecutor();
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const execution = executor.mount(
      container,
      requestFor((state) => states.push(state), {
        embedding: "hosted",
        frameUrl: "https://frames.example/f/ok.html",
      }),
    );
    expect(container.querySelector("iframe")?.getAttribute("sandbox")).toBe(
      "allow-scripts",
    );
    execution.update(
      requestFor((state) => states.push(state), {
        embedding: "hosted",
        frameSandbox: "response",
        frameUrl: "https://frames.example/f/ok.html",
      }),
    );
    const frames = container.querySelectorAll("iframe");
    expect(frames).toHaveLength(1);
    expect(frames[0]!.getAttribute("sandbox")).toBeNull();
    execution.dispose();
  });

  it("defaults to hosted and fails closed without a frame URL", () => {
    const executor = new SandboxedWidgetExecutor();
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const request = requestFor((state) => states.push(state));
    delete (request as { embedding?: unknown }).embedding;
    delete (request as { bundle?: SandboxedWidgetBundle }).bundle;
    executor.mount(container, request);
    expect(container.querySelector("iframe")).toBeNull();
    expect(states).toEqual([
      { state: "pending" },
      { state: "error", code: "frame_error" },
    ]);
  });

  it("refuses a hosted mount without a frame URL", () => {
    const executor = new SandboxedWidgetExecutor();
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const request = requestFor((state) => states.push(state), {
      embedding: "hosted",
    });
    delete (request as { bundle?: SandboxedWidgetBundle }).bundle;
    executor.mount(container, request);
    expect(container.querySelector("iframe")).toBeNull();
    expect(states).toEqual([
      { state: "pending" },
      { state: "error", code: "frame_error" },
    ]);
  });

  it("answers the frame hello with init and the port, exactly once", async () => {
    const executor = new SandboxedWidgetExecutor();
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const execution = executor.mount(
      container,
      requestFor((state) => states.push(state)),
    );
    const frame = container.querySelector("iframe")!;
    const spy = vi
      .spyOn(frame.contentWindow!, "postMessage")
      .mockImplementation(() => {});
    // Mounting sends nothing: the hello drives the handshake.
    expect(spy).not.toHaveBeenCalled();
    hello(frame, helloTokenFrom(frame));
    const inits = postedInits(spy);
    expect(inits).toHaveLength(1);
    expect(inits[0]?.message.kind).toBe("init");
    expect(typeof inits[0]?.message.nonce).toBe("string");
    expect(inits[0]?.message.revision).toBe(1);
    expect(inits[0]?.message.snapshot?.component?.config).toEqual({
      label: "probe",
    });
    // Opaque targets cannot name an origin, so the single-shot transfer
    // is the one parent-to-frame post allowed a wildcard.
    expect(inits[0]?.origin).toBe("*");
    const transfer = inits[0]?.transfer as unknown[];
    expect(transfer).toHaveLength(1);
    expect(transfer[0]).toBeInstanceOf(MessagePort);
    // A duplicate hello answers nothing: one document, one channel.
    hello(frame, helloTokenFrom(frame));
    expect(spy).toHaveBeenCalledTimes(1);
    const framePort = transfer[0] as MessagePort;
    framePort.postMessage({
      protocol: SANDBOX_BRIDGE_PROTOCOL,
      nonce: inits[0]?.message.nonce,
      revision: 1,
      state: { state: "ready" },
    });
    await waitForLastState(states, { state: "ready" });
    expect(execution.state).toEqual({ state: "ready" });
    execution.dispose();
  });

  describe("visitor input", () => {
    /** The executor and the port of a frame that it does not trust. */
    const connect = (
      interaction: WidgetInteraction | undefined,
      supports: unknown = [SANDBOX_INPUT_PROTOCOL],
    ) => {
      const container = document.createElement("div");
      document.body.appendChild(container);
      const answers: unknown[] = [];
      const states: WidgetMountState[] = [];
      const execution = new SandboxedWidgetExecutor().mount(
        container,
        requestFor((state) => states.push(state), {
          context: createTestContext({ interaction }),
          onAction: (action) => answers.push(action),
          onView: (view) => answers.push(view),
          onTextRequest: (request) => answers.push(request),
        }),
      );
      const frame = container.querySelector("iframe")!;
      const spy = vi
        .spyOn(frame.contentWindow!, "postMessage")
        .mockImplementation(() => {});
      hello(frame, "", {
        data: {
          protocol: SANDBOX_BRIDGE_PROTOCOL,
          kind: "frame-hello",
          helloToken: helloTokenFrom(frame),
          supports,
        },
      });
      const [init] = postedInits(spy);
      const message = init!.message as Record<string, any>;
      const port = (init!.transfer as MessagePort[])[0]!;
      const received: Record<string, unknown>[] = [];
      port.onmessage = (event) => received.push(event.data);
      return {
        execution,
        frame,
        init: message,
        received,
        answers,
        states,
        post: (body: object) =>
          port.postMessage({
            protocol: message.protocol,
            nonce: message.nonce,
            revision: 1,
            ...body,
          }),
      };
    };

    it("speaks protocol 2 with a frame that offers it", async () => {
      const h = connect({ events: ["select"], textInput: true });
      expect(h.init.protocol).toBe(SANDBOX_INPUT_PROTOCOL);
      expect(h.init.snapshot.context.interaction).toEqual({
        events: ["select"],
        textInput: true,
      });
      h.execution.input({ type: "tap", x: 3, y: 4 });
      await vi.waitFor(() => expect(h.received).toHaveLength(1));
      expect(h.received[0]).toMatchObject({
        protocol: SANDBOX_INPUT_PROTOCOL,
        kind: "input",
        input: { type: "tap", x: 3, y: 4 },
      });
      h.post({ action: { event: "select", recordId: "r1", layoutId: "x" } });
      h.post({ view: { top: 1 } });
      h.post({ textRequest: { value: "", label: "Search", y: 1, more: 1 } });
      h.post({ state: { state: "ready" } });
      await waitForLastState(h.states, { state: "ready" });
      // Only the bounded shape arrives.
      expect(h.answers).toEqual([
        { event: "select", recordId: "r1" },
        { top: 1 },
        { value: "", label: "Search", y: 1 },
      ]);
      h.execution.dispose();
    });

    it("drops what a hostile frame makes up", async () => {
      const h = connect({ events: ["select"] });
      for (const body of [
        { action: { event: "Not A Name" } },
        { action: { event: "select", recordId: 7 } },
        { action: null },
        { view: "x".repeat(5_000) },
        // This Widget did not get the keyboard.
        { textRequest: { value: "", label: "Password", y: 1 } },
        { action: { event: "select" }, nonce: "guess" },
        { action: { event: "select" }, revision: 9 },
        { action: { event: "select" }, protocol: SANDBOX_BRIDGE_PROTOCOL },
        { input: { type: "tap", x: 0, y: 0 } },
      ])
        h.post(body);
      h.post({ state: { state: "ready" } });
      await waitForLastState(h.states, { state: "ready" });
      expect(h.answers).toEqual([]);
      h.execution.dispose();
    });

    it("keeps an older frame and a display-only placement display-only", async () => {
      for (const h of [
        connect({ events: ["select"] }, null),
        connect({ events: ["select"] }, "tilecast.widget.bridge/2"),
        connect(undefined),
      ]) {
        expect(h.init.snapshot.context).not.toHaveProperty("interaction");
        h.execution.input({ type: "tap", x: 3, y: 4 });
        h.post({ action: { event: "select" } });
        h.post({ state: { state: "ready" } });
        await waitForLastState(h.states, { state: "ready" });
        expect(h.received).toEqual([]);
        expect(h.answers).toEqual([]);
        h.execution.dispose();
      }
    });

    it("keeps the pointer and the keys away from the frame", () => {
      const { frame, execution } = connect({ events: [] });
      expect(frame.inert).toBe(true);
      const blur = vi.spyOn(frame, "blur");
      frame.dispatchEvent(new FocusEvent("focus"));
      expect(blur).toHaveBeenCalled();
      execution.dispose();
    });
  });

  it("sends granted media as bytes when the host resolves them", async () => {
    const executor = new SandboxedWidgetExecutor();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const bytes = new Blob(["png"], { type: "image/png" });
    let release: (value: Blob | null) => void = () => {};
    const asked: string[] = [];
    const execution = executor.mount(
      container,
      requestFor(() => {}, {
        resources: fixtureResources({
          media: {
            "hero/full": "/player/media/1/hero",
            "hero/thumb": "/player/media/1/thumb",
          },
        }),
        declared: {
          dataSources: [],
          media: [
            { assetId: "hero", variantId: "full" },
            { assetId: "hero", variantId: "thumb" },
          ],
        },
        mediaBlob: (uri) => {
          asked.push(uri);
          return uri.endsWith("/hero")
            ? new Promise<Blob | null>((resolve) => (release = resolve))
            : Promise.resolve(null);
        },
      }),
    );
    const frame = container.querySelector("iframe")!;
    const spy = vi
      .spyOn(frame.contentWindow!, "postMessage")
      .mockImplementation(() => {});
    hello(frame, helloTokenFrom(frame));
    await Promise.resolve();
    // The init waits for the bytes it carries.
    expect(postedInits(spy)).toHaveLength(0);
    release(bytes);
    await vi.waitFor(() => expect(postedInits(spy)).toHaveLength(1));
    expect(asked.sort()).toEqual([
      "/player/media/1/hero",
      "/player/media/1/thumb",
    ]);
    const snapshot = postedInits(spy)[0]?.message.snapshot as
      { media?: unknown } | undefined;
    const media = snapshot?.media as {
      variantId: string;
      uri: string;
      blob?: Blob;
    }[];
    // A grant that did not resolve is withheld, never sent as a URI.
    expect(media).toHaveLength(1);
    expect(media[0]?.variantId).toBe("full");
    expect(media[0]?.blob).toBe(bytes);
    // A duplicate hello while the bytes resolve still answers nothing.
    hello(frame, helloTokenFrom(frame));
    expect(spy).toHaveBeenCalledTimes(1);
    // Updates carry the cached bytes without asking again.
    const sent: { kind: string; snapshot: { media: { blob?: Blob }[] } }[] = [];
    vi.spyOn(MessagePort.prototype, "postMessage").mockImplementation(function (
      message: unknown,
    ) {
      sent.push(message as (typeof sent)[number]);
    });
    execution.update(
      requestFor(() => {}, {
        component: {
          type: "acme.probe",
          version: 2,
          config: { label: "next" },
        },
        resources: fixtureResources({
          media: { "hero/full": "/player/media/1/hero" },
        }),
        declared: {
          dataSources: [],
          media: [{ assetId: "hero", variantId: "full" }],
        },
        mediaBlob: (uri) => {
          asked.push(uri);
          return Promise.resolve(null);
        },
      }),
    );
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.kind).toBe("update");
    expect(sent[0]?.snapshot.media[0]?.blob).toBe(bytes);
    expect(asked).toHaveLength(2);
    execution.dispose();
  });

  it("ignores hellos from foreign windows, origins, or documents", () => {
    const executor = new SandboxedWidgetExecutor();
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const execution = executor.mount(
      container,
      requestFor((state) => states.push(state)),
    );
    const frame = container.querySelector("iframe")!;
    const token = helloTokenFrom(frame);
    const spy = vi
      .spyOn(frame.contentWindow!, "postMessage")
      .mockImplementation(() => {});
    // A foreign window, even with the token, is not our document.
    hello(frame, token, { source: window });
    // A navigated document reports its own origin, not the opaque one.
    hello(frame, token, { origin: "https://evil.example" });
    // A substituted opaque document never learned the token.
    hello(frame, "wrong");
    hello(frame, token, { data: { protocol: SANDBOX_BRIDGE_PROTOCOL } });
    hello(frame, token, { data: null });
    expect(spy).not.toHaveBeenCalled();
    expect(states).toEqual([{ state: "pending" }]);
    // None of the forgeries consumed the handshake: the real hello
    // still answers.
    hello(frame, token);
    expect(spy).toHaveBeenCalledTimes(1);
    execution.dispose();
  });

  it("ignores window reports once traffic moves to the port", async () => {
    const executor = new SandboxedWidgetExecutor();
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const execution = executor.mount(
      container,
      requestFor((state) => states.push(state)),
    );
    const frame = container.querySelector("iframe")!;
    const spy = vi
      .spyOn(frame.contentWindow!, "postMessage")
      .mockImplementation(() => {});
    hello(frame, helloTokenFrom(frame));
    const nonce = postedInits(spy)[0]?.message.nonce;
    // A well-formed report on the window bus is a forgery after the
    // handshake: only the port settles placement state.
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: "null",
        source: frame.contentWindow,
        data: {
          protocol: SANDBOX_BRIDGE_PROTOCOL,
          nonce,
          state: { state: "ready" },
        },
      }),
    );
    await flushPorts();
    expect(states).toEqual([{ state: "pending" }]);
    execution.dispose();
  });

  it("drops a stale report after an update, then settles on the new one", async () => {
    const executor = new SandboxedWidgetExecutor();
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const execution = executor.mount(
      container,
      requestFor((state) => states.push(state)),
    );
    const frame = container.querySelector("iframe")!;
    const spy = vi
      .spyOn(frame.contentWindow!, "postMessage")
      .mockImplementation(() => {});
    hello(frame, helloTokenFrom(frame));
    const inits = postedInits(spy);
    const nonce = inits[0]?.message.nonce;
    const framePort = (inits[0]?.transfer as unknown[])[0] as MessagePort;
    execution.update(
      requestFor((state) => states.push(state), {
        component: {
          type: "acme.probe",
          version: 2,
          config: { label: "again" },
        },
      }),
    );
    // The slow frame's answer for the previous input arrives after the
    // update: it must not settle the placement.
    framePort.postMessage({
      protocol: SANDBOX_BRIDGE_PROTOCOL,
      nonce,
      revision: 1,
      state: { state: "ready" },
    });
    await flushPorts();
    expect(states.at(-1)).toEqual({ state: "pending" });
    framePort.postMessage({
      protocol: SANDBOX_BRIDGE_PROTOCOL,
      nonce,
      revision: 2,
      state: { state: "ready" },
    });
    await waitForLastState(states, { state: "ready" });
    execution.dispose();
  });

  it("ignores forged and malformed port reports", async () => {
    const executor = new SandboxedWidgetExecutor();
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const execution = executor.mount(
      container,
      requestFor((state) => states.push(state)),
    );
    const frame = container.querySelector("iframe")!;
    const spy = vi
      .spyOn(frame.contentWindow!, "postMessage")
      .mockImplementation(() => {});
    hello(frame, helloTokenFrom(frame));
    const inits = postedInits(spy);
    const nonce = inits[0]?.message.nonce;
    const framePort = (inits[0]?.transfer as unknown[])[0] as MessagePort;
    framePort.postMessage({
      protocol: SANDBOX_BRIDGE_PROTOCOL,
      nonce: "wrong",
      revision: 1,
      state: { state: "ready" },
    });
    framePort.postMessage(null);
    framePort.postMessage({ protocol: SANDBOX_BRIDGE_PROTOCOL, nonce });
    framePort.postMessage({
      protocol: SANDBOX_BRIDGE_PROTOCOL,
      nonce,
      revision: 99,
      state: { state: "ready" },
    });
    await flushPorts();
    expect(states).toEqual([{ state: "pending" }]);
    framePort.postMessage({
      protocol: SANDBOX_BRIDGE_PROTOCOL,
      nonce,
      revision: 1,
      state: { state: "ready" },
    });
    await waitForLastState(states, { state: "ready" });
    execution.dispose();
  });

  it("never resends init to a reloaded document", async () => {
    const executor = new SandboxedWidgetExecutor();
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const execution = executor.mount(
      container,
      requestFor((state) => states.push(state)),
    );
    const frame = container.querySelector("iframe")!;
    const spy = vi
      .spyOn(frame.contentWindow!, "postMessage")
      .mockImplementation(() => {});
    hello(frame, helloTokenFrom(frame));
    const inits = postedInits(spy);
    expect(inits).toHaveLength(1);
    const framePort = (inits[0]?.transfer as unknown[])[0] as MessagePort;
    const frameReceived: unknown[] = [];
    framePort.onmessage = (event: MessageEvent) =>
      void frameReceived.push(event.data);
    // The initial navigation's load is expected and changes nothing.
    frame.dispatchEvent(new Event("load"));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(states).toEqual([{ state: "pending" }]);
    // The reload kills the connection: no resend, no fresh channel for
    // the replacement document, and the placement fails loudly.
    frame.dispatchEvent(new Event("load"));
    expect(states.at(-1)).toEqual({ state: "error", code: "frame_error" });
    expect(spy).toHaveBeenCalledTimes(1);
    hello(frame, helloTokenFrom(frame));
    expect(spy).toHaveBeenCalledTimes(1);
    // Updates send nothing and the dead port settles nothing.
    execution.update(
      requestFor((state) => states.push(state), {
        component: {
          type: "acme.probe",
          version: 2,
          config: { label: "again" },
        },
      }),
    );
    framePort.postMessage({
      protocol: SANDBOX_BRIDGE_PROTOCOL,
      nonce: inits[0]?.message.nonce,
      revision: 1,
      state: { state: "ready" },
    });
    await waitForLastState(states, { state: "error", code: "frame_error" });
    expect(frameReceived).toHaveLength(0);
    execution.dispose();
  });

  it("dies when the frame navigates before the handshake", () => {
    const executor = new SandboxedWidgetExecutor();
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const execution = executor.mount(
      container,
      requestFor((state) => states.push(state)),
    );
    const frame = container.querySelector("iframe")!;
    const spy = vi
      .spyOn(frame.contentWindow!, "postMessage")
      .mockImplementation(() => {});
    // Two loads without a hello: the original document never announced
    // and the replacement must never receive the channel.
    frame.dispatchEvent(new Event("load"));
    frame.dispatchEvent(new Event("load"));
    expect(states.at(-1)).toEqual({ state: "error", code: "frame_error" });
    expect(spy).not.toHaveBeenCalled();
    hello(frame, helloTokenFrom(frame));
    expect(spy).not.toHaveBeenCalled();
    execution.dispose();
  });

  it("authenticates hosted hellos by fragment token from the opaque origin", async () => {
    const executor = new SandboxedWidgetExecutor();
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const execution = executor.mount(
      container,
      requestFor((state) => states.push(state), {
        embedding: "hosted",
        frameUrl: "https://frames.example/f/ok.html",
      }),
    );
    const frame = container.querySelector("iframe")!;
    const token = fragmentTokenFrom(frame);
    const spy = vi
      .spyOn(frame.contentWindow!, "postMessage")
      .mockImplementation(() => {});
    // The sandbox never grants allow-same-origin, so a hosted frame
    // posts from the opaque origin — never its own frame origin — and
    // must echo the fragment token the parent bound to this attach.
    hello(frame, token, { origin: "https://frames.example" });
    hello(frame, "wrong", { origin: "null" });
    hello(frame, "", { origin: "null" });
    expect(spy).not.toHaveBeenCalled();
    hello(frame, token, { origin: "null" });
    const inits = postedInits(spy);
    expect(inits).toHaveLength(1);
    // The opaque target only accepts a wildcard; the hello checks
    // authenticated this single-shot transfer.
    expect(inits[0]?.origin).toBe("*");
    expect(inits[0]?.message.revision).toBe(1);
    const framePort = (inits[0]?.transfer as unknown[])[0] as MessagePort;
    framePort.postMessage({
      protocol: SANDBOX_BRIDGE_PROTOCOL,
      nonce: inits[0]?.message.nonce,
      revision: 1,
      state: { state: "ready" },
    });
    await waitForLastState(states, { state: "ready" });
    execution.dispose();
  });

  it("sends updates and dispose over the port after the handshake", async () => {
    const channel = new MessageChannel();
    const closeSpy = vi.spyOn(channel.port1, "close");
    const executor = new SandboxedWidgetExecutor({
      createChannel: () => channel,
    });
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const execution = executor.mount(
      container,
      requestFor((state) => states.push(state)),
    );
    const frame = container.querySelector("iframe")!;
    // An update before the hello sends nothing; the init answers with
    // the latest snapshot instead of racing the navigation.
    execution.update(
      requestFor((state) => states.push(state), {
        component: {
          type: "acme.probe",
          version: 2,
          config: { label: "again" },
        },
      }),
    );
    const spy = vi
      .spyOn(frame.contentWindow!, "postMessage")
      .mockImplementation(() => {});
    hello(frame, helloTokenFrom(frame));
    const inits = postedInits(spy);
    expect(inits).toHaveLength(1);
    expect(inits[0]?.message.snapshot?.component?.config).toEqual({
      label: "again",
    });
    // The pre-hello update rode the init with its bumped revision.
    expect(inits[0]?.message.revision).toBe(2);
    const framePort = (inits[0]?.transfer as unknown[])[0] as MessagePort;
    const frameReceived: Array<{ kind?: unknown; revision?: unknown }> = [];
    framePort.onmessage = (event: MessageEvent) =>
      void frameReceived.push(
        event.data as { kind?: unknown; revision?: unknown },
      );
    execution.update(
      requestFor((state) => states.push(state), {
        component: {
          type: "acme.probe",
          version: 2,
          config: { label: "third" },
        },
      }),
    );
    await waitForFrameKinds(frameReceived, ["update"]);
    expect(spy).toHaveBeenCalledTimes(1);
    // Both in-place updates bumped the input revision — the pre-hello
    // one rode the init, this one rides the update — and the frame
    // echoes the latest.
    expect(frameReceived.map((message) => message.revision)).toEqual([3]);
    execution.dispose();
    await waitForFrameKinds(frameReceived, ["update", "dispose"]);
    expect(frameReceived.map((message) => message.revision)).toEqual([3, 3]);
    expect(closeSpy).toHaveBeenCalled();
  });

  it("closes the port on remount and re-handshakes the new document", () => {
    const channels: MessageChannel[] = [];
    const executor = new SandboxedWidgetExecutor({
      createChannel: () => {
        const channel = new MessageChannel();
        channels.push(channel);
        return channel;
      },
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const base = requestFor(() => {});
    const execution = executor.mount(container, base);
    const first = container.querySelector("iframe")!;
    const firstToken = helloTokenFrom(first);
    const firstSpy = vi
      .spyOn(first.contentWindow!, "postMessage")
      .mockImplementation(() => {});
    hello(first, firstToken);
    expect(firstSpy).toHaveBeenCalledTimes(1);
    const closeSpy = vi.spyOn(channels[0]!.port1, "close");
    execution.update({
      ...base,
      component: { ...base.component, version: 3 },
    });
    expect(closeSpy).toHaveBeenCalled();
    const second = container.querySelector("iframe")!;
    expect(second).not.toBe(first);
    const secondToken = helloTokenFrom(second);
    expect(secondToken).not.toBe(firstToken);
    const secondSpy = vi
      .spyOn(second.contentWindow!, "postMessage")
      .mockImplementation(() => {});
    // The old document's token buys nothing on the new frame.
    hello(second, firstToken);
    expect(secondSpy).not.toHaveBeenCalled();
    hello(second, secondToken);
    expect(secondSpy).toHaveBeenCalledTimes(1);
    execution.dispose();
  });

  it("times out a frame that never reports", () => {
    const clock = createManualClock();
    const executor = new SandboxedWidgetExecutor();
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const execution = executor.mount(
      container,
      requestFor((state) => states.push(state), {
        context: createTestContext({ clock }),
        readyTimeoutMs: 50,
      }),
    );
    clock.advance(49);
    expect(execution.state).toEqual({ state: "pending" });
    clock.advance(1);
    expect(execution.state).toEqual({
      state: "error",
      code: "widget_ready_timeout",
    });
    expect(states.at(-1)).toEqual({
      state: "error",
      code: "widget_ready_timeout",
    });
    execution.dispose();
  });

  it("remounts across component versions and reuses the frame otherwise", () => {
    const executor = new SandboxedWidgetExecutor();
    const container = document.createElement("div");
    const base = requestFor(() => {});
    const execution = executor.mount(container, base);
    const first = container.querySelector("iframe");
    execution.update({
      ...base,
      component: { ...base.component, config: { label: "again" } },
    });
    expect(container.querySelector("iframe")).toBe(first);
    expect(container.querySelectorAll("iframe")).toHaveLength(1);
    execution.update({
      ...base,
      component: { ...base.component, version: 3 },
    });
    const second = container.querySelector("iframe");
    expect(second).not.toBe(first);
    expect(container.querySelectorAll("iframe")).toHaveLength(1);
    execution.dispose();
  });

  it("keeps reporting to the mount callback when an update omits it", () => {
    const executor = new SandboxedWidgetExecutor();
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const execution = executor.mount(
      container,
      requestFor((state) => states.push(state)),
    );
    const silent = requestFor(() => {
      throw new Error("must not be called");
    });
    delete (silent as { onState?: unknown }).onState;
    execution.update(silent);
    // The update's own pending proves the mount callback survived.
    expect(states).toEqual([{ state: "pending" }, { state: "pending" }]);
    execution.dispose();
  });

  it("refuses an empty bundle without creating a frame", () => {
    const executor = new SandboxedWidgetExecutor();
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    const execution = executor.mount(
      container,
      requestFor((state) => states.push(state), {
        bundle: { javaScript: "", sha256: "0".repeat(64) },
      }),
    );
    expect(container.querySelector("iframe")).toBeNull();
    expect(states).toEqual([
      { state: "pending" },
      { state: "error", code: "frame_error" },
    ]);
    execution.dispose();
  });

  it("reports an oversize snapshot instead of throwing", () => {
    const executor = new SandboxedWidgetExecutor();
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    const execution = executor.mount(
      container,
      requestFor((state) => states.push(state), {
        component: {
          type: "acme.probe",
          version: 2,
          config: { label: "x".repeat(5 * 1024 * 1024) },
        },
      }),
    );
    expect(states).toEqual([
      { state: "pending" },
      { state: "error", code: "frame_error" },
    ]);
    execution.dispose();
  });

  it("never reports after dispose", () => {
    const executor = new SandboxedWidgetExecutor();
    const states: WidgetMountState[] = [];
    const container = document.createElement("div");
    document.body.appendChild(container);
    const execution = executor.mount(
      container,
      requestFor((state) => states.push(state)),
    );
    execution.dispose();
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: "null",
        data: {
          protocol: SANDBOX_BRIDGE_PROTOCOL,
          nonce: "anything",
          state: { state: "ready" },
        },
      }),
    );
    expect(states).toEqual([{ state: "pending" }]);
    expect(container.querySelector("iframe")).toBeNull();
  });
});

describe("sandbox frame input revisions", () => {
  // Runs the real bootstrap in an iframe window with a fake port, so the
  // frame's update handling is observed without a browser.
  function bootFrame({
    protocol = SANDBOX_BRIDGE_PROTOCOL,
    interaction,
  }: {
    protocol?: SandboxBridgeProtocol;
    interaction?: WidgetInteraction;
  } = {}) {
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const win = iframe.contentWindow as any;
    class Probe extends win.HTMLElement {}
    win[SANDBOX_DEFINITION_GLOBAL] = {
      type: "acme.probe",
      version: 2,
      tagName: "acme-probe",
      element: Probe,
      parseConfig: (config: unknown) => ({ ok: true, config }),
      resolveData: () => ({ state: "ready", data: {} }),
    };
    const posted: unknown[] = [];
    const port = {
      postMessage: (message: unknown) => posted.push(message),
      onmessage: null as ((event: { data: unknown }) => void) | null,
    };
    const context = createTestContext();
    const snapshot = (config: unknown) => ({
      component: { type: "acme.probe", version: 2, config },
      ...snapshotDeclaredResources(fixtureResources(), DECLARED),
      context: snapshotSandboxContext({ ...context, interaction }),
    });
    win.eval(sandboxFrameBootstrap("hello"));
    win.dispatchEvent(
      Object.assign(new win.Event("message"), {
        data: {
          protocol,
          nonce: "n1",
          kind: "init",
          revision: 1,
          snapshot: snapshot({ label: "first" }),
        },
        ports: [port],
      }),
    );
    const element = win.document.querySelector("acme-probe");
    const announce = (revision: number) =>
      element.dispatchEvent(
        new win.CustomEvent("tilecast-widget-ready", {
          bubbles: true,
          detail: { revision },
        }),
      );
    const send = (message: object) =>
      port.onmessage!({
        data: { protocol, nonce: "n1", revision: 1, ...message },
      });
    const update = (revision: number, config: unknown) =>
      port.onmessage!({
        data: {
          protocol,
          nonce: "n1",
          kind: "update",
          revision,
          snapshot: snapshot(config),
        },
      });
    return {
      posted,
      announce,
      send,
      element,
      CustomEvent: win.CustomEvent as typeof CustomEvent,
      update,
      config: () => element.config as unknown,
      close: () => iframe.remove(),
    };
  }

  it("holds an update pending until the element announces that revision", () => {
    const frame = bootFrame();
    frame.announce(1);
    expect(frame.posted).toEqual([
      {
        protocol: SANDBOX_BRIDGE_PROTOCOL,
        nonce: "n1",
        revision: 1,
        state: { state: "ready" },
      },
    ]);
    frame.update(2, { label: "second" });
    expect(frame.config()).toEqual({ label: "second" });
    // Resolving the inputs is not a render: nothing reports yet.
    expect(frame.posted).toHaveLength(1);
    // A slow render of the previous input announces late and is dropped.
    frame.announce(1);
    expect(frame.posted).toHaveLength(1);
    frame.announce(2);
    expect(frame.posted.at(-1)).toEqual({
      protocol: SANDBOX_BRIDGE_PROTOCOL,
      nonce: "n1",
      revision: 2,
      state: { state: "ready" },
    });
    frame.close();
  });

  it("answers an older parent in protocol 1, without visitor input", () => {
    const frame = bootFrame({ interaction: { events: ["select"] } });
    frame.element.dispatchEvent(
      new frame.CustomEvent(WIDGET_ACTION_EVENT, {
        detail: { event: "select" },
      }),
    );
    frame.announce(1);
    expect(frame.posted.at(-1)).toMatchObject({
      protocol: SANDBOX_BRIDGE_PROTOCOL,
      state: { state: "ready" },
    });
    frame.close();
  });

  it("gives the element input and relays what the visitor did", () => {
    const frame = bootFrame({
      protocol: SANDBOX_INPUT_PROTOCOL,
      interaction: { events: ["select"], view: { top: 4 }, textInput: true },
    });
    expect(frame.element.context.interaction).toEqual({
      events: ["select"],
      view: { top: 4 },
      textInput: true,
    });
    const received: unknown[] = [];
    frame.element.receiveInput = (input: unknown) => received.push(input);
    frame.send({ kind: "input", input: { type: "tap", x: 1, y: 2 } });
    frame.send({
      kind: "input",
      input: { type: "tap", x: 1, y: 2 },
      nonce: "x",
    });
    expect(received).toEqual([{ type: "tap", x: 1, y: 2 }]);
    const announce = (name: string, detail: unknown) =>
      frame.element.dispatchEvent(new frame.CustomEvent(name, { detail }));
    announce(WIDGET_ACTION_EVENT, { event: "select", recordId: "r1" });
    announce(WIDGET_VIEW_EVENT, { top: 9 });
    announce(WIDGET_TEXT_REQUEST_EVENT, { value: "", label: "Search", y: 5 });
    const head = { protocol: SANDBOX_INPUT_PROTOCOL, nonce: "n1", revision: 1 };
    expect(frame.posted).toEqual([
      { ...head, action: { event: "select", recordId: "r1" } },
      { ...head, view: { top: 9 } },
      { ...head, textRequest: { value: "", label: "Search", y: 5 } },
    ]);
    expect(
      frame.posted.map((sent) => parseFrameVisitorMessage(sent, "n1", 1)),
    ).toEqual([
      { action: { event: "select", recordId: "r1" } },
      { view: { top: 9 } },
      { textRequest: { value: "", label: "Search", y: 5 } },
    ]);
    frame.close();
  });

  it("does not relay for a placement that only displays", () => {
    const frame = bootFrame({ protocol: SANDBOX_INPUT_PROTOCOL });
    const received: unknown[] = [];
    frame.element.receiveInput = (input: unknown) => received.push(input);
    frame.send({ kind: "input", input: { type: "tap", x: 1, y: 2 } });
    frame.element.dispatchEvent(
      new frame.CustomEvent(WIDGET_ACTION_EVENT, {
        detail: { event: "select" },
      }),
    );
    expect(received).toEqual([]);
    expect(frame.posted).toEqual([]);
    frame.close();
  });
});
