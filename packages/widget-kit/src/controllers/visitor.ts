/**
 * VisitorController: selection, scrolling and focus in a Widget that a visitor
 * can use. TilecastWidgetElement owns one, so a Widget only marks its content:
 *
 * - `data-tc-item="<record id>"` on what a visitor can select;
 * - `data-tc-control` on the Widget's own controls, which receive a click;
 * - `data-tc-scroller` on the one element that scrolls. A Widget can move it,
 *   for example to an item opened over the list;
 * - `data-tc-cover` on what stays over the items while they scroll.
 *
 * It resolves a point by geometry. The host draws its input layer above the
 * Widget, so `elementFromPoint` would find the layer.
 */
import type { ReactiveController, ReactiveControllerHost } from "lit";
import type { WidgetInput } from "@tilecast/widget-sdk";
import { nearestInDirection } from "../focus.ts";

export interface VisitorView {
  readonly scroll: readonly [number, number];
  readonly focus: string | null;
}

export interface VisitorControllerOptions {
  /** Whether a visitor can use the Widget. Otherwise nothing is observed. */
  active(): boolean;
  /** Whether items can be selected. Otherwise a visitor can only scroll. */
  selectable(): boolean;
  select(id: string): void;
  /** The scroll position or the focus changed. */
  changed(view: VisitorView): void;
}

/** The part of the visible area that one key press scrolls. */
const KEY_SCROLL = 0.6;

const contains = (rect: DOMRect, x: number, y: number) =>
  x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;

export class VisitorController implements ReactiveController {
  private observer: ResizeObserver | null = null;
  private pressed: HTMLElement | null = null;
  /** The focused item, kept by ID because a render can replace its element. */
  private focus: { id: string | null; element: HTMLElement } | null = null;
  private remembered: string | null = null;
  private restore: readonly [number, number] | null = null;
  private scrolled: HTMLElement | null = null;

  constructor(
    private readonly host: ReactiveControllerHost & HTMLElement,
    private readonly options: VisitorControllerOptions,
  ) {
    host.addController(this);
  }

  hostConnected(): void {
    this.watchSize(this.options.active());
  }

  hostDisconnected(): void {
    this.watchSize(false);
  }

  hostUpdated(): void {
    this.watchSize(this.options.active());
    const scroller = this.scroller;
    if (scroller && this.restore) {
      [scroller.scrollLeft, scroller.scrollTop] = this.restore;
      this.restore = null;
    }
    if (this.focus && !this.focus.element.isConnected) {
      const { id } = this.focus;
      const again = this.targets().find((target) => this.idOf(target) === id);
      this.focus = null;
      if (again) this.setFocus(again);
    }
    this.markEdges();
    // Another element scrolls now, so the remembered position is its own.
    const moved = this.scrolled !== null && this.scrolled !== scroller;
    this.scrolled = scroller;
    if (moved && scroller) this.changed();
  }

  private watchSize(watch: boolean): void {
    if (watch === (this.observer !== null)) return;
    if (!watch) {
      this.observer?.disconnect();
      this.observer = null;
    } else if (typeof ResizeObserver !== "undefined") {
      this.observer = new ResizeObserver(() => this.markEdges());
      this.observer.observe(this.host);
    }
  }

  /** Continue where the visitor was. Applied with the next render. */
  resume(view: unknown): void {
    const { scroll, focus } = (view ?? {}) as Partial<VisitorView>;
    if (
      Array.isArray(scroll) &&
      scroll.length === 2 &&
      scroll.every((value) => Number.isFinite(value))
    )
      this.restore = [Number(scroll[0]), Number(scroll[1])];
    if (typeof focus === "string") this.remembered = focus;
  }

  /** Back to the top, for example because the items are others now. */
  reset(): void {
    this.restore = [0, 0];
    this.remembered = null;
    this.options.changed({ scroll: [0, 0], focus: null });
  }

  receive(input: Exclude<WidgetInput, { type: "text" }>): void {
    switch (input.type) {
      case "press":
        return this.setPressed(this.targetAt(input.x, input.y));
      case "release":
        return this.setPressed(null);
      case "tap": {
        this.setPressed(null);
        this.setFocus(null);
        const target = this.targetAt(input.x, input.y);
        if (target) this.activate(target);
        return;
      }
      case "scroll":
        return this.scrollBy(input.dx, input.dy);
      case "activate":
        if (this.focus) this.activate(this.focus.element);
        return;
      case "focus":
        return this.moveFocus(input.move);
    }
  }

  private get root(): ParentNode {
    return this.host.shadowRoot ?? this.host;
  }

  private get scroller(): HTMLElement | null {
    return this.root.querySelector<HTMLElement>("[data-tc-scroller]");
  }

  private idOf(target: HTMLElement): string | null {
    return target.getAttribute("data-tc-item");
  }

