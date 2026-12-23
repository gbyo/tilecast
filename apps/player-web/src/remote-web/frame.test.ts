// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOAD_SETTLE_MS, frameAddress, startContainer } from "./frame";
import { COMMAND_TYPE, EVENT_TYPE } from "./messages";
import type { FramePlan } from "./plan";

const TOKEN = "0123456789abcdef0123456789abcdef";
const ORIGIN = "https://tilecast.example";

function harness(plan: FramePlan) {
  const target = new EventTarget();
  const posted: unknown[] = [];
  const parent = { postMessage: vi.fn((data: unknown) => posted.push(data)) };
  const navigatorState = { onLine: true };
  const win = {
    parent,
    location: { origin: ORIGIN },
    navigator: navigatorState,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
  } as unknown as Window;
  document.body.replaceChildren();
  const stop = startContainer(plan, win, document);
  const events = () =>
    posted.map((data) => {
      const value = data as {
        type: string;
        kind: string;
        code?: string;
        presentation?: string;
      };
      expect(value.type).toBe(EVENT_TYPE);
      if (value.presentation) return `${value.kind}(${value.presentation})`;
      return value.code ? `${value.kind}:${value.code}` : value.kind;
    });
  const command = (
    command: string,
    source: unknown = parent,
    origin = ORIGIN,
  ) =>
    target.dispatchEvent(
      new MessageEvent("message", {
        data: { type: COMMAND_TYPE, token: TOKEN, command },
        origin,
        source: source as MessageEventSource,
      }),
    );
  const fromFrame = (frame: HTMLIFrameElement, data: unknown, origin: string) =>
    target.dispatchEvent(
      new MessageEvent("message", {
        data,
        origin,
        source: frame.contentWindow as MessageEventSource,
      }),
    );
  return { win, parent, events, command, fromFrame, navigatorState, stop };
}

const frames = () => [...document.querySelectorAll("iframe")];
const violation = () => {
  const event = new Event("securitypolicyviolation");
  Object.assign(event, { effectiveDirective: "frame-src" });
  document.dispatchEvent(event);
};

const pagePlan: FramePlan = {
  kind: "page",
  token: TOKEN,
  src: "https://board.example.org/today",
  sandbox: "allow-scripts allow-same-origin allow-forms",
  credentialless: true,
  zoomPercent: 50,
  background: "#101010",
};

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});
const load = (frame: HTMLIFrameElement | undefined) => {
  frame!.dispatchEvent(new Event("load"));
  vi.advanceTimersByTime(LOAD_SETTLE_MS);
};

describe("page container", () => {
  beforeEach(() => vi.useFakeTimers());
  it("frames the page sandboxed, credentialless, with no delegated features", () => {
    const h = harness(pagePlan);
    const [frame] = frames();
    expect(frame!.getAttribute("sandbox")).toBe(
      "allow-scripts allow-same-origin allow-forms",
    );
    expect(frame!.hasAttribute("credentialless")).toBe(true);
    expect(frame!.getAttribute("allow")).toBe("");
    expect(frame!.referrerPolicy).toBe("no-referrer");
    expect(frame!.style.transform).toBe("scale(0.5)");
    expect(frame!.style.width).toBe("200%");
    load(frame);
    expect(h.events()).toEqual(["stream-ready", "loaded(unverifiable)"]);
  });

  it("reports a navigation its own policy refused, never a load", () => {
    const h = harness(pagePlan);
    violation();
    load(frames()[0]);
    expect(h.events()).toEqual(["navigation-blocked:blocked_navigation"]);
  });

  it("reports a refused navigation of the live page at once, load or not", () => {
    const h = harness(pagePlan);
    load(frames()[0]);
    violation();
    violation();
    expect(h.events()).toEqual([
      "stream-ready",
      "loaded(unverifiable)",
      "navigation-blocked:blocked_navigation",
    ]);
  });

  it("keeps the shown page until a reload commits within policy", () => {
    const h = harness(pagePlan);
    const [first] = frames();
    load(first);
    h.command("reload");
    const [, next] = frames();
    expect(next!.style.visibility).toBe("hidden");
    load(next);
    expect(frames()).toEqual([next]);
    expect(next!.style.visibility).toBe("");
    expect(h.events()).toEqual([
      "stream-ready",
      "loaded(unverifiable)",
      "loaded(unverifiable)",
    ]);

    h.command("reload");
    violation();
    expect(frames()).toEqual([next]);

    h.navigatorState.onLine = false;
    h.command("reload");
    expect(frames()).toEqual([next]);
    expect(h.events().slice(-2)).toEqual([
      "navigation-blocked:blocked_navigation",
      "failed:offline",
    ]);
  });

  it("obeys only its parent page, at the Player origin", () => {
    const h = harness(pagePlan);
    load(frames()[0]);
    h.command("dispose", {}, ORIGIN);
    h.command("dispose", h.parent, "null");
    expect(frames()).toHaveLength(1);
    h.command("dispose");
    expect(frames()).toHaveLength(0);
  });
});

