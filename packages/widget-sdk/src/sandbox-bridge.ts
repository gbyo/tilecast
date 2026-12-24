/**
 * The sandboxed Widget bridge: the narrow message protocol between a host
 * document and an external Widget running in a sandboxed browsing context.
 *
 * Security shape, fixed for the 5c spike and measured by the harness in
 * `test/sandbox-harness/`:
 *
 * - The frame is sandboxed with exactly `allow-scripts`: no same-origin
 *   access, no forms, no popups, no downloads, no pointer lock, no
 *   top navigation.
 * - Traffic crosses a `MessageChannel` bound to the original frame
 *   document, never the shared window bus. The bootstrap announces its
 *   document with a hello; the parent answers once with `init` and the
 *   frame's port. A reload or navigation destroys the document's port,
 *   and the parent never sends the channel to a newly loaded document,
 *   so the connection dies with the document it was bound to.
 * - The hello is authenticated before the transfer: it must come from
 *   the placement's own frame window, from the opaque origin `"null"`
 *   every sandboxed frame posts as (hosted or inline: the sandbox
 *   never grants `allow-same-origin`), and it must echo the per-attach
 *   token the parent bound to that document — in the frame URL
 *   fragment for hosted documents, interpolated for inline ones. A
 *   substituted document cannot hello its way to the init it never
 *   received.
 * - Every placement also mints a 128-bit nonce. The parent sends it with
 *   `init`; the frame echoes it on every report, and the parent drops
 *   anything that does not match. A stale or foreign frame cannot drive
 *   another placement's state.
 * - Every input carries a revision, starting at 1 per attach. The frame
 *   assigns it to the element (the same `Symbol.for` key WidgetMount
 *   uses, so SDK-built Widgets announce with it), drops element events
 *   from an older revision, and echoes it on every report; the parent
 *   drops reports from an older revision. A slow asynchronous Widget
 *   can never settle a previous input after an update.
 * - The parent sends only the Widget contract: bounded config, prepared
 *   data documents, host-authorized media URIs, and a serializable
 *   context snapshot. No credentials, no storage handles, no host
 *   capabilities cross the bridge in either direction.
 * - The frame sends only lifecycle states. Reasons and codes pass
 *   through the same bounded-code rules as trusted Widgets, so a
 *   compromised bundle cannot smuggle markup or unbounded text into
 *   host-rendered UI.
 * - Protocol 2 adds visitor input for a Widget that a visitor can use.
 *   The hello stays on protocol 1 and lists 2 in `supports`, so each
 *   side works with an older other side. The frame gets input as
 *   messages: it never gets a pointer or a key event. It can answer with
 *   an event name and a record ID, its view, or a request for the
 *   keyboard. The host decides what each of them does, if anything.
 *
 * This module is pure: no DOM, no network. Both sides of the bridge and
 * the unit tests share it.
 */
import { boundedCode } from "./identity.ts";
import {
  parseWidgetAction,
  parseWidgetTextRequest,
  parseWidgetView,
  type WidgetAction,
  type WidgetInput,
  type WidgetInteraction,
  type WidgetTextRequest,
} from "./input.ts";
import type { WidgetMountState } from "./mount.ts";
import type { WidgetDataDocument, WidgetResources } from "./resources.ts";

/** Wire protocol tag. Bumped only with a frame bootstrap both sides ship. */
export const SANDBOX_BRIDGE_PROTOCOL = "tilecast.widget.bridge/1";
/** Protocol 1 with visitor input. The hello of the frame offers it. */
export const SANDBOX_INPUT_PROTOCOL = "tilecast.widget.bridge/2";

export type SandboxBridgeProtocol =
  typeof SANDBOX_BRIDGE_PROTOCOL | typeof SANDBOX_INPUT_PROTOCOL;

/** The exact `sandbox` attribute the executor sets. No more tokens. */
export const SANDBOX_FRAME_TOKENS = "allow-scripts";

/**
 * Outbound payload ceiling. Prepared documents are already bounded
 * server-side; this is defense in depth against a host bug handing the
 * bridge an unbounded object.
 */
export const MAX_BRIDGE_MESSAGE_BYTES = 4 * 1024 * 1024;

