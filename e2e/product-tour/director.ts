import type { Locator, Page } from "@playwright/test";

type Point = { x: number; y: number };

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
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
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
      options.duration ?? Math.min(900, Math.max(320, distance * 0.9));
    const frames = Math.max(2, Math.round(duration / 16));
    for (let frame = 1; frame <= frames; frame++) {
      const t = frame / frames;
      const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      await this.page.mouse.move(
        from.x + (to.x - from.x) * eased,
        from.y + (to.y - from.y) * eased,
      );
      await this.page.waitForTimeout(16);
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

  // Smooth wheel scrolling over the element under the cursor.
  async scroll(deltaY: number, duration = 700) {
    const steps = Math.max(1, Math.round(duration / 16));
    for (let step = 0; step < steps; step++) {
      await this.page.mouse.wheel(0, deltaY / steps);
      await this.page.waitForTimeout(16);
    }
  }
}
