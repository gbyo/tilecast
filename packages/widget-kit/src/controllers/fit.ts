/**
 * FitController: scale a Widget's type down until its content fits.
 *
 * Authored text has no fixed length, and a Widget must never show a
 * scroll bar or cut a sentence at an arbitrary line. The element declares
 * its type sizes as `calc(var(--tc-fit) * <size>)`, where each size is
 * the largest the design allows for the box. After each render and each
 * resize this controller finds the largest `--tc-fit` in
 * [minimum, 1] at which the measured element does not overflow, with a
 * short binary search, and sets it through the CSSOM.
 *
 * Text metrics change when a web font finishes loading, so the controller
 * also fits again then. WebKit sends no `loadingdone` for a face that a
 * script loaded, which is how library fonts arrive, so a hidden sample of
 * the Widget's font reports the change through its width. The sample holds
 * the characters the Widget shows, because a face split by script loads only
 * the part a text needs: Latin letters alone miss a Cyrillic or CJK face.
 *
 * Setting a custom property does not rerender the Lit host, so a fit
 * never loops. Content that still overflows at the minimum scale stays
 * at the minimum: legibility wins over completeness, and the element
 * clips the rest. With `items`, an item that does not fit is left out whole,
 * so no row is cut through.
 */
import type { ReactiveController, ReactiveControllerHost } from "lit";

const STEPS = 7;
/** Marks an item that does not fit. The board styles hide it. */
const LEFT_OUT = "data-tc-left-out";

/** Letters and digits every sample holds, for faces that load whole. */
const SAMPLE_BASE = "HamburgefonstivWQ 0123456789";
/** The most characters of the Widget's own text that the sample holds. */
const SAMPLE_CHARACTERS = 160;

/** Each character of `text` once, without spaces, up to the sample limit. */
export function sampleCharacters(text: string): string {
  const seen = new Set<string>();
  for (const character of text) {
    if (seen.size >= SAMPLE_CHARACTERS) break;
    if (!/\s/u.test(character)) seen.add(character);
  }
  return [...seen].join("");
}

/**
 * Text in the Widget's font, in a regular and a bold weight. It takes no
 * space, and its closed root keeps it out of the Widget's own text.
 */
function createSample(): {
  box: HTMLElement;
  text: HTMLElement;
  parts: HTMLElement[];
} {
  const box = document.createElement("span");
  box.setAttribute("aria-hidden", "true");
  Object.assign(box.style, {
    position: "absolute",
    width: "0",
    height: "0",
    overflow: "hidden",
    visibility: "hidden",
  });
  const text = document.createElement("span");
  Object.assign(text.style, {
    display: "inline-block",
    fontSize: "40px",
    whiteSpace: "nowrap",
  });
  const parts = ["400", "700"].map((weight) => {
    const part = document.createElement("span");
    part.style.fontWeight = weight;
    part.textContent = SAMPLE_BASE;
    return part;
  });
  text.append(...parts);
  box.attachShadow({ mode: "closed" }).append(text);
  return { box, text, parts };
}

export interface FitControllerOptions {
  /** The element whose overflow decides the fit. */
  target(): HTMLElement | null | undefined;
  /** The smallest scale, from 0 to 1. */
  readonly minimum: number;
  /** Boxes inside the target that must hold their content too. */
  readonly within?: string;
  /**
   * Text that the design may shorten. It is made smaller first, down to
   * `textMinimum`, so an ellipsis is the last resort.
   */
  readonly text?: string;
  readonly textMinimum?: number;
  /**
   * Items to leave out whole when they do not fit at the minimum. An item
   * inside a `within` box must fit that box.
   */
  readonly items?: string;
}

export class FitController implements ReactiveController {
  private observer: ResizeObserver | null = null;
  private sample: HTMLElement | null = null;
  private sampleParts: HTMLElement[] = [];
  private sampled = "";
  /** The last applied scale. */
  scale = 1;
  /** Fits run since creation; for tests and probes. */
  fits = 0;

  constructor(
    private readonly host: ReactiveControllerHost & HTMLElement,
    private readonly options: FitControllerOptions,
  ) {
    host.addController(this);
  }

  private readonly refit = () => this.fit();

