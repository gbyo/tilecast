/**
 * <tc-interaction>: the layer that takes visitor input over the playback stage.
 *
 * The layer covers the stage while interactive content shows, so a page's own
 * elements never receive a tap. A tap is resolved with the shared hit rules. A
 * transparent button over each control gives keyboard, D-pad and assistive
 * technology the same actions with an accessible name.
 *
 * Positions and keys stay here: the engine learns only which control was
 * activated, or that there was input. When the control is a Widget and the
 * engine agrees, this layer hands the input to the Widget itself.
 */
import { LitElement, html, nothing } from "lit";
import { classMap } from "lit/directives/class-map.js";
import { keyed } from "lit/directives/keyed.js";
import {
  cssProps,
  nearestInDirection,
  type FocusDirection,
} from "@tilecast/widget-kit";
import { isTap, resolveHitTarget } from "@tilecast/presentation-model";
import type { WidgetInput } from "@tilecast/widget-sdk";
import type { InteractionInput, InteractionView } from "../engine/interaction";
import { Glide } from "./glide";
import "./keyboard";
import type { RuntimeKeyboard } from "./keyboard";
import { keyboardLayout } from "./keyboard-layout";
import { interactionText } from "./interaction-text";

/** Keys that mean "back" on a keyboard or a remote control. */
const BACK_KEYS = new Set(["Escape", "Backspace", "BrowserBack", "GoBack"]);
const ACTIVATE_KEYS = new Set(["Enter", " ", "Select"]);

const DIRECTIONS = new Map<string, FocusDirection>([
  ["ArrowUp", "up"],
  ["ArrowDown", "down"],
  ["ArrowLeft", "left"],
  ["ArrowRight", "right"],
]);

/** Pixels that one line of a mouse wheel scrolls. */
const WHEEL_LINE = 32;

export class InteractionLayer extends LitElement {
  static override properties = {
    view: { attribute: false },
    send: { attribute: false },
    deliver: { attribute: false },
    locale: { attribute: false },
    pressed: { state: true },
    mouse: { state: true },
    inside: { state: true },
  };

  declare view: InteractionView | null;
  /** True when input for a Widget can go to it. */
  declare send: ((input: InteractionInput) => boolean) | null;
  declare deliver: ((controlId: string, input: WidgetInput) => void) | null;
  declare locale: string;
  declare pressed: string | null;
  /** A mouse moved, so the pointer has to be visible. */
  declare mouse: boolean;
  /** The Widget that has the arrow keys. */
  declare inside: string | null;

  private press: {
    pointerId: number;
    x: number;
    y: number;
    at: number;
  } | null = null;
  /** The Widget that a finger scrolls. */
  private scrolling: string | null = null;
  private readonly glide = new Glide((x, y, dx, dy) => {
    const controlId = this.scrolling;
    if (controlId) this.deliver?.(controlId, { type: "scroll", x, y, dx, dy });
  });
  /** The last input was a key, so focus follows the page. */
  private keyboard = false;
  private page: number | null = null;
  private shownKeyboard: number | undefined;