/** A media URI the host authorized for one declared variant. */
export interface SandboxMediaGrant {
  readonly assetId: string;
  readonly variantId: string;
  readonly uri: string;
  /**
   * The granted bytes, for hosts whose media route an opaque frame cannot
   * reach (the Browser Player's service worker never controls a sandboxed
   * document). The frame mints its own object URL for it, so no network
   * source is needed. Absent means the frame loads `uri`.
   */
  readonly blob?: Blob;
}

/** The Widget contract, frozen for one frame lifetime or one update. */
export interface SandboxSnapshot {
  readonly component: {
    readonly type: string;
    readonly version: number;
    readonly config: unknown;
  };
  /** Declared data-source IDs to their prepared documents. */
  readonly documents: Readonly<Record<string, WidgetDataDocument>>;
  /** One grant per declared media variant. */
  readonly media: readonly SandboxMediaGrant[];
  readonly context: SandboxContextSnapshot;
}

/** The serializable half of WidgetContext, plus the clock projection. */
export interface SandboxContextSnapshot {
  /** Frame wall time is `Date.now() + wallClockOffsetMs`. */
  readonly wallClockOffsetMs: number;
  readonly locale: string;
  readonly timeZone: string;
  readonly hourCycle: "locale" | "h12" | "h23";
  readonly theme: {
    readonly scheme: "light" | "dark";
    readonly background: string;
    readonly foreground: string;
    readonly accent: string;
  };
  readonly reducedMotion: boolean;
  readonly mode: "playback" | "preview";
  /** Protocol 2, for a placement that a visitor can use. */
  readonly interaction?: WidgetInteraction;
}

export type ParentToFrameKind = "init" | "update" | "input" | "dispose";

export interface ParentToFrameMessage {
  readonly protocol: SandboxBridgeProtocol;
  readonly nonce: string;
  readonly kind: ParentToFrameKind;
  /** Input revision: 1 on `init`, bumped on every in-place `update`. */
  readonly revision: number;
  readonly snapshot?: SandboxSnapshot;
  /** Protocol 2, on `input`. */
  readonly input?: WidgetInput;
}

/**
 * The frame bootstrap's announcement, posted on the window bus before it
 * holds the port. The parent answers at most once per attach, after the
 * executor checks the event source, the expected origin, and — for
 * inline documents — the token.
 */
export interface FrameHelloMessage {
  readonly protocol: typeof SANDBOX_BRIDGE_PROTOCOL;
  readonly kind: "frame-hello";
  readonly helloToken: string;
  /** The newest protocol that both sides know. */
  readonly offers: SandboxBridgeProtocol;
}

/** Parse one hello body. Anything malformed answers null. */
export function parseFrameHello(data: unknown): FrameHelloMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const hello = data as Partial<FrameHelloMessage> & { supports?: unknown };
  if (hello.protocol !== SANDBOX_BRIDGE_PROTOCOL) return null;
  if (hello.kind !== "frame-hello") return null;
  if (typeof hello.helloToken !== "string") return null;
  return {
    protocol: SANDBOX_BRIDGE_PROTOCOL,
    kind: "frame-hello",
    helloToken: hello.helloToken,
    offers:
      Array.isArray(hello.supports) &&
      hello.supports.includes(SANDBOX_INPUT_PROTOCOL)
        ? SANDBOX_INPUT_PROTOCOL
        : SANDBOX_BRIDGE_PROTOCOL,
  };
}

export interface FrameStateReport {
  readonly protocol: SandboxBridgeProtocol;
  readonly nonce: string;
  /** Echo of the input revision the frame applied for this report. */
  readonly revision: number;
  readonly state: WidgetMountState;
}

