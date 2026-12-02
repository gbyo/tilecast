import type { Locator, Page } from "@playwright/test";

type Point = { x: number; y: number };

// Ease-in-out cubic: starts and stops gently, like a hand on a trackpad.
const ease = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

// Moves the real Playwright mouse the way a presenter does: eased, at a
// comfortable speed, with a short settle before each click. rrweb records
// these pointer events, so the replayed cursor follows the same path.
export class Director {
  private position: Point = { x: 1180, y: 640 };

  constructor(private readonly page: Page) {}

  async start(at: Point = this.position) {
    this.position = at;
    await this.page.mouse.move(at.x, at.y);
  }

  async pause(milliseconds: number) {
    await this.page.waitForTimeout(milliseconds);
  }

  async target(
    target: Locator | Point,
    anchor = { x: 0.5, y: 0.5 },
  ): Promise<Point> {
    if ("x" in target) return target;
    // A target out of view is brought in with an eased scroll of the area
    // under the pointer, as a presenter would, rather than a jump.
    const viewport = this.page.viewportSize();
    let box = await target.boundingBox();
    const outside = (area: typeof box) =>
      !area ||
      !viewport ||
      area.y < 0 ||
      area.y + area.height > viewport.height - 16;
    if (box && viewport && outside(box)) {
      await this.scroll(box.y + box.height / 2 - viewport.height / 2);
      await this.pause(120);
      box = await target.boundingBox();
    }
    if (outside(box)) {
      await target.scrollIntoViewIfNeeded();
      box = await target.boundingBox();
    }
    if (!box) throw new Error(`Tour target is not visible: ${target}`);
    return {
      x: box.x + box.width * anchor.x,
      y: box.y + box.height * anchor.y,
    };
  }

  // Eased travel; the duration grows gently with distance.
  async moveTo(
    target: Locator | Point,
    options: { anchor?: Point; duration?: number } = {},
  ) {
    const to = await this.target(target, options.anchor);
    const from = this.position;
    const distance = Math.hypot(to.x - from.x, to.y - from.y);
    const duration =
      options.duration ?? Math.min(1100, Math.max(450, distance * 1.1));
    // Each step lands where the clock says it should be, so the move takes
    // its stated time whatever one mouse event costs.
    const start = Date.now();
    for (;;) {
      const t = Math.min(1, (Date.now() - start) / duration);
      const eased = ease(t);
      await this.page.mouse.move(
        from.x + (to.x - from.x) * eased,
        from.y + (to.y - from.y) * eased,
      );
      if (t === 1) break;
      await this.page.waitForTimeout(8);
    }
    this.position = to;
  }

  async click(
    target: Locator | Point,
    options: { anchor?: Point; settle?: number } = {},
  ) {
    await this.moveTo(target, { anchor: options.anchor });
    await this.pause(options.settle ?? 140);
    await this.page.mouse.down();
    await this.pause(70);
    await this.page.mouse.up();
  }

  async drag(from: Locator | Point, to: Point, duration = 900) {
    await this.moveTo(from);
    await this.pause(160);
    await this.page.mouse.down();
    await this.pause(90);
    await this.moveTo(to, { duration });
    await this.pause(90);
    await this.page.mouse.up();
  }

  // Types at a natural, readable pace.
  async type(text: string, delay = 65) {
    await this.page.keyboard.type(text, { delay });
  }

  /**
   * Types a time into a browser time field the way a person does: click the
   * hour, then type each segment while the browser moves to the next one.
   * Every keystroke leaves a complete time, so the field never blanks. The
   * replay highlights the segment being typed, as the browser does.
   */
  async typeTime(
    target: Locator,
    segments: [segment: "hour" | "minute" | "meridiem", keys: string][],
  ) {
    const hour = await target.evaluate((field) => {
      const style = getComputedStyle(field);
      return {
        x: parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth),
        width: field.getBoundingClientRect().width,
      };
    });
    await this.click(target, {
      anchor: { x: (hour.x + 8) / hour.width, y: 0.5 },
    });
    for (const [segment, keys] of segments) {
      await target.evaluate(
        (field, name) => field.setAttribute("data-tour-segment", name),
        segment,
      );
      await this.pause(260);
      for (const key of keys) {
        await this.page.keyboard.type(key);
        await this.pause(170);
      }
    }
    await target.evaluate((field) =>
      field.removeAttribute("data-tour-segment"),
    );
  }

  async replaceText(target: Locator, text: string) {
    await this.click(target);
    await this.page.keyboard.press("ControlOrMeta+A");
    await this.type(text, 55);
  }

  // Eased wheel scrolling over the element under the cursor, in whole-pixel
  // steps so the recording samples an even curve.
  async scroll(
    deltaY: number,
    duration = Math.min(1400, Math.max(800, Math.abs(deltaY) * 2.2)),
  ) {
    // Paced against the clock like moveTo, so the scroll takes its stated
    // time whatever one wheel event costs.
    const start = Date.now();
    let scrolled = 0;
    for (;;) {
      const t = Math.min(1, (Date.now() - start) / duration);
      const next = Math.round(deltaY * ease(t));
      if (next !== scrolled) {
        await this.page.mouse.wheel(0, next - scrolled);
        scrolled = next;
      }
      if (t === 1) break;
      await this.page.waitForTimeout(8);
    }
  }
}
