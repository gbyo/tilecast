/**
 * Browser remote web surfaces: what an isolation document for one Website or
 * YouTube surface contains, and the policy it is served with.
 *
 * The Player shell frames nothing but its own grant routes, so a Widget or
 * Plugin frame cannot navigate itself to another origin. A remote page
 * therefore never sits in the shell: the Runtime opens a single-use container
 * document below REMOTE_WEB_ROUTE, and the service worker serves it with a
 * Content-Security-Policy whose frame-src names only this surface's exact
 * hosts. The browser itself then refuses every other main-frame navigation
 * and redirect of the page. Nothing here is read from a URL: the plan travels
 * from the Host to the worker, never through the container's address.
 *
 * Pure: the Host and the worker both import it.
 */
import type {
  RemoteWebContentV1,
  RemoteWebPageContentV1,
  RemoteWebSurfaceSpecV1,
  RemoteWebYouTubeContentV1,
} from "@tilecast/player-runtime/host-contract";

export const REMOTE_WEB_ROUTE = "/player/remote-web/";
export const REMOTE_WEB_ROUTE_PATTERN =
  /^\/player\/remote-web\/([a-f0-9]{32})$/;
/** The container's script, a cached shell file. */
export const REMOTE_WEB_SCRIPT = "/player/remote-web.js";
/** Live surfaces at once, as on the native hosts. */
export const MAX_SURFACES = 4;
export const MAX_URL = 2048;
export const MAX_HOSTS = 25;
const YOUTUBE_ORIGIN = "https://www.youtube-nocookie.com";
const YOUTUBE_HOSTS = [YOUTUBE_ORIGIN, "https://www.youtube.com"];

/** Why a surface is refused. Stable tokens, reported as website failures. */
export const BAD_CONTENT = "bad_content";
export const UNSUPPORTED_DATA_POLICY = "unsupported_data_policy";
export const UNSUPPORTED_USER_AGENT = "unsupported_user_agent";
export const UNSUPPORTED_SCROLL = "unsupported_scroll";

/** What the container builds. Serialized into the container document. */
export type FramePlan =
  | {
      kind: "page";
      token: string;
      src: string;
      /** Sandbox tokens for the page frame. Never empty: always sandboxed. */
      sandbox: string;
      /** The page never sees or writes the browser profile's data. */
      credentialless: boolean;
      zoomPercent: number;
      background: string;
    }
  | {
      kind: "youtube";
      token: string;
      src: string;
      origin: string;
      muted: boolean;
      volume: number;
    };

export interface ContainerResponse {
  html: string;
  headers: Record<string, string>;
}

/** What the browser offers, measured once by the Host. */
export interface BrowserFeatures {
  credentialless: boolean;
}

/** A DNS name or IPv4 address. No port, no wildcard, nothing that ends a CSP source. */
const HOST =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const PLAYLIST_ID = /^[A-Za-z0-9_-]{2,64}$/;
const LANGUAGE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/;
const COLOR = /^#[0-9a-fA-F]{3,8}$|^[a-z]{3,20}$/;

export function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Validates a surface spec against what the Browser can enforce, and plans
 * its container. Refuses a policy the Browser cannot honor instead of
 * presenting the page under weaker rules.
 */
export function planSurface(
  spec: Pick<RemoteWebSurfaceSpecV1, "content">,
  token: string,
  origin: string,
  features: BrowserFeatures,
):
  | { ok: true; plan: FramePlan; frameSources: string[] }
  | { ok: false; code: string } {
  const content: RemoteWebContentV1 = spec.content;
  if (content?.kind === "page") return planPage(content, token, features);
  if (content?.kind === "youtube") return planYouTube(content, token, origin);
  return { ok: false, code: BAD_CONTENT };
}

