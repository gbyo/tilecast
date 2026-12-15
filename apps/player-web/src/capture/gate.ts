import type { HostMessageV1 } from "@tilecast/player-runtime/host-contract";

/**
 * What the Browser Player shows, as the capture policy sees it. The gate
 * watches every message the Host sends to the Runtime, so the pairing code
 * and every other surface pass through it. It answers with the same
 * reasons as Player Core (`crates/player-core/src/capture.rs`): setup,
 * pairing, safe mode, an external presentation, and the identify overlay
 * are protected, and a Player that shows nothing yet has nothing to
 * capture.
 *
 * Capture reads presented pixels, and the browser paints a new surface a
 * little after the Host sends it. So capture stays refused for
 * `SETTLE_MS` after a protected surface or the identify overlay ends.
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
  private identifyUntil = 0;
  private protectedUntil = 0;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** Records one Host message before it reaches the Runtime. */
  observe(message: HostMessageV1): void {
    if (message.type === "presentation") {
      const next = message.presentation.state;
      if (
        this.shown !== undefined &&
        PROTECTED.has(this.shown) &&
        !PROTECTED.has(next)
      ) {
        this.protectedUntil = this.now() + SETTLE_MS;
      }
      this.shown = next;
      this.changed();
    } else if (message.type === "identify") {
      this.identifyUntil =
        this.now() + message.durationSeconds * 1000 + SETTLE_MS;
      this.changed();
    }
  }

  /** Why capture is refused now, or undefined when it may proceed. */
  block(): CaptureBlock | undefined {
    if (this.shown === undefined) return "nothing_shown";
    if (PROTECTED.has(this.shown)) return "protected_state";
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

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}
