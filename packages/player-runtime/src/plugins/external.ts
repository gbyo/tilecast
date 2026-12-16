import type { SurfaceGrant, SurfaceSlot } from "@tilecast/plugin-sdk/runtime";
import type { ExternalRuntimePluginV1 } from "../host/contract";
import { validateClaims, type ValidClaim, TIER_ORDER } from "./claims";

export {
  boundedPluginJSON,
  parseExternalEntry,
  PLUGIN_SURFACE_PROTOCOL,
  pluginFrameURI,
} from "./external-entry";
import { boundedPluginJSON, PLUGIN_SURFACE_PROTOCOL } from "./external-entry";

export interface ExternalSurfaceContext {
  wallClockOffsetMs: number;
  reducedMotion: boolean;
  theme: "dark";
  locale: "en";
  awake: boolean;
  validUntil: string;
}
export interface ExternalSurfaceOptions {
  document: Document;
  wallNow(): number;
  monotonicNow(): number;
  changed(): void;
  diagnostic(message: string): void;
  after(delayMs: number, callback: () => void): { cancel(): void };
  createChannel?(): MessageChannel;
  /**
   * "response": the host serves the frame with a `sandbox` response policy
   * and the element carries no attribute, so a host service worker sees the
   * navigation. Default "attribute".
   */
  frameSandbox?: "attribute" | "response";
}

/** One stable opaque document; surface changes never reparent its iframe. */
export class ExternalSurface {
  readonly container: HTMLElement;
  readonly frame: HTMLIFrameElement;
  private readonly token: string;
  private readonly nonce: string;
  private readonly view: Window;
  private port: MessagePort | null = null;
  private revision = 1;
  private stopped = false;
  private loads = 0;
  private claim: ValidClaim | null = null;
  private claimLease: { cancel(): void } | null = null;
  private context: ExternalSurfaceContext;
  private fingerprint = "";
  private grantFingerprint = "";
  private budget = 24;
  private budgetAt: number;
  private readonly createdAt: number;

  constructor(
    public entry: ExternalRuntimePluginV1,
    readonly uri: string,
    private readonly options: ExternalSurfaceOptions,
  ) {
    const view = options.document.defaultView;
    if (!view) throw new Error("frame window is unavailable");
    this.view = view;
    const random = () =>
      [...view.crypto.getRandomValues(new Uint8Array(16))]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
    this.token = random();
    this.nonce = random();
    this.context = {
      wallClockOffsetMs: 0,
      reducedMotion: true,
      theme: "dark",
      locale: "en",
      awake: false,
      validUntil: entry.validUntil,
    };
    this.budgetAt = this.createdAt = options.monotonicNow();
    this.container = options.document.createElement("div");
    this.container.className = "tc-surface tc-external-surface";
    this.container.dataset["plugin"] = entry.id;
    this.container.style.visibility = "hidden";
    this.container.style.zIndex = String(
      29 - TIER_ORDER.indexOf(entry.runtime.tier),
    );
    this.frame = options.document.createElement("iframe");
    if (options.frameSandbox !== "response")
      this.frame.setAttribute("sandbox", "allow-scripts");
    this.frame.setAttribute("referrerpolicy", "no-referrer");
    this.frame.setAttribute(
      "allow",
      "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'",
    );
    this.frame.tabIndex = -1;
    this.frame.title = "";
    this.frame.addEventListener("load", this.loaded);
    this.view.addEventListener("message", this.hello);
    this.frame.src = `${uri}#${this.token}`;
    this.container.appendChild(this.frame);
  }

  update(
    entry: ExternalRuntimePluginV1,
    context: ExternalSurfaceContext,
  ): void {
    if (this.stopped) return;
    this.entry = entry;
    this.context = context;
    const fingerprint = JSON.stringify([
      entry.state,
      entry.definitionVersion,
      context,
    ]);
    if (fingerprint === this.fingerprint) return;
    this.fingerprint = fingerprint;
    // A bounded handoff permits a short exit animation without blinking on
    // every update. More inputs never extend an unanswered claim's lease.
    if (this.claim && !this.claimLease)
      this.claimLease = this.options.after(500, () => {
        this.claimLease = null;
        this.claim = null;
        this.options.changed();
      });
    if (this.port) {
      this.revision++;
      this.send("state", { state: entry.state, context });
    }
  }

  claims(): ValidClaim[] {
    if (
      !this.port &&
      !this.stopped &&
      this.options.monotonicNow() - this.createdAt > 5000
    )
      this.fail("frame attach timed out");
    if (
      this.stopped ||
      !this.context.awake ||
      Date.parse(this.entry.validUntil) <=
        this.options.wallNow() + this.context.wallClockOffsetMs
    )
      return [];
    return this.claim ? [this.claim] : [];
  }