/** 128 bits of base64url. Throws when no secure RNG is available. */
export function createBridgeNonce(): string {
  const bytes = new Uint8Array(16);
  const crypto = globalThis.crypto;
  if (!crypto?.getRandomValues) {
    throw new Error("sandbox bridge requires crypto.getRandomValues");
  }
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

export interface DeclaredWidgetInputs {
  readonly dataSources: readonly string[];
  readonly media: ReadonlyArray<{ assetId: string; variantId: string }>;
}

/**
 * Freeze the declared slice of a resources object for one bridge send.
 * Undeclared documents and variants never cross, even when the host
 * object could answer them.
 */
export function snapshotDeclaredResources(
  resources: WidgetResources,
  declared: DeclaredWidgetInputs,
): Pick<SandboxSnapshot, "documents" | "media"> {
  const documents: Record<string, WidgetDataDocument> = {};
  for (const id of declared.dataSources) {
    const document = resources.dataDocument(id);
    if (document !== null) documents[id] = document;
  }
  const media: SandboxMediaGrant[] = [];
  for (const ref of declared.media) {
    const uri = resources.media(ref.assetId, ref.variantId);
    if (uri !== null) {
      media.push({ assetId: ref.assetId, variantId: ref.variantId, uri });
    }
  }
  return { documents, media };
}

/**
 * Enforce the outbound byte ceiling. Messages cross by structured clone,
 * which rejects unserializable values (functions, symbols) instead of
 * silently dropping them.
 */
export function assertBridgeMessageSize(message: unknown): void {
  const encoded = JSON.stringify(message);
  if (encoded === undefined || encoded.length > MAX_BRIDGE_MESSAGE_BYTES) {
    throw new Error(
      `sandbox bridge message is over the ${MAX_BRIDGE_MESSAGE_BYTES} byte limit`,
    );
  }
}

export interface FrameMessageEvent {
  readonly origin: string;
  readonly data: unknown;
}

/**
 * Parse one inbound frame message. Anything from a non-opaque origin,
 * any protocol, nonce, or revision mismatch, or any malformed body
 * answers null: the caller drops it without touching placement state.
 */
export function parseFrameMessage(
  event: FrameMessageEvent,
  nonce: string,
  revision: number,
): FrameStateReport | null {
  if (event.origin !== "null") return null;
  return parseFrameReport(event.data, nonce, revision);
}

/**
 * Parse one report body without an origin check. Port traffic carries no
 * origin — the transferred port is the authentication — so the executor
 * parses what its own port delivers and still drops anything malformed,
 * nonce-mismatched, or reported for a superseded input revision.
 */
export function parseFrameReport(
  data: unknown,
  nonce: string,
  revision: number,
  protocol: SandboxBridgeProtocol = SANDBOX_BRIDGE_PROTOCOL,
): FrameStateReport | null {
  if (typeof data !== "object" || data === null) return null;
  const report = data as Partial<FrameStateReport>;
  if (report.protocol !== protocol) return null;
  if (typeof report.nonce !== "string" || report.nonce !== nonce) {
    return null;
  }
  if (report.revision !== revision) return null;
  const state = report.state;
  if (typeof state !== "object" || state === null) return null;
  const kind = (state as Partial<WidgetMountState>).state;
  if (kind === "ready") {
    return {
      protocol,
      nonce,
      revision,
      state: { state: "ready" },
    };
  }
  if (kind === "empty") {
    return {
      protocol,
      nonce,
      revision,
      state: {
        state: "empty",
        reason: boundedCode(
          (state as { reason?: unknown }).reason,
          "unspecified",
        ),
      },
    };
  }
  if (kind === "error") {
    return {
      protocol,
      nonce,
      revision,
      state: {
        state: "error",
        code: boundedCode((state as { code?: unknown }).code, "frame_error"),
      },
    };
  }
  return null;
}

/** What a visitor did in the frame, in its bounded shape. */
export type FrameVisitorMessage =
  | { readonly action: WidgetAction }
  | { readonly view: unknown }
  | { readonly textRequest: WidgetTextRequest };

/**
 * Parse one visitor message of protocol 2. It passes the same rules as the
 * event of a trusted Widget, so a frame can say no more than one can.
 */
export function parseFrameVisitorMessage(
  data: unknown,
  nonce: string,
  revision: number,
): FrameVisitorMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const message = data as Record<string, unknown>;
  if (message.protocol !== SANDBOX_INPUT_PROTOCOL) return null;
  if (message.nonce !== nonce || message.revision !== revision) return null;
  if (message.action !== undefined) {
    const action = parseWidgetAction(message.action);
    return action && { action };
  }
  if (message.view !== undefined) {
    const view = parseWidgetView(message.view);
    return view === undefined ? null : { view };
  }
  const textRequest = parseWidgetTextRequest(message.textRequest);
  return textRequest && { textRequest };
}
