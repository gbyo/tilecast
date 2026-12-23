import type { HostMessageV1 } from "@tilecast/player-runtime/host-contract";

/**
 * What the Browser Player shows, as the capture policy sees it. The gate
 * watches every message the Host sends to the Runtime, so the pairing code
 * and every other surface pass through it. It answers with the same
 * reasons as Player Core (`crates/player-core/src/capture.rs`): setup,
 * pairing, safe mode, an external presentation, text that a visitor enters,
 * and the identify overlay are protected, and a Player that shows nothing yet has nothing to
 * capture.
 *
 * Capture reads presented pixels, and the browser paints a new surface a
 * little after the Host sends it. So capture stays refused for
 * `SETTLE_MS` after a protected surface or the identify overlay ends. The
 * timer alone does not prove that fresh pixels exist: `clearSince` tells
 * the capture source how new its frame must be (`TabCaptureSource`).
 *
 * `epoch` changes whenever what may be captured changes: a protected
 * surface or the identify overlay starts, or the Host revokes capture
 * because its binding changed. Asynchronous work (encoding a still, a
 * WebCodecs output callback) records the epoch when it reads pixels and
 * drops its result if the epoch moved before it leaves the page.
 */
export type CaptureBlock = "nothing_shown" | "protected_state";

export const SETTLE_MS = 1_000;

const PROTECTED = new Set([
  "setup",
  "pairing",
  "safe-mode",
  "external-presentation",
]);

export class CaptureGate {
  private shown: string | undefined;
  private privateInput = false;
  private identifyUntil = 0;
  private protectedUntil = 0;
  /** When the last protected surface or identify overlay ended. */
  private clearAt = -Infinity;
  private revoked = false;
  private generation = 0;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** Records one Host message before it reaches the Runtime. */
  observe(message: HostMessageV1): void {
    if (message.type === "presentation") {
      // A new presentation ends each visitor session.
      this.show(message.presentation.state, false);
    } else if (message.type === "identify") {
      const ends = this.now() + message.durationSeconds * 1000;
      this.clearAt = Math.max(this.clearAt, ends);
      this.identifyUntil = ends + SETTLE_MS;
      this.generation += 1;
      this.changed();
    }
  }

  /** Records whether the screen shows text that a visitor enters. */
  visitor(privateInput: boolean): void {
    if (privateInput !== this.privateInput) this.show(this.shown, privateInput);
  }

  /**
   * The binding changed or the Host is stopping: nothing may be captured
   * again on this page, and work already started is void.
   */
  revoke(): void {
    this.revoked = true;
    this.generation += 1;
    this.changed();
  }

  /** Changes whenever what may be captured changes. */
  get epoch(): number {
    return this.generation;
  }

  /**
   * Pixels presented before this time may still show a protected surface or
   * the identify overlay. A frame used for capture must be newer.
   */
  clearSince(): number {
    return this.clearAt;
  }

  /** Why capture is refused now, or undefined when it may proceed. */
  block(): CaptureBlock | undefined {
    if (this.revoked) return "protected_state";
    if (this.shown === undefined) return "nothing_shown";
    if (this.isProtected()) return "protected_state";
    const now = this.now();
    if (now < this.protectedUntil || now < this.identifyUntil) {
      return "protected_state";
    }
    return undefined;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private isProtected(): boolean {
    return (
      this.privateInput ||
      (this.shown !== undefined && PROTECTED.has(this.shown))
    );
  }

  private show(shown: string | undefined, privateInput: boolean): void {
    const was = this.isProtected();
    this.shown = shown;
    this.privateInput = privateInput;
    const is = this.isProtected();
    if (was && !is) {
      this.clearAt = Math.max(this.clearAt, this.now());
      this.protectedUntil = this.clearAt + SETTLE_MS;
    }
    if (!was && is) this.generation += 1;
    this.changed();
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}
