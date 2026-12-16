/**
 * The bounded messages between the Player page and a remote web container,
 * and the part of the YouTube IFrame Player API protocol the container reads.
 */
export const EVENT_TYPE = "tc-remote-web-event";
export const COMMAND_TYPE = "tc-remote-web-command";

export type FrameEventKind =
  "stream-ready" | "loaded" | "navigation-blocked" | "failed" | "media-ended";

export type FrameCommand =
  "show" | "hide" | "mute" | "unmute" | "reload" | "dispose";

const EVENT_KINDS = new Set<string>([
  "stream-ready",
  "loaded",
  "navigation-blocked",
  "failed",
  "media-ended",
]);
const CODE = /^[a-z0-9_]{1,48}$/;

export interface FrameEvent {
  token: string;
  kind: FrameEventKind;
  code?: string;
  /** With `loaded`: the container saw only its frame's `load` event. */
  presentation?: "unverifiable";
}

/** A container event, or null for anything else. */
export function frameEvent(data: unknown): FrameEvent | null {
  if (!data || typeof data !== "object") return null;
  const value = data as Record<string, unknown>;
  if (value["type"] !== EVENT_TYPE) return null;
  const { token, kind, code, presentation } = value;
  if (typeof token !== "string" || !/^[a-f0-9]{32}$/.test(token)) return null;
  if (typeof kind !== "string" || !EVENT_KINDS.has(kind)) return null;
  if (code !== undefined && (typeof code !== "string" || !CODE.test(code)))
    return null;
  if (
    presentation !== undefined &&
    (presentation !== "unverifiable" || kind !== "loaded")
  )
    return null;
  return {
    token,
    kind: kind as FrameEventKind,
    ...(code !== undefined ? { code: code as string } : {}),
    ...(presentation !== undefined ? { presentation } : {}),
  };
}

export type YouTubeMessage =
  | { kind: "ready" }
  | { kind: "state"; state: number }
  | { kind: "error"; code: number }
  | { kind: "other" };

/**
 * Reads one message from the embed. The player sends JSON strings; only the
 * event name, the player state and the error code are used.
 */
export function youtubeMessage(data: unknown): YouTubeMessage | null {
  if (typeof data !== "string" || data.length > 65_536) return null;
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const message = value as Record<string, unknown>;
  const info = message["info"];
  switch (message["event"]) {
    case "onReady":
      return { kind: "ready" };
    case "onStateChange":
      return typeof info === "number" && Number.isInteger(info)
        ? { kind: "state", state: info }
        : { kind: "other" };
    case "onError":
      return typeof info === "number" &&
        Number.isInteger(info) &&
        info >= 0 &&
        info < 10_000
        ? { kind: "error", code: info }
        : { kind: "other" };
    case "infoDelivery": {
      const state =
        info && typeof info === "object"
          ? (info as Record<string, unknown>)["playerState"]
          : undefined;
      return typeof state === "number" && Number.isInteger(state)
        ? { kind: "state", state }
        : { kind: "other" };
    }
    default:
      return typeof message["event"] === "string" ? { kind: "other" } : null;
  }
}
