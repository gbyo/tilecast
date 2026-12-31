/**
 * How the countdown bar moves. Everything runs once and ends, and nothing
 * moves when the Player asks for reduced motion.
 */
import { element } from "@tilecast/plugin-sdk/runtime";

const ARRIVE = "cubic-bezier(0.16, 1, 0.3, 1)";
const LEAVE = "cubic-bezier(0.5, 0, 0.9, 0.4)";
const SPRING = "cubic-bezier(0.34, 1.5, 0.5, 1)";

export interface BarMotion {
  /** False when the Player asks for reduced motion or cannot animate. */
  readonly on: () => boolean;
}

function play(
  target: Element,
  from: Keyframe,
  to: Keyframe,
  duration: number,
  easing: string,
  delay = 0,
): Animation {
  return target.animate([from, to], {
    duration,
    easing,
    delay,
    fill: "backwards",
  });
}

const REST: Keyframe = { opacity: 1, transform: "none" };

/** A part of the bar comes in from below. */
export function arrive(target: Element, delay: number): void {
  play(
    target,
    { opacity: 0, transform: "translateY(70%)" },
    REST,
    640,
    ARRIVE,
    delay,
  );
}

/** A copy of `target` leaves upward while its new text comes in. */
export function leave(target: HTMLElement, delay: number): void {
  const copy = target.cloneNode(true) as HTMLElement;
  copy.setAttribute("aria-hidden", "true");
  copy.classList.add("tc-bell-schedule__leaving");
  copy.style.setProperty("left", `${target.offsetLeft}px`);
  copy.style.setProperty("top", `${target.offsetTop}px`);
  copy.style.setProperty("width", `${target.offsetWidth + 1}px`);
  target.parentElement!.appendChild(copy);
  const animation = play(
    copy,
    REST,
    { opacity: 0, transform: "translateY(-70%)" },
    180,
    LEAVE,
    delay,
  );
  const remove = () => copy.remove();
  animation.addEventListener("finish", remove);
  animation.addEventListener("cancel", remove);
}

/** A short beat, for the last minutes and the last seconds. */
export function beat(target: Element, size: number): void {
  play(
    target,
    { transform: `scale(${size})` },
    { transform: "none" },
    640,
    ARRIVE,
  );
}

/** The time left, one element for each character, so each can roll. */
export class RollingText {
  private text = "";

  constructor(
    private readonly target: HTMLElement,
    private readonly motion: BarMotion,
  ) {}

  /** Writes `text`. Changed characters roll unless `quiet`. */
  set(text: string, quiet: boolean): void {
    if (text === this.text) return;
    const before = this.text;
    this.text = text;
    while (this.target.childElementCount > text.length)
      this.target.firstElementChild!.remove();
    while (this.target.childElementCount < text.length) {
      const digit = element("span", "tc-bell-schedule__digit");
      digit.append(
        element("i", "tc-bell-schedule__was"),
        element("span", "tc-bell-schedule__is"),
      );
      this.target.prepend(digit);
    }
    // From the right, where the seconds stay when the hour goes.
    for (let index = 1; index <= text.length; index += 1) {
      const digit = this.target.children[text.length - index]!;
      const [was, is] = Array.from(digit.children) as [
        HTMLElement,
        HTMLElement,
      ];
      const now = text.charAt(text.length - index);
      const old = before.charAt(before.length - index);
      is.textContent = now;
      if (quiet || old === now || !this.motion.on()) continue;
      was.dataset["was"] = old;
      play(
        was,
        REST,
        { opacity: 0, transform: "translateY(-0.5em)" },
        320,
        ARRIVE,
      );
      play(
        is,
        { opacity: 0, transform: "translateY(0.3em)" },
        REST,
        320,
        ARRIVE,
      );
    }
  }

  /** Every character springs into place, left to right. */
  cascade(delay: number): void {
    Array.from(this.target.children).forEach((digit, index) => {
      play(
        digit,
        { opacity: 0, transform: "translateY(0.4em) scale(0.8)" },
        REST,
        560,
        SPRING,
        delay + index * 45,
      );
    });
  }
}
