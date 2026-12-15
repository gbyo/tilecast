/**
 * The container document's script (served as /player/remote-web.js). It
 * builds one sandboxed page frame, or one YouTube embed it drives through
 * the IFrame Player API's message protocol, and reports what the browser lets
 * it observe to the Player page. It runs no third-party code: the YouTube
 * script never loads in a document of the Player's origin.
 *
 * Inbound commands are accepted only from the Player page (the parent, same
 * origin). Outbound events go only to that origin.
 */
import type { FramePlan } from "./plan";
import {
  COMMAND_TYPE,
  EVENT_TYPE,
  youtubeMessage,
  type FrameCommand,
  type FrameEventKind,
} from "./messages";

const LISTEN_INTERVAL_MS = 250;

type Send = (
  kind: FrameEventKind,
  code?: string,
  presentation?: "unverifiable",
) => void;
/**
 * How long a committed load waits for this document's policy to report a
 * refused redirect. Chromium can deliver that violation after the error
 * document's load event.
 */
export const LOAD_SETTLE_MS = 300;

/**
 * The address a frame may load. The worker validated the plan before it
 * served this document, and this document's policy refuses script URLs;
 * the container still refuses anything but an absolute http(s) address
 * (and, for YouTube, the privacy-enhanced embed) on its own.
 */
