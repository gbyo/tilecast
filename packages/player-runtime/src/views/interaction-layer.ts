/**
 * <tc-interaction>: the layer that takes visitor input over the playback stage.
 *
 * The layer covers the stage while interactive content shows, so a page's own
 * elements never receive a tap. A tap is resolved with the shared hit rules. A
 * transparent button over each control gives keyboard, D-pad and assistive
 * technology the same actions with an accessible name.
 *
 * Positions and keys stay here: the engine learns only which control was
 * activated, or that there was input.
 */
import { LitElement, html, nothing } from "lit";
import { classMap } from "lit/directives/class-map.js";
import { cssProps } from "@tilecast/widget-kit";
import { isTap, resolveHitTarget } from "@tilecast/presentation-model";
import type { InteractionInput, InteractionView } from "../engine/interaction";
import { interactionText } from "./interaction-text";

/** Keys that mean "back" on a keyboard or a remote control. */
const BACK_KEYS = new Set(["Escape", "Backspace", "BrowserBack", "GoBack"]);
const ACTIVATE_KEYS = new Set(["Enter", " ", "Select"]);

type Direction = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";
const DIRECTIONS = new Set<string>([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
]);

/**
 * The nearest focusable element in a direction. Distance across the direction
 * counts double, so a key moves along a row or a column before it leaves it.
 */
export function nextFocus(
  from: DOMRect,
  candidates: readonly { element: HTMLElement; rect: DOMRect }[],
  direction: Direction,
): HTMLElement | null {
  const center = (rect: DOMRect) => ({
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  });
  const origin = center(from);
  let best: { element: HTMLElement; score: number } | null = null;
  for (const { element, rect } of candidates) {
    const to = center(rect);
    const dx = to.x - origin.x;
    const dy = to.y - origin.y;
    const horizontal = direction === "ArrowLeft" || direction === "ArrowRight";
    const forward =
      direction === "ArrowRight"
        ? dx
        : direction === "ArrowLeft"
          ? -dx
          : direction === "ArrowDown"
            ? dy
            : -dy;
    if (forward <= 1) continue;
    const score = forward + 2 * Math.abs(horizontal ? dy : dx);
    if (!best || score < best.score) best = { element, score };
  }
  return best?.element ?? null;
}

export class InteractionLayer extends LitElement {
  static override properties = {
    view: { attribute: false },
    send: { attribute: false },
    locale: { attribute: false },
    pressed: { state: true },
    mouse: { state: true },
  };

  declare view: InteractionView | null;
  declare send: ((input: InteractionInput) => void) | null;
  declare locale: string;
  declare pressed: string | null;
  /** A mouse moved, so the pointer has to be visible. */
  declare mouse: boolean;

  private press: { pointerId: number; x: number; y: number } | null = null;
  /** The last input was a key, so focus follows the page. */
  private keyboard = false;
  private page: number | null = null;

  constructor() {
    super();
    this.view = null;
    this.send = null;
    this.locale = "en";
    this.pressed = null;
    this.mouse = false;
  }

  protected override createRenderRoot(): HTMLElement {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.ownerDocument.addEventListener("keydown", this.onKeyDown);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.ownerDocument.removeEventListener("keydown", this.onKeyDown);
  }

  override render() {
    const view = this.view;
    if (!view) return nothing;
    const text = interactionText(this.locale);
    const covered = view.problem || view.warningSeconds !== null;
    return html`
      <div
        id="interaction"
        class=${classMap({ mouse: this.mouse })}
        @contextmenu=${(event: Event) => event.preventDefault()}
        @pointermove=${this.onPointerMove}
      >
        ${
          view.passThrough
            ? nothing
            : html`<div
                class="interaction-hits"
                ?inert=${covered}
                @pointerdown=${this.onPointerDown}
                @pointerup=${this.onPointerUp}
                @pointercancel=${this.cancelPress}
              >
                ${
                  view.attract
                    ? html`<button
                        type="button"
                        class="interaction-control interaction-start"
                        aria-label=${text.start}
                        @click=${() => this.emit({ type: "touch" })}
                      ></button>`
                    : nothing
                }
                ${view.controls.map(
                  (control) =>
                    html`<button
                      type="button"
                      class=${classMap({
                        "interaction-control": true,
                        pressed: this.pressed === control.id,
                      })}
                      data-control=${control.id}
                      aria-label=${control.label}
                      style=${cssProps({
                        left: `${(control.x / view.canvas.width) * 100}%`,
                        top: `${(control.y / view.canvas.height) * 100}%`,
                        width: `${(control.width / view.canvas.width) * 100}%`,
                        height: `${(control.height / view.canvas.height) * 100}%`,
                      })}
                      @click=${() =>
                        this.emit({ type: "activate", controlId: control.id })}
                    ></button>`,
                )}
              </div>`
        }
        ${
          view.problem
            ? html`<div class="interaction-cover" role="alert">
                <p class="interaction-title">${text.problem}</p>
                ${this.renderWayBack(view, text)}
              </div>`
            : view.wayBack
              ? html`<nav
                  class="interaction-way-back"
                  data-corner=${view.wayBack.corner}
                  ?inert=${covered}
                >
                  ${this.renderWayBack(view, text)}
                </nav>`
              : nothing
        }
        ${
          view.warningSeconds !== null
            ? html`<div
                class="interaction-cover interaction-warning"
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="interaction-warning-title"
                @pointerdown=${() => this.emit({ type: "touch" })}
              >
                <p class="interaction-title" id="interaction-warning-title">
                  ${text.warning}
                </p>
                <p class="interaction-detail">
                  ${text.countdown.replace("{seconds}", String(view.warningSeconds))}
                </p>
                <button
                  type="button"
                  class="interaction-button"
                  @click=${() => this.emit({ type: "touch" })}
                >
                  ${text.stay}
                </button>
              </div>`
            : nothing
        }
      </div>
    `;
  }