function planPage(
  content: RemoteWebPageContentV1,
  token: string,
  features: BrowserFeatures,
): ReturnType<typeof planSurface> {
  let url: URL;
  try {
    url = new URL(content.url);
  } catch {
    return { ok: false, code: BAD_CONTENT };
  }
  if (
    content.url.length > MAX_URL ||
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    url.port ||
    !HOST.test(url.hostname)
  )
    return { ok: false, code: BAD_CONTENT };
  const hosts = new Set([url.hostname]);
  if (!Array.isArray(content.allowedHosts))
    return { ok: false, code: BAD_CONTENT };
  for (const host of content.allowedHosts) {
    if (typeof host !== "string" || !HOST.test(host))
      return { ok: false, code: BAD_CONTENT };
    hosts.add(host);
  }
  if (hosts.size > MAX_HOSTS + 1) return { ok: false, code: BAD_CONTENT };
  // A cross-origin frame's user agent and scroll position belong to the
  // page; the Browser cannot set them, so it does not pretend to.
  if (content.userAgent) return { ok: false, code: UNSUPPORTED_USER_AGENT };
  if (content.scrollX || content.scrollY)
    return { ok: false, code: UNSUPPORTED_SCROLL };
  // `first_and_third_party` follows the browser's normal rules. The other
  // policies require that the page keep nothing in the browser profile:
  // a credentialless frame starts from no data and its data never reaches
  // the profile. The browser discards it when the Player page closes.
  const credentialless = content.cookiePolicy !== "first_and_third_party";
  if (
    content.cookiePolicy !== "first_and_third_party" &&
    content.cookiePolicy !== "first_party" &&
    content.cookiePolicy !== "disabled"
  )
    return { ok: false, code: BAD_CONTENT };
  if (credentialless && !features.credentialless)
    return { ok: false, code: UNSUPPORTED_DATA_POLICY };
  // Never allow-popups, allow-modals, allow-downloads or any top or
  // ancestor navigation. Without DOM storage the page gets an opaque
  // origin, so no storage API works at all.
  const sandbox = [
    ...(content.javascriptEnabled ? ["allow-scripts"] : []),
    ...(content.domStorageEnabled ? ["allow-same-origin"] : []),
    "allow-forms",
  ].join(" ");
  const zoom = Number(content.zoomPercent);
  if (!Number.isFinite(zoom) || zoom < 25 || zoom > 500)
    return { ok: false, code: BAD_CONTENT };
  const background = COLOR.test(content.backgroundColor ?? "")
    ? content.backgroundColor
    : "#000";
  const scheme = url.protocol;
  return {
    ok: true,
    plan: {
      kind: "page",
      token,
      src: url.href,
      sandbox,
      credentialless,
      zoomPercent: zoom,
      background,
    },
    frameSources: [...hosts].map((host) => `${scheme}//${host}`),
  };
}

function planYouTube(
  content: RemoteWebYouTubeContentV1,
  token: string,
  origin: string,
): ReturnType<typeof planSurface> {
  const video = content.videoId;
  const playlist = content.playlistId;
  if ((video === null) === (playlist === null))
    return { ok: false, code: BAD_CONTENT };
  if (video !== null && !YOUTUBE_ID.test(video))
    return { ok: false, code: BAD_CONTENT };
  if (playlist !== null && !PLAYLIST_ID.test(playlist))
    return { ok: false, code: BAD_CONTENT };
  const start = Math.max(0, Math.floor(Number(content.startSeconds) || 0));
  const end =
    content.endSeconds === null ? null : Math.floor(Number(content.endSeconds));
  if (end !== null && (!Number.isFinite(end) || end <= start))
    return { ok: false, code: BAD_CONTENT };
  const params = new URLSearchParams();
  // The IFrame Player API: messages go to `origin`, this Player's origin,
  // and YouTube identifies the embedding site by it and the Referer.
  params.set("enablejsapi", "1");
  params.set("origin", origin);
  params.set("autoplay", "0");
  params.set("mute", "1");
  params.set("playsinline", "1");
  params.set("controls", content.controls ? "1" : "0");
  params.set("rel", "0");
  params.set("disablekb", "1");
  params.set("fs", "0");
  params.set("cc_load_policy", content.captions ? "1" : "0");
  if (content.captions && LANGUAGE.test(content.captionLanguage))
    params.set("cc_lang_pref", content.captionLanguage);
  if (start > 0) params.set("start", String(start));
  if (end !== null) params.set("end", String(end));
  let src: string;
  if (playlist !== null) {
    params.set("listType", "playlist");
    params.set("list", playlist);
    if (content.loop) params.set("loop", "1");
    src = `${YOUTUBE_ORIGIN}/embed?${params}`;
  } else {
    if (content.loop) {
      params.set("loop", "1");
      params.set("playlist", video!);
    }
    src = `${YOUTUBE_ORIGIN}/embed/${video}?${params}`;
  }
  const volume = Math.min(
    100,
    Math.max(0, Math.round(Number(content.volume) || 0)),
  );
  return {
    ok: true,
    plan: { kind: "youtube", token, src, origin, muted: content.muted, volume },
    frameSources: YOUTUBE_HOSTS,
  };
}