  constructor() {
    super();
    this.view = null;
    this.send = null;
    this.deliver = null;
    this.inside = null;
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
    this.glide.stop();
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
                @wheel=${this.onWheel}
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
                        pressed: this.pressed === control.id && !control.widget,
                        inside: this.inside === control.id,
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
                        control.widget
                          ? this.enter(control.id)
                          : this.emit({
                              type: "activate",
                              controlId: control.id,
                            })}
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
          view.keyboard
            ? keyed(
                view.keyboard.id,
                html`<tc-keyboard
                  class="interaction-keyboard"
                  role="group"
                  aria-label=${view.keyboard.label}
                  data-dock=${view.keyboard.dock}
                  ?inert=${covered}
                  .layout=${keyboardLayout(this.locale)}
                  .label=${view.keyboard.label}
                  .value=${view.keyboard.value}
                  .changed=${(value: string) => this.enterText(value)}
                  .done=${() => this.closeKeyboard()}
                ></tc-keyboard>`,
              )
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
      this.glide.stop();
      this.scrolling = null;
      this.inside = null;
      // A visitor who uses keys starts on the new page's first control. After a
      // touch, nothing keeps the focus of the page that left.
      if (this.keyboard) this.focusables()[0]?.focus();
      else (this.ownerDocument.activeElement as HTMLElement | null)?.blur();
    } else if (this.view?.keyboard?.id !== this.shownKeyboard) {
      this.shownKeyboard = this.view?.keyboard?.id;
      if (this.keyboard) {
        if (this.open)
          void this.open.updateComplete.then(() => this.open?.focusFirst());
        // The Widget still has the arrow keys when it had them before.
        else
          this.querySelector<HTMLElement>(
            this.inside
              ? `[data-control="${CSS.escape(this.inside)}"]`
              : ".interaction-control",
          )?.focus();
      }
    } else if (
      covered &&
      this.keyboard &&
      !this.focusedIn(".interaction-cover")
    ) {
      this.focusables()[0]?.focus();
    }
  }

  private emit(input: InteractionInput): boolean {
    return this.send?.(input) ?? false;
  }

  /** The control's Widget, when the control is one. */
  private widget(controlId: string | null) {
    return (
      this.view?.controls.find((control) => control.id === controlId)?.widget ??
      null
    );
  }

  /** Input for a Widget, when the session accepts it. */
  private toWidget(controlId: string, input: WidgetInput): boolean {
    const selects = input.type === "tap" || input.type === "activate";
    const accepted = this.emit({ type: "widget", controlId, selects });
    if (accepted) this.deliver?.(controlId, input);
    return accepted;
  }

  private enter(controlId: string): void {
    if (this.toWidget(controlId, { type: "focus", move: "enter" }))
      this.inside = controlId;
  }

  private get open(): RuntimeKeyboard | null {
    return this.querySelector<RuntimeKeyboard>("tc-keyboard");
  }

  private enterText(value: string): void {
    const controlId = this.view?.keyboard?.controlId;
    if (controlId)
      this.toWidget(controlId, { type: "text", value, done: false });
  }

  private closeKeyboard(): void {
    const keyboard = this.view?.keyboard;
    if (!keyboard) return;
    const value = this.open?.value ?? keyboard.value;
    this.emit({ type: "close_keyboard", empty: value === "" });
    this.deliver?.(keyboard.controlId, { type: "text", value, done: true });
  }

  private leave(): void {
    if (!this.inside) return;
    this.deliver?.(this.inside, { type: "focus", move: "exit" });
    this.inside = null;
  }

  // ------------------------------------------------------------- pointer

  private canvasPoint(event: MouseEvent): { x: number; y: number } | null {
    const view = this.view;
    const box =
      this.querySelector(".interaction-hits")?.getBoundingClientRect();
    if (!view || !box || box.width <= 0 || box.height <= 0) return null;
    return {
      x: ((event.clientX - box.left) / box.width) * view.canvas.width,
      y: ((event.clientY - box.top) / box.height) * view.canvas.height,
    };
  }

  private hit(event: MouseEvent): string | null {
    const point = this.canvasPoint(event);
    return point && this.view
      ? resolveHitTarget(this.view.placements, point)
      : null;
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    this.keyboard = false;
    this.glide.stop();
    this.leave();
    // A touch beside the field only puts the keyboard away.
    const field = this.view?.keyboard?.controlId;
    if (field && this.hit(event) !== field) return this.closeKeyboard();
    // A second finger is not a tap.
    if (this.press || event.button > 0) return this.cancelPress();
    this.press = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      at: event.timeStamp,
    };
    this.scrolling = null;
    this.pressed = this.hit(event);
    if (this.widget(this.pressed))
      this.deliver?.(this.pressed!, {
        type: "press",
        x: event.clientX,
        y: event.clientY,
      });
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (event.pointerType === "mouse") this.mouse = true;
    if (!this.press || event.pointerId !== this.press.pointerId) return;
    if (this.scrolling) return this.follow(event);
    if (this.isTap(event)) return;
    const pressed = this.pressed;
    const widget = this.widget(pressed);
    this.release();
    if (!widget?.scroll) return;
    this.scrolling = pressed;
    this.glide.start(this.press.x, this.press.y, this.press.at);
    this.follow(event);
  };

  private follow(event: PointerEvent): void {
    // The Widget follows the finger only while the session accepts input.
    if (
      this.emit({
        type: "widget",
        controlId: this.scrolling!,
        selects: false,
      })
    )
      this.glide.move(event.clientX, event.clientY, event.timeStamp);
  }

  private readonly onWheel = (event: WheelEvent): void => {
    const controlId = this.hit(event);
    if (!controlId || !this.widget(controlId)?.scroll) return;
    event.preventDefault();
    this.glide.stop();
    const unit = event.deltaMode === 0 ? 1 : WHEEL_LINE;
    this.toWidget(controlId, {
      type: "scroll",
      x: event.clientX,
      y: event.clientY,
      dx: event.deltaX * unit,
      dy: event.deltaY * unit,
    });
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    const pressed = this.pressed;
    const ours = event.pointerId === this.press?.pointerId;
    const tap = ours && this.isTap(event);
    if (ours && this.scrolling) {
      this.press = null;
      return this.glide.release(event.timeStamp);
    }
    this.cancelPress();
    if (tap && this.widget(pressed) && this.hit(event) === pressed) {
      this.toWidget(pressed!, {
        type: "tap",
        x: event.clientX,
        y: event.clientY,
      });
      return;
    }
    this.emit(
      tap && pressed && this.hit(event) === pressed
        ? { type: "activate", controlId: pressed }
        : { type: "touch" },
    );
  };

  private readonly cancelPress = (): void => {
    this.press = null;
    this.release();
  };

  private release(): void {
    if (this.widget(this.pressed))
      this.deliver?.(this.pressed!, { type: "release" });
    this.pressed = null;
  }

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

  /** Keys while the on-screen keyboard is open. */
  private onKeyboardKey(event: KeyboardEvent): void {
    this.keyboard = true;
    const direction = DIRECTIONS.get(event.key);
    if (direction) {
      this.open?.move(direction);
      this.emit({ type: "touch" });
    } else if (event.key !== "Backspace" && BACK_KEYS.has(event.key)) {
      this.closeKeyboard();
    } else if (!this.open?.press(event)) return;
    event.preventDefault();
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    const view = this.view;
    if (!view || event.ctrlKey || event.metaKey || event.altKey) return;
    if (view.keyboard && view.warningSeconds === null)
      return this.onKeyboardKey(event);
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
      this.emit({ type: "touch" });
      return;
    }
    const active = this.ownerDocument.activeElement;
    const focused =
      active instanceof HTMLElement && this.contains(active) ? active : null;
    const direction = DIRECTIONS.get(event.key);
    if (this.inside) {
      event.preventDefault();
      if (BACK_KEYS.has(event.key) || event.key === "Tab") {
        this.leave();
        this.emit({ type: "touch" });
      } else if (direction) {
        this.toWidget(this.inside, { type: "focus", move: direction });
      } else if (!event.repeat) {
        this.toWidget(this.inside, { type: "activate" });
      }
      return;
    }
    if (BACK_KEYS.has(event.key)) {
      event.preventDefault();
      this.emit({ type: "back" });
      return;
    }
    const candidates = this.focusables();
    if (direction) {
      event.preventDefault();
      const next = focused
        ? nearestInDirection(
            focused.getBoundingClientRect(),
            candidates
              .filter((element) => element !== focused)
              .map((element) => ({
                value: element,
                rect: element.getBoundingClientRect(),
              })),
            direction,
          )
        : candidates[0];
      next?.focus();
      this.emit({ type: "touch" });
      return;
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
