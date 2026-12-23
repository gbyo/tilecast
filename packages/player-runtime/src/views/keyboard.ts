/**
 * <tc-keyboard>: the on-screen keyboard for a Widget's search field.
 *
 * The Runtime draws it because Edge has no desktop that can supply one, and so
 * that a Widget never gets a native key event. The text stays in this element
 * and in the Widget. It never goes to the session engine or the host.
 */
import { LitElement, html, nothing } from "lit";
import { nearestInDirection, type FocusDirection } from "@tilecast/widget-kit";
import { MAX_WIDGET_TEXT_LENGTH } from "@tilecast/widget-sdk";
import type { KeyboardLayout } from "./keyboard-layout";

export class RuntimeKeyboard extends LitElement {
  static override properties = {
    layout: { attribute: false },
    label: { attribute: false },
    value: { attribute: false },
    changed: { attribute: false },
    done: { attribute: false },
    set: { state: true },
  };

  declare layout: KeyboardLayout | null;
  /** What the text is for. */
  declare label: string;
  declare value: string;
  declare changed: ((value: string) => void) | null;
  declare done: (() => void) | null;
  declare set: number;

  constructor() {
    super();
    this.layout = null;
    this.label = "";
    this.value = "";
    this.changed = null;
    this.done = null;
    this.set = 0;
  }

  protected override createRenderRoot(): HTMLElement {
    return this;
  }

  override render() {
    const { layout } = this;
    if (!layout) return nothing;
    const { text, sets } = layout;
    const { rows } = sets[this.set] ?? sets[0]!;
    const other = sets.length > 1 ? sets[(this.set + 1) % sets.length] : null;
    return html`
      <div class="keyboard-line">
        <p class="keyboard-value" aria-live="polite" aria-label=${this.label}>
          ${
            this.value
              ? html`<span>${this.value}</span>`
              : html`<span class="keyboard-label">${this.label}</span>`
          }<span class="keyboard-caret"></span>
        </p>
        ${this.key(text.clear, "keyboard-word", () => this.write(""), {
          disabled: !this.value,
        })}
        ${this.key(text.done, "keyboard-word keyboard-done", () => this.done?.())}
      </div>
      ${rows.map(
        (row, index) =>
          html`<div class="keyboard-row">
            ${[...row].map((letter) =>
              this.key(letter, "keyboard-letter", () => this.type(letter)),
            )}
            ${
              index === rows.length - 1
                ? this.key(text.erase, "keyboard-word", () => this.erase())
                : nothing
            }
          </div>`,
      )}
      <div class="keyboard-row">
        ${
          other
            ? this.key(other.name, "keyboard-word", () => {
                this.set = (this.set + 1) % sets.length;
              })
            : nothing
        }
        ${this.key(text.space, "keyboard-word keyboard-space", () => this.type(" "))}
      </div>
    `;
  }

  /** A key answers when the finger lands, so fast typing with two hands works. */
  private key(
    name: string,
    className: string,
    run: () => void,
    { disabled = false } = {},
  ) {
    return html`<button
      type="button"
      class=${`keyboard-key ${className}`}
      ?disabled=${disabled}
      @pointerdown=${(event: PointerEvent) => {
        event.preventDefault();
        if (event.button === 0) run();
      }}
      @click=${(event: MouseEvent) => {
        // A click without a pointer comes from the arrow keys or assistive
        // technology.
        if (event.detail === 0) run();
      }}
    >
      ${name}
    </button>`;
  }

  private write(value: string): void {
    if (value === this.value) return;
    this.value = value;
    this.changed?.(value);
  }

  private type(letter: string): void {
    // A search has no use for a space at the start or two in a row.
    if (letter === " " && (!this.value || this.value.endsWith(" "))) return;
    if (this.value.length < MAX_WIDGET_TEXT_LENGTH)
      this.write(this.value + letter);
  }

  private erase(): void {
    this.write([...this.value].slice(0, -1).join(""));
  }

  private keys(): HTMLButtonElement[] {
    return [
      ...this.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
    ];
  }

  private get focused(): HTMLButtonElement | undefined {
    const active = this.ownerDocument.activeElement;
    return this.keys().find((key) => key === active);
  }

  /** The first letter below the digits. */
  focusFirst(): void {
    this.querySelectorAll<HTMLElement>(".keyboard-row")[1]
      ?.querySelector("button")
      ?.focus();
  }

  move(direction: FocusDirection): void {
    const from = this.focused;
    if (!from) return this.focusFirst();
    const next = nearestInDirection(
      from.getBoundingClientRect(),
      this.keys()
        .filter((key) => key !== from)
        .map((key) => ({ value: key, rect: key.getBoundingClientRect() })),
      direction,
    );
    next?.focus();
  }

  /** A key of a remote control or of a keyboard. True when it means text. */
  press(event: KeyboardEvent): boolean {
    if (event.key === "Backspace") this.erase();
    else if (event.key === "Enter" || event.key === "Select") {
      if (event.repeat) return true;
      if (this.focused) this.focused.click();
      else this.done?.();
    } else if (event.key === "Tab") {
      const keys = this.keys();
      const at = keys.indexOf(this.focused!) + (event.shiftKey ? -1 : 1);
      keys.at(at % keys.length)?.focus();
    } else if ([...event.key].length === 1) this.type(event.key.toLowerCase());
    else return false;
    return true;
  }
}

customElements.define("tc-keyboard", RuntimeKeyboard);
