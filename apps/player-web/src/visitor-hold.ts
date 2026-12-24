import type { InteractionSessionReportV1 } from "@tilecast/player-runtime/host-contract";
import { interactionHoldsChange } from "@tilecast/presentation-model";

const OVERRIDES = new Set(["takeover", "quick_present"]);

/** A Takeover or Quick Present starts, and ends, without waiting. */
export function changesOverride(
  shown: string | undefined,
  next: string | undefined,
): boolean {
  return (
    OVERRIDES.has(next ?? "") || (OVERRIDES.has(shown ?? "") && shown !== next)
  );
}

/**
 * Keeps an ordinary content change waiting while a visitor uses the screen.
 * The rule itself is `interactionHoldsChange`, which Player Core shares. A
 * change waits for one session: the next visitor cannot hold it again.
 */
export class VisitorHold {
  private session:
    { id: string; startedAt: number; maxSessionSeconds: number } | undefined;
  private waitedFor: string | undefined;

  constructor(private readonly monotonicNow = () => performance.now()) {}

  /** Returns true when a session ended and a change waited for it. */
  report(report: InteractionSessionReportV1): boolean {
    if (report.state === "active") {
      if (this.session?.id !== report.sessionId)
        this.session = {
          id: report.sessionId,
          startedAt: this.monotonicNow(),
          maxSessionSeconds: report.maxSessionSeconds,
        };
      return false;
    }
    if (this.session?.id !== report.sessionId) return false;
    this.session = undefined;
    return this.waitedFor !== undefined;
  }

  holds(urgent: boolean): boolean {
    const { session, waitedFor } = this;
    if (!session) return false;
    const held = interactionHoldsChange({
      sessionActive: true,
      sessionElapsedMs: this.monotonicNow() - session.startedAt,
      maxSessionSeconds: session.maxSessionSeconds,
      urgent,
      alreadyWaited: waitedFor !== undefined && waitedFor !== session.id,
    });
    if (held) this.waitedFor = session.id;
    return held;
  }

  /** The Runtime receives a presentation, which ends every session. */
  presented(): void {
    this.session = undefined;
  }

  /** Nothing waits: the change is on screen, or there is no change. */
  settled(): void {
    this.waitedFor = undefined;
  }
}