export function frameAddress(plan: FramePlan): string | null {
  const src = typeof plan?.src === "string" ? plan.src : "";
  const pattern =
    plan?.kind === "youtube"
      ? /^https:\/\/www\.youtube-nocookie\.com\/embed[/?]/
      : /^https?:\/\/[^/?#\s]+/i;
  if (!pattern.test(src)) return null;
  try {
    const url = new URL(src);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return src;
  } catch {
    return null;
  }
}

export function startContainer(
  plan: FramePlan,
  win: Window = window,
  doc: Document = document,
): () => void {
  const address = frameAddress(plan);
  if (address === null) {
    win.parent.postMessage(
      {
        type: EVENT_TYPE,
        token: plan?.token,
        kind: "failed",
        code: "bad_content",
      },
      win.location.origin,
    );
    return () => undefined;
  }
  plan = { ...plan, src: address };
  const root = doc.documentElement;
  for (const element of [root, doc.body]) {
    element.style.margin = "0";
    element.style.width = "100%";
    element.style.height = "100%";
    element.style.overflow = "hidden";
    element.style.background = plan.kind === "page" ? plan.background : "#000";
  }
  const send: Send = (kind, code, presentation) =>
    win.parent.postMessage(
      {
        type: EVENT_TYPE,
        token: plan.token,
        kind,
        ...(code ? { code } : {}),
        ...(presentation ? { presentation } : {}),
      },
      win.location.origin,
    );
  const driver =
    plan.kind === "page"
      ? pageDriver(plan, win, doc, send)
      : youtubeDriver(plan, win, doc, send);
  const onCommand = (event: MessageEvent) => {
    if (event.source !== win.parent || event.origin !== win.location.origin)
      return;
    const data = event.data as {
      type?: unknown;
      token?: unknown;
      command?: unknown;
    };
    if (data?.type !== COMMAND_TYPE || data.token !== plan.token) return;
    driver.command(data.command as FrameCommand);
  };
  win.addEventListener("message", onCommand);
  return () => {
    win.removeEventListener("message", onCommand);
    driver.command("dispose");
  };
}

interface Driver {
  command(command: FrameCommand): void;
}

function styleFrame(frame: HTMLIFrameElement, zoomPercent = 100): void {
  const scale = zoomPercent / 100;
  frame.style.border = "0";
  frame.style.display = "block";
  frame.style.position = "absolute";
  frame.style.left = "0";
  frame.style.top = "0";
  frame.style.width = `${100 / scale}%`;
  frame.style.height = `${100 / scale}%`;
  frame.style.transformOrigin = "0 0";
  if (scale !== 1) frame.style.transform = `scale(${scale})`;
}

/**
 * A Website. The page frame is sandboxed with the plan's tokens and confined
 * to the plan's hosts by this document's frame-src. A load event says only
 * that a document committed: a page that refuses framing commits the engine's
 * error document and fires it too, and the browser does not tell an embedder
 * which one it got. The only failure this document can observe is its own
 * policy refusing a navigation, so every load is reported as unverifiable:
 * attempted, never proven. YouTube's own onReady is real evidence.
 */
function pageDriver(
  plan: Extract<FramePlan, { kind: "page" }>,
  win: Window,
  doc: Document,
  send: Send,
): Driver {
  let current: HTMLIFrameElement | null = null;
  let pending: HTMLIFrameElement | null = null;
  let disposed = false;
  let loaded = false;
  let blocked = false;

  // This document's frame-src refused a navigation: the first load, a
  // redirect, or the live page leaving its hosts. The engine may show its
  // error document or cancel the navigation; either way it is reported now,
  // not on a load event that may never come.
  doc.addEventListener("securitypolicyviolation", (event) => {
    if (disposed || event.effectiveDirective !== "frame-src") return;
    if (pending) {
      // A reload went somewhere else: keep the shown page.
      pending.remove();
      pending = null;
      send("navigation-blocked", "blocked_navigation");
      return;
    }
    if (blocked) return;
    blocked = true;
    send("navigation-blocked", "blocked_navigation");
  });

  const create = (): HTMLIFrameElement => {
    const frame = doc.createElement("iframe");
    frame.setAttribute("sandbox", plan.sandbox);
    frame.setAttribute("allow", "");
    frame.referrerPolicy = "no-referrer";
    if (plan.credentialless) frame.setAttribute("credentialless", "");
    styleFrame(frame, plan.zoomPercent);
    return frame;
  };

  const open = (frame: HTMLIFrameElement, onLoad: () => void) => {
    frame.addEventListener("load", function listener() {
      // about:blank before the navigation starts does not count.
      if (frame.getAttribute("src") === null) return;
      frame.removeEventListener("load", listener);
      setTimeout(onLoad, LOAD_SETTLE_MS);
    });
    frame.src = new URL(plan.src, win.location.origin).toString();
  };

  const first = create();
  current = first;
  doc.body.append(first);
  open(first, () => {
    if (disposed || blocked) return;
    loaded = true;
    send("stream-ready");
    send("loaded", undefined, "unverifiable");
  });

  return {
    command(command) {
      if (disposed) return;
      if (command === "dispose") {
        disposed = true;
        pending?.remove();
        current?.remove();
        pending = current = null;
        return;
      }
      if (command !== "reload" || !loaded || blocked || pending) return;
      // A reload loads into a second frame and replaces the shown page only
      // when it committed within policy, so a failed reload keeps the last
      // page. Offline, the reload would commit the engine's error page.
      if (!win.navigator.onLine) {
        send("failed", "offline");
        return;
      }
      const next = create();
      next.style.visibility = "hidden";
      pending = next;
      doc.body.append(next);
      open(next, () => {
        if (disposed || pending !== next) return;
        pending = null;
        next.style.visibility = "";
        current?.remove();
        current = next;
        send("loaded", undefined, "unverifiable");
      });
    },
  };
}

/**
 * YouTube through the IFrame Player API's postMessage protocol. Only
 * messages from the embed's own window and origin are read, and only the
 * player state and error code in them. Readiness is the player's own
 * onReady, completion its ENDED state.
 */
function youtubeDriver(
  plan: Extract<FramePlan, { kind: "youtube" }>,
  win: Window,
  doc: Document,
  send: Send,
): Driver {
  const frame = doc.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
  frame.setAttribute("allow", "autoplay; encrypted-media");
  frame.referrerPolicy = "strict-origin-when-cross-origin";
  styleFrame(frame);
  let ready = false;
  let visible = false;
  let audible = false;
  let ended = false;
  let failed = false;
  let disposed = false;
  // The browser refused audible playback without a user gesture; the video
  // keeps playing muted rather than stopping.
  let audioBlocked = false;
  let unmutedAt = 0;
  let listening: ReturnType<typeof setInterval> | null = null;
  const youtubeOrigin = new URL(plan.src).origin;

  const post = (message: Record<string, unknown>) => {
    if (disposed || !frame.contentWindow) return;
    frame.contentWindow.postMessage(
      JSON.stringify({ ...message, id: plan.token, channel: "widget" }),
      youtubeOrigin,
    );
  };
  const call = (func: string, args: unknown[] = []) =>
    post({ event: "command", func, args });
  const apply = () => {
    if (!ready) return;
    // The author's mute always wins; otherwise the Runtime decides.
    if (audible && !plan.muted && !audioBlocked) {
      unmutedAt = Date.now();
      call("unMute");
      call("setVolume", [plan.volume]);
    } else call("mute");
    call(visible ? "playVideo" : "pauseVideo");
  };

  const onMessage = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow || event.origin !== youtubeOrigin)
      return;
    const message = youtubeMessage(event.data);
    if (!message || disposed) return;
    if (listening !== null) {
      clearInterval(listening);
      listening = null;
      call("addEventListener", ["onStateChange"]);
      call("addEventListener", ["onError"]);
    }
    if (message.kind === "ready" && !ready) {
      ready = true;
      apply();
      send("stream-ready");
      send("loaded");
    } else if (message.kind === "state" && message.state === 0 && !ended) {
      ended = true;
      send("media-ended");
    } else if (message.kind === "state" && message.state === 1) {
      ended = false;
    } else if (
      message.kind === "state" &&
      message.state === 2 &&
      visible &&
      unmutedAt !== 0 &&
      Date.now() - unmutedAt < 2_000
    ) {
      // Paused right after unmuting while it should play: autoplay policy.
      audioBlocked = true;
      unmutedAt = 0;
      apply();
    } else if (message.kind === "error" && !failed) {
      failed = true;
      send("failed", `youtube_${message.code}`);
    }
  };
  win.addEventListener("message", onMessage);
  frame.addEventListener("load", () => {
    if (disposed || listening !== null || ready) return;
    post({ event: "listening" });
    listening = setInterval(
      () => post({ event: "listening" }),
      LISTEN_INTERVAL_MS,
    );
  });
  frame.src = plan.src;
  doc.body.append(frame);

  return {
    command(command) {
      if (disposed) return;
      switch (command) {
        case "show":
          visible = true;
          break;
        case "hide":
          visible = false;
          break;
        case "mute":
          audible = false;
          break;
        case "unmute":
          audible = true;
          break;
        case "reload":
          return;
        case "dispose":
          disposed = true;
          if (listening !== null) clearInterval(listening);
          win.removeEventListener("message", onMessage);
          frame.remove();
          return;
      }
      apply();
    },
  };
}

/** Entry point of the served script. */
export function boot(win: Window = window, doc: Document = document): void {
  const data = doc.getElementById("tc-remote-web")?.textContent;
  if (!data) return;
  let plan: FramePlan;
  try {
    plan = JSON.parse(data) as FramePlan;
  } catch {
    return;
  }
  startContainer(plan, win, doc);
}