describe("YouTube container", () => {
  const plan: FramePlan = {
    kind: "youtube",
    token: TOKEN,
    src: `https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?enablejsapi=1&origin=${encodeURIComponent(ORIGIN)}`,
    origin: ORIGIN,
    muted: false,
    volume: 70,
  };
  const YT = "https://www.youtube-nocookie.com";
  const sent = (spy: ReturnType<typeof vi.fn>) =>
    spy.mock.calls.map(([data, origin]) => {
      expect(origin).toBe(YT);
      const message = JSON.parse(data as string) as {
        event: string;
        func?: string;
        args?: unknown[];
      };
      return message.func
        ? `${message.func}${message.args?.length ? `(${String(message.args)})` : ""}`
        : message.event;
    });

  it("speaks the IFrame API protocol and reports readiness and completion", () => {
    vi.useFakeTimers();
    const h = harness(plan);
    const [frame] = frames();
    expect(frame!.getAttribute("sandbox")).toBe(
      "allow-scripts allow-same-origin",
    );
    expect(frame!.getAttribute("allow")).toBe("autoplay; encrypted-media");
    const spy = vi.fn();
    Object.defineProperty(frame!.contentWindow!, "postMessage", { value: spy });
    frame!.dispatchEvent(new Event("load"));
    vi.advanceTimersByTime(500);
    expect(sent(spy)).toEqual(["listening", "listening", "listening"]);

    // Messages from anywhere but the embed are ignored.
    h.fromFrame(
      frame!,
      JSON.stringify({ event: "onReady" }),
      "https://evil.example",
    );
    expect(h.events()).toEqual([]);

    spy.mockClear();
    h.fromFrame(frame!, JSON.stringify({ event: "onReady" }), YT);
    expect(sent(spy)).toEqual([
      "addEventListener(onStateChange)",
      "addEventListener(onError)",
      "mute",
      "pauseVideo",
    ]);
    expect(h.events()).toEqual(["stream-ready", "loaded"]);
    vi.advanceTimersByTime(1000);
    expect(sent(spy)).toHaveLength(4);

    spy.mockClear();
    h.command("show");
    h.command("unmute");
    expect(sent(spy)).toEqual([
      "mute",
      "playVideo",
      "unMute",
      "setVolume(70)",
      "playVideo",
    ]);
    h.fromFrame(
      frame!,
      JSON.stringify({ event: "onStateChange", info: 0 }),
      YT,
    );
    h.fromFrame(
      frame!,
      JSON.stringify({ event: "infoDelivery", info: { playerState: 0 } }),
      YT,
    );
    expect(h.events()).toEqual(["stream-ready", "loaded", "media-ended"]);
    vi.useRealTimers();
  });

  it("keeps playing muted when the browser refuses audible playback", () => {
    const h = harness(plan);
    const [frame] = frames();
    const spy = vi.fn();
    Object.defineProperty(frame!.contentWindow!, "postMessage", { value: spy });
    h.fromFrame(frame!, JSON.stringify({ event: "onReady" }), YT);
    h.command("show");
    h.command("unmute");
    spy.mockClear();
    h.fromFrame(
      frame!,
      JSON.stringify({ event: "onStateChange", info: 2 }),
      YT,
    );
    expect(sent(spy)).toEqual(["mute", "playVideo"]);
    spy.mockClear();
    h.command("unmute");
    expect(sent(spy)).toEqual(["mute", "playVideo"]);
  });

  it("reports player errors, including refused embeds, once", () => {
    const h = harness(plan);
    const [frame] = frames();
    Object.defineProperty(frame!.contentWindow!, "postMessage", {
      value: vi.fn(),
    });
    h.fromFrame(frame!, JSON.stringify({ event: "onError", info: 153 }), YT);
    h.fromFrame(frame!, JSON.stringify({ event: "onError", info: 150 }), YT);
    h.fromFrame(frame!, "{not json", YT);
    h.fromFrame(frame!, "x".repeat(70_000), YT);
    expect(h.events()).toEqual(["failed:youtube_153"]);
  });
});

describe("load settling", () => {
  beforeEach(() => vi.useFakeTimers());
  it("treats a violation that follows the error document's load as a block", () => {
    const h = harness(pagePlan);
    frames()[0]!.dispatchEvent(new Event("load"));
    violation();
    vi.advanceTimersByTime(LOAD_SETTLE_MS);
    expect(h.events()).toEqual(["navigation-blocked:blocked_navigation"]);
  });
});

describe("frame address", () => {
  it("loads only absolute http(s) pages and the privacy-enhanced YouTube embed", () => {
    expect(frameAddress(pagePlan)).toBe(pagePlan.src);
    for (const src of [
      "javascript:alert(1)",
      "data:text/html,x",
      "/player/remote-web/" + "0".repeat(32),
      "https:/missing-slash",
    ])
      expect(frameAddress({ ...pagePlan, src })).toBeNull();
    const youtube = {
      kind: "youtube",
      token: "1".repeat(32),
      src: "https://www.youtube-nocookie.com/embed/M7lc1UVf-VE?enablejsapi=1",
      origin: "https://player.example",
      muted: true,
      volume: 0,
    } as const;
    expect(frameAddress(youtube)).toBe(youtube.src);
    expect(
      frameAddress({ ...youtube, src: "https://evil.example/embed/x" }),
    ).toBeNull();
  });

  it("reports bad content instead of loading a refused address", () => {
    const h = harness({ ...pagePlan, src: "javascript:alert(1)" });
    expect(frames()).toEqual([]);
    expect(h.events()).toEqual(["failed:bad_content"]);
  });
});