  private renderWayBack(
    view: InteractionView,
    text: ReturnType<typeof interactionText>,
  ) {
    return html`${
      view.wayBack?.back
        ? html`<button
            type="button"
            class="interaction-button"
            @click=${() => this.emit({ type: "back" })}
          >
            ${text.back}
          </button>`
        : nothing
    }
    ${
      view.wayBack
        ? html`<button
            type="button"
            class="interaction-button"
            @click=${() => this.emit({ type: "home" })}
          >
            ${text.home}
          </button>`
        : nothing
    }`;
  }

  protected override updated(): void {
    const page = this.view ? this.view.page : null;
    const covered =
      this.view !== null &&
      (this.view.problem || this.view.warningSeconds !== null);
    if (page !== this.page) {
      this.page = page;
      this.cancelPress();
      // A visitor who uses keys starts on the new page's first control. After a
      // touch, nothing keeps the focus of the page that left.
      if (this.keyboard) this.focusables()[0]?.focus();
      else (this.ownerDocument.activeElement as HTMLElement | null)?.blur();
    } else if (
      covered &&
      this.keyboard &&
      !this.focusedIn(".interaction-cover")
    ) {
      this.focusables()[0]?.focus();
    }
  }

  private emit(input: InteractionInput): void {
    this.send?.(input);
  }

  // ------------------------------------------------------------- pointer

  private canvasPoint(event: PointerEvent): { x: number; y: number } | null {
    const view = this.view;
    const box =
      this.querySelector(".interaction-hits")?.getBoundingClientRect();
    if (!view || !box || box.width <= 0 || box.height <= 0) return null;
    return {
      x: ((event.clientX - box.left) / box.width) * view.canvas.width,
      y: ((event.clientY - box.top) / box.height) * view.canvas.height,
    };
  }

  private hit(event: PointerEvent): string | null {
    const point = this.canvasPoint(event);
    return point && this.view
      ? resolveHitTarget(this.view.placements, point)
      : null;
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    this.keyboard = false;
    // A second finger is not a tap.
    if (this.press || event.button > 0) return this.cancelPress();
    this.press = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
    };
    this.pressed = this.hit(event);
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (event.pointerType === "mouse") this.mouse = true;
    if (this.press && event.pointerId === this.press.pointerId) {
      if (!this.isTap(event)) this.pressed = null;
    }
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    const pressed = this.pressed;
    const tap = event.pointerId === this.press?.pointerId && this.isTap(event);
    this.cancelPress();
    this.emit(
      tap && pressed && this.hit(event) === pressed
        ? { type: "activate", controlId: pressed }
        : { type: "touch" },
    );
  };

  private readonly cancelPress = (): void => {
    this.press = null;
    this.pressed = null;
  };

  private isTap(event: PointerEvent): boolean {
    return (
      this.press !== null &&
      isTap({
        dx: event.clientX - this.press.x,
        dy: event.clientY - this.press.y,
      })
    );
  }

  // ------------------------------------------------------------ keyboard

  private focusables(): HTMLElement[] {
    // The last cover is the one on top, and it takes all the input.
    const root = this.querySelector(".interaction-cover:last-child") ?? this;
    return [...root.querySelectorAll<HTMLElement>("button")].sort((a, b) => {
      const one = a.getBoundingClientRect();
      const two = b.getBoundingClientRect();
      return one.top - two.top || one.left - two.left;
    });
  }

  private focusedIn(selector: string): boolean {
    const active = this.ownerDocument.activeElement;
    return active instanceof Element && active.closest(selector) !== null;
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    const view = this.view;
    if (!view || event.ctrlKey || event.metaKey || event.altKey) return;
    // Volume and media keys of a remote control are not visitor input.
    if (
      !DIRECTIONS.has(event.key) &&
      !BACK_KEYS.has(event.key) &&
      !ACTIVATE_KEYS.has(event.key) &&
      event.key !== "Tab"
    )
      return;
    this.keyboard = true;
    if (view.warningSeconds !== null) {
      event.preventDefault();
      return this.emit({ type: "touch" });
    }
    const active = this.ownerDocument.activeElement;
    const focused =
      active instanceof HTMLElement && this.contains(active) ? active : null;
    if (BACK_KEYS.has(event.key)) {
      event.preventDefault();
      return this.emit({ type: "back" });
    }
    const candidates = this.focusables();
    if (DIRECTIONS.has(event.key)) {
      event.preventDefault();
      const next = focused
        ? nextFocus(
            focused.getBoundingClientRect(),
            candidates
              .filter((element) => element !== focused)
              .map((element) => ({
                element,
                rect: element.getBoundingClientRect(),
              })),
            event.key as Direction,
          )
        : candidates[0];
      next?.focus();
      return this.emit({ type: "touch" });
    }
    if (ACTIVATE_KEYS.has(event.key)) {
      // One activation for each press, also when a key repeats.
      event.preventDefault();
      if (event.repeat) return;
      if (focused) return focused.click();
      candidates[0]?.focus();
    }
    this.emit({ type: "touch" });
  };
}

customElements.define("tc-interaction", InteractionLayer);