/**
 * The container document and its headers. frame-src is the whole navigation
 * policy; the container runs only the cached Host script and reads its plan
 * from a data block, never from its address.
 */
export function containerResponse(
  plan: FramePlan,
  frameSources: readonly string[],
): ContainerResponse {
  if (!frameSources.every(validFrameSource))
    throw new Error("invalid frame source");
  const youtube = plan.kind === "youtube";
  const policy = [
    "default-src 'none'",
    `script-src 'self'`,
    `frame-src ${frameSources.join(" ")}`,
    "frame-ancestors 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join("; ");
  const delegated = youtube ? `(self "${YOUTUBE_ORIGIN}")` : "(self)";
  const permissions = [
    `autoplay=${delegated}`,
    `encrypted-media=${delegated}`,
    "camera=()",
    "microphone=()",
    "geolocation=()",
    "display-capture=()",
    "fullscreen=()",
    "payment=()",
    "usb=()",
    "serial=()",
    "hid=()",
    "bluetooth=()",
    "screen-wake-lock=()",
    "publickey-credentials-get=()",
    "clipboard-read=()",
    "clipboard-write=()",
  ].join(", ");
  // YouTube refuses an embed without the embedding origin (error 153);
  // a Website gets no Referer, as on the native Players.
  const referrer = youtube ? "strict-origin-when-cross-origin" : "no-referrer";
  const data = JSON.stringify(plan).replace(/</g, "\\u003c");
  const html =
    `<!doctype html><html><head><meta charset="utf-8"></head><body>` +
    `<script type="application/json" id="tc-remote-web">${data}</script>` +
    `<script src="${REMOTE_WEB_SCRIPT}"></script></body></html>`;
  return {
    html,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": policy,
      "Permissions-Policy": permissions,
      "Referrer-Policy": referrer,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    },
  };
}

const SANDBOX_TOKENS = new Set([
  "allow-scripts",
  "allow-same-origin",
  "allow-forms",
]);
const SOURCE = /^(https?):\/\/(.+)$/;
const ORIGIN = /^https?:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?$/;

/** A frame-src source this module produced: a scheme and an exact host. */
export function validFrameSource(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = SOURCE.exec(value);
  return !!match && HOST.test(match[2]!);
}

/**
 * Checks a plan received by the worker before it shapes a response header
 * or document: the same bounds planSurface applies, so nothing outside them
 * can reach a container.
 */
export function validFramePlan(
  value: unknown,
  token: string,
  sources: unknown,
): value is FramePlan {
  if (!value || typeof value !== "object") return false;
  if (
    !Array.isArray(sources) ||
    sources.length < 1 ||
    sources.length > MAX_HOSTS + 1 ||
    !sources.every(validFrameSource)
  )
    return false;
  const plan = value as Record<string, unknown>;
  if (plan["token"] !== token || typeof plan["src"] !== "string") return false;
  let src: URL;
  try {
    src = new URL(plan["src"]);
  } catch {
    return false;
  }
  if (plan["src"].length > MAX_URL + 512) return false;
  if (plan["kind"] === "page") {
    const sandbox = plan["sandbox"];
    return (
      Object.keys(plan).length === 7 &&
      sources.includes(`${src.protocol}//${src.hostname}`) &&
      !src.port &&
      !src.username &&
      !src.password &&
      typeof sandbox === "string" &&
      sandbox.split(" ").every((t) => SANDBOX_TOKENS.has(t)) &&
      typeof plan["credentialless"] === "boolean" &&
      typeof plan["zoomPercent"] === "number" &&
      plan["zoomPercent"] >= 25 &&
      plan["zoomPercent"] <= 500 &&
      typeof plan["background"] === "string" &&
      COLOR.test(plan["background"])
    );
  }
  if (plan["kind"] === "youtube") {
    const volume = plan["volume"];
    return (
      Object.keys(plan).length === 6 &&
      src.origin === YOUTUBE_ORIGIN &&
      src.pathname.startsWith("/embed") &&
      sources.length === YOUTUBE_HOSTS.length &&
      YOUTUBE_HOSTS.every((host) => sources.includes(host)) &&
      typeof plan["origin"] === "string" &&
      ORIGIN.test(plan["origin"]) &&
      typeof plan["muted"] === "boolean" &&
      typeof volume === "number" &&
      volume >= 0 &&
      volume <= 100
    );
  }
  return false;
}