  private targets(): HTMLElement[] {
    return [
      ...this.root.querySelectorAll<HTMLElement>(
        this.options.selectable()
          ? "[data-tc-item]:not([data-tc-item='']), [data-tc-control]"
          : "[data-tc-control]",
      ),
    ].filter((target) => target.getClientRects().length > 0);
  }

  /** The target below a point in the Widget's box. The last one is on top. */
  private targetAt(x: number, y: number): HTMLElement | null {
    const box = this.host.getBoundingClientRect();
    // A host can draw the Widget scaled, for example in a preview.
    const scale = box.width / this.host.offsetWidth || 1;
    const at = { x: box.left + x * scale, y: box.top + y * scale };
    const scroller = this.scroller;
    const below = (element: Element) =>
      contains(element.getBoundingClientRect(), at.x, at.y);
    const inside =
      !scroller ||
      (below(scroller) &&
        ![...scroller.querySelectorAll("[data-tc-cover]")].some(below));
    return (
      this.targets()
        .reverse()
        .find(
          (target) => below(target) && (inside || !scroller!.contains(target)),
        ) ?? null
    );
  }

  private activate(target: HTMLElement): void {
    const id = this.idOf(target);
    if (id === null) return target.click();
    this.remembered = id;
    this.changed();
    this.options.select(id);
  }

  private setPressed(target: HTMLElement | null): void {
    this.pressed?.removeAttribute("data-tc-pressed");
    this.pressed = target;
    target?.setAttribute("data-tc-pressed", "");
  }

  private setFocus(target: HTMLElement | null): void {
    this.focus?.element.removeAttribute("data-tc-focused");
    this.focus = target && { id: this.idOf(target), element: target };
    if (!target) return;
    target.setAttribute("data-tc-focused", "");
    this.remembered = this.idOf(target) ?? this.remembered;
    this.reveal(target);
    this.changed();
  }

  private moveFocus(
    move: Extract<WidgetInput, { type: "focus" }>["move"],
  ): void {
    if (move === "exit") return this.setFocus(null);
    const targets = this.targets();
    if (move === "enter" || (targets.length > 0 && !this.focus)) {
      const known = targets.find(
        (target) =>
          this.remembered !== null && this.idOf(target) === this.remembered,
      );
      return this.setFocus(known ?? targets[0] ?? null);
    }
    if (!this.focus) return this.scrollPage(move);
    const from = this.focus.element;
    const next = nearestInDirection(
      from.getBoundingClientRect(),
      targets
        .filter((target) => target !== from)
        .map((target) => ({
          value: target,
          rect: target.getBoundingClientRect(),
        })),
      move,
    );
    if (next) this.setFocus(next);
    // A cover over the text it scrolls: the keys move the text.
    else if (this.scroller && from.contains(this.scroller))
      this.scrollPage(move);
  }

  private scrollPage(move: "up" | "down" | "left" | "right"): void {
    const scroller = this.scroller;
    if (!scroller) return;
    const sign = move === "up" || move === "left" ? -1 : 1;
    // A list that scrolls one way takes both pairs of keys.
    this.scrollBy(
      sign * scroller.clientWidth * KEY_SCROLL,
      sign * scroller.clientHeight * KEY_SCROLL,
    );
  }

  private scrollBy(dx: number, dy: number): void {
    const scroller = this.scroller;
    if (!scroller) return;
    scroller.scrollLeft += dx;
    scroller.scrollTop += dy;
    this.markEdges();
    this.changed();
  }

  private reveal(target: HTMLElement): void {
    const scroller = this.scroller;
    if (!scroller?.contains(target)) return;
    const box = scroller.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    // The neighbor stays in view, and the fade does not cover the focus.
    const by = (start: number, end: number, first: number, last: number) => {
      const room = Math.min(end - start, (last - first) / 4);
      const from = first + room;
      const to = last - room;
      return start < from
        ? start - from
        : end > to
          ? Math.min(end - to, start - from)
          : 0;
    };
    scroller.scrollLeft += by(rect.left, rect.right, box.left, box.right);
    scroller.scrollTop += by(rect.top, rect.bottom, box.top, box.bottom);
    this.markEdges();
  }

  /** Says which sides have more content, for the fade that shows it. */
  private markEdges(): void {
    const scroller = this.scroller;
    if (!scroller) return;
    const sideways = scroller.scrollWidth > scroller.clientWidth + 1;
    const [at, size, all] = sideways
      ? [scroller.scrollLeft, scroller.clientWidth, scroller.scrollWidth]
      : [scroller.scrollTop, scroller.clientHeight, scroller.scrollHeight];
    const before = at > 1;
    const after = at + size < all - 1;
    const more =
      before && after ? "both" : before ? "before" : after ? "after" : "none";
    scroller.setAttribute("data-tc-more", more);
    scroller.setAttribute("data-tc-axis", sideways ? "x" : "y");
  }

  private changed(): void {
    const scroller = this.scroller;
    this.options.changed({
      scroll: [scroller?.scrollLeft ?? 0, scroller?.scrollTop ?? 0],
      focus: this.remembered,
    });
  }
}