  render(grant: SurfaceGrant): void {
    const slot = this.claim?.slot;
    const shown =
      !this.stopped &&
      !!slot &&
      grant.shown.has(slot) &&
      this.claims().length > 0;
    this.container.style.visibility = shown ? "visible" : "hidden";
    if (slot) {
      this.container.dataset["slot"] = slot;
      this.container.dataset["kind"] = slot.startsWith("corner.")
        ? "corner"
        : slot.startsWith("strip.")
          ? "strip"
          : "overlay";
      this.container.style.setProperty(
        "--tc-strip-height",
        `${this.claim?.heightPx ?? 0}px`,
      );
    }
    const value = {
      shown,
      slot: shown ? slot : null,
      topLiftPx: grant.topLiftPx,
      bottomLiftPx: grant.bottomLiftPx,
    };
    const fingerprint = JSON.stringify([this.revision, value]);
    if (this.port && fingerprint !== this.grantFingerprint) {
      this.grantFingerprint = fingerprint;
      this.send("grant", { value });
    }
  }

  dispose(): void {
    if (this.stopped) return;
    if (this.port) this.send("dispose", {});
    this.stopped = true;
    this.claim = null;
    this.claimLease?.cancel();
    this.claimLease = null;
    this.container.style.visibility = "hidden";
    this.view.removeEventListener("message", this.hello);
    this.frame.removeEventListener("load", this.loaded);
    if (this.port) {
      this.port.onmessage = null;
      this.port.onmessageerror = null;
      this.port.close();
      this.port = null;
    }
    this.container.remove();
  }

  private readonly loaded = () => {
    if (++this.loads > 1) this.fail("frame navigated after its initial load");
  };
  private readonly hello = (event: MessageEvent) => {
    if (
      this.stopped ||
      event.source !== this.frame.contentWindow ||
      event.origin !== "null" ||
      !boundedPluginJSON(event.data, 512)
    )
      return;
    const message = event.data as Record<string, unknown>;
    if (
      message.protocol !== PLUGIN_SURFACE_PROTOCOL ||
      message.kind !== "frame-hello" ||
      message.helloToken !== this.token
    )
      return;
    if (this.port) {
      this.fail("frame announced another document");
      return;
    }
    try {
      const channel = this.options.createChannel?.() ?? new MessageChannel();
      this.port = channel.port1;
      this.port.onmessage = this.receive;
      this.port.onmessageerror = () =>
        this.fail("frame sent an unreadable message");
      this.port.start();
      this.frame.contentWindow?.postMessage(
        {
          protocol: PLUGIN_SURFACE_PROTOCOL,
          kind: "init",
          helloToken: this.token,
          nonce: this.nonce,
          revision: this.revision,
          state: this.entry.state,
          context: this.context,
        },
        "*",
        [channel.port2],
      );
      this.view.removeEventListener("message", this.hello);
    } catch {
      this.fail("frame channel could not attach");
    }
  };
  private readonly receive = (event: MessageEvent) => {
    if (this.stopped) return;
    const now = this.options.monotonicNow();
    this.budget = Math.min(
      24,
      this.budget + Math.max(0, now - this.budgetAt) * 0.012,
    );
    this.budgetAt = now;
    if (--this.budget < 0) {
      this.fail("frame exceeded its message rate");
      return;
    }
    if (!boundedPluginJSON(event.data, 32 * 1024)) {
      this.fail("frame message exceeds its bound");
      return;
    }
    const message = event.data as Record<string, unknown> | null;
    if (
      !message ||
      message.protocol !== PLUGIN_SURFACE_PROTOCOL ||
      message.nonce !== this.nonce ||
      message.revision !== this.revision ||
      message.kind !== "claim"
    )
      return;
    const check = validateClaims(
      this.entry.runtime.surfaces,
      message.value === null ? [] : [message.value],
    );
    this.claimLease?.cancel();
    this.claimLease = null;
    this.claim = check.claims[0] ?? null;
    for (const problem of check.problems) this.options.diagnostic(problem);
    this.options.changed();
  };
  private send(kind: string, payload: Record<string, unknown>): void {
    try {
      this.port?.postMessage({
        protocol: PLUGIN_SURFACE_PROTOCOL,
        nonce: this.nonce,
        revision: this.revision,
        kind,
        ...payload,
      });
    } catch {
      this.fail("frame channel delivery failed");
    }
  }
  private fail(message: string): void {
    this.options.diagnostic(message);
    this.dispose();
    this.options.changed();
  }
}
