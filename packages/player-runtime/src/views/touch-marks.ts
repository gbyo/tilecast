/**
 * The touch test of the identify overlay. While a screen identifies itself, a
 * ring appears where each touch or click lands. A ring away from the finger
 * shows a wrong rotation or calibration; no ring shows that the host does not
 * deliver input to the runtime.
 *
 * The layer takes the input, so a tap cannot act on the content below and a
 * tap over an embedded frame still counts. Positions stay on the screen: they
 * are not reported or logged.
 */
import type { RuntimeClock } from "../clock/scheduler";

export const TOUCH_MARK_MS = 2_000;
const MAX_MARKS = 10;

export class TouchMarks {
  private marks: { element: HTMLElement; timer: { cancel(): void } }[] = [];
  private listening = false;

  constructor(
    private readonly layer: HTMLElement,
    private readonly clock: RuntimeClock,
  ) {}

  start(): void {
    if (this.listening) return;
    this.listening = true;
    this.layer.classList.add("visible");
    this.layer.addEventListener("pointerdown", this.onPointerDown);
  }

  stop(): void {
    this.listening = false;
    this.layer.classList.remove("visible");
    this.layer.removeEventListener("pointerdown", this.onPointerDown);
    while (this.marks.length > 0) this.removeOldest();
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (this.marks.length >= MAX_MARKS) this.removeOldest();
    const element = this.layer.ownerDocument.createElement("div");
    element.className = "touch-mark";
    element.style.left = `${event.clientX}px`;
    element.style.top = `${event.clientY}px`;
    this.layer.appendChild(element);
    this.marks.push({
      element,
      // Every mark lives equally long, so the oldest is the one that is due.
      timer: this.clock.at(this.clock.monotonicNow() + TOUCH_MARK_MS, () =>
        this.removeOldest(),
      ),
    });
  };

  private removeOldest(): void {
    const mark = this.marks.shift();
    mark?.timer.cancel();
    mark?.element.remove();
  }
}