  hostConnected(): void {
    const fonts = this.fonts();
    fonts?.addEventListener("loadingdone", this.refit);
    void fonts?.ready.then(this.refit);
    if (typeof ResizeObserver === "undefined") return;
    this.observer = new ResizeObserver(this.refit);
    this.observer.observe(this.host);
  }

  hostDisconnected(): void {
    this.fonts()?.removeEventListener("loadingdone", this.refit);
    this.observer?.disconnect();
    this.observer = null;
    this.sample?.remove();
    this.sample = null;
    this.sampleParts = [];
    this.sampled = "";
  }

  private fonts(): FontFaceSet | null {
    return typeof document !== "undefined" && document.fonts
      ? document.fonts
      : null;
  }

  hostUpdated(): void {
    this.watchFont();
    this.sampleText();
    this.fit();
  }

  /** The render root exists from the first update on. */
  private watchFont(): void {
    const root = this.host.shadowRoot;
    if (!this.observer || this.sample || !root) return;
    const { box, text, parts } = createSample();
    root.append(box);
    this.sample = box;
    this.sampleParts = parts;
    this.observer.observe(text);
  }

  /** Put the characters the Widget now shows into the sample. */
  private sampleText(): void {
    if (this.sampleParts.length === 0) return;
    const characters = sampleCharacters(
      this.options.target()?.textContent ?? "",
    );
    if (characters === this.sampled) return;
    this.sampled = characters;
    for (const part of this.sampleParts) {
      part.textContent = `${SAMPLE_BASE} ${characters}`;
    }
  }

  /** The text the font sample holds. For tests. */
  get sampledText(): string {
    return this.sampleParts[0]?.textContent ?? "";
  }

  private overflows(target: HTMLElement): boolean {
    return exceeds(target) || this.cuts(target, this.options.within);
  }

  private cuts(target: HTMLElement, selector: string | undefined): boolean {
    return (
      selector !== undefined &&
      [...target.querySelectorAll<HTMLElement>(selector)].some(exceeds)
    );
  }

  /** The largest scale in [low, high] that passes. `low` when none does. */
  private search(
    target: HTMLElement,
    low: number,
    high: number,
    fails: () => boolean,
  ): number {
    for (let step = 0; step < STEPS; step += 1) {
      const middle = (low + high) / 2;
      this.apply(target, middle);
      if (fails()) high = middle;
      else low = middle;
    }
    this.apply(target, low);
    return low;
  }

  /** Hide the items that leave the box. They keep their place. */
  private leaveOut(target: HTMLElement, selector: string): void {
    const { within } = this.options;
    const items = [...target.querySelectorAll<HTMLElement>(selector)];
    const outside = items.map((item) => {
      const rect = item.getBoundingClientRect();
      const holder = within ? item.closest(within) : null;
      const box = (holder ?? target).getBoundingClientRect();
      return rect.bottom > box.bottom + 1 || rect.right > box.right + 1;
    });
    // One item alone is worth more cut than missing.
    items.forEach((item, index) =>
      item.toggleAttribute(LEFT_OUT, index > 0 && outside[index]!),
    );
  }

  private apply(target: HTMLElement, scale: number): void {
    target.style.setProperty("--tc-fit", scale.toFixed(4));
  }

  /** Measure now. Exposed for tests. */
  fit(): void {
    const target = this.options.target();
    // Without layout (jsdom, a detached or hidden box) nothing can be
    // measured, and the full size is the correct default.
    if (!target || target.clientHeight === 0 || target.clientWidth === 0) {
      return;
    }
    this.fits += 1;
    const minimum = Math.min(1, Math.max(0.05, this.options.minimum));
    const { text, textMinimum = minimum, items } = this.options;
    this.apply(target, 1);
    this.scale = this.overflows(target)
      ? this.search(target, minimum, 1, () => this.overflows(target))
      : 1;
    if (this.scale > textMinimum && this.cuts(target, text)) {
      this.scale = this.search(target, textMinimum, this.scale, () =>
        this.cuts(target, text),
      );
    }
    if (items !== undefined) this.leaveOut(target, items);
  }
}

function exceeds(element: HTMLElement): boolean {
  return (
    element.scrollHeight > element.clientHeight + 1 ||
    element.scrollWidth > element.clientWidth + 1
  );
}
