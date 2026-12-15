/**
 * Meaningful playback progress, by the rule Player Core applies
 * (`packages/player-contracts/fixtures/progress-evidence.json`). Only
 * Runtime evidence for the presented activation counts. A heartbeat, an open
 * socket, a timer or a successful request is never progress, and the caller
 * decides whether the page may count evidence at all (hidden, frozen,
 * unauthorized or unanchored pages may not).
 */

export type ProgressExpectation =
  "still" | "video" | "website" | "layout" | "indefinite";

/** What an item of a presented activation owes. */
export function expectationFor(kind: string): ProgressExpectation {
  switch (kind) {
    case "video":
      return "video";
    case "website":
    case "widget":
    case "youtube":
      return "website";
    case "layout":
      return "layout";
    default:
      return "still";
  }
}

const ALWAYS = new Set([
  "item-started",
  "item-transition",
  "video-progress",
  "image-shown",
  "widget-shown",
  "layout-shown",
  "layout-zone-rendered",
  "website-loaded",
  "surface-shown",
]);
const LIVENESS = new Set(["widget-alive", "layout-alive", "website-alive"]);

/**
 * Liveness pings count only for content with no richer signal, frame
 * changes only where motion is owed, and declarations and empty Widgets
 * never count.
 */
export function meaningfulProgress(
  kind: string,
  expectation: ProgressExpectation,
): boolean {
  if (ALWAYS.has(kind)) return true;
  if (kind === "frame-changed") return expectation === "video";
  if (LIVENESS.has(kind)) return expectation === "indefinite";
  return false;
}

/** The renderer states native Players report, in the same vocabulary. */
export type RendererState =
  "starting" | "incompatible" | "healthy" | "waiting_for_progress";

/**
 * Progress of the presented activation. A new activation starts with no
 * progress, so the previous one's evidence never proves it.
 */
export class ProgressTracker {
  private expectations = new Map<string, ProgressExpectation>();
  private lastAtMs: number | undefined;

  /** The activation changed: what each of its items owes. */
  activate(items: readonly { id: string; kind: string }[]): void {
    this.expectations = new Map(
      items.slice(0, 256).map((item) => [item.id, expectationFor(item.kind)]),
    );
    this.lastAtMs = undefined;
  }

  /** Nothing playable is presented. */
  clear(): void {
    this.expectations.clear();
    this.lastAtMs = undefined;
  }

  /** Returns whether the evidence is meaningful, and records when it was. */
  observe(kind: string, itemId: string | undefined, atMs: number): boolean {
    const expectation =
      (itemId && this.expectations.get(itemId)) || "indefinite";
    if (!meaningfulProgress(kind, expectation)) return false;
    this.lastAtMs = atMs;
    return true;
  }

  get lastProgressAtMs(): number | undefined {
    return this.lastAtMs;
  }

  state(ready: boolean, incompatible: boolean): RendererState {
    if (!ready) return "starting";
    if (incompatible) return "incompatible";
    return this.lastAtMs === undefined ? "waiting_for_progress" : "healthy";
  }
}
