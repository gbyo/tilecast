import type { Locator, Page } from "@playwright/test";

type Point = { x: number; y: number };

// Ease-in-out cubic: starts and stops gently, like a hand on a trackpad.
const ease = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

// Minimum jerk, the profile of a deliberate hand movement: it speeds up and
// slows down with no sudden change of acceleration and a lower peak speed
// than the cubic, so a dragged layer glides rather than lunges.
const steady = (t: number) => t * t * t * (10 - 15 * t + 6 * t * t);

// Moves the real Playwright mouse the way a presenter does: eased, at a
// comfortable speed, with a short settle before each click. rrweb records
// these pointer events, so the replayed cursor follows the same path.
export class Director {
  private position: Point = { x: 1180, y: 640 };

  // A pace below 1 shortens every pause, move, drag, and scroll of a long
  // chapter, including those with a stated duration.
  constructor(
    private readonly page: Page,
    private readonly pace = 1,
  ) {}

  /**
   * Calls step with the eased progress of a motion until its duration has
   * passed, about once a frame. Each step lands where the clock says, so a
   * motion takes its stated time whatever one event costs. When the page is
   * busy (Studio rendering a Layout after an edit, for example), a delayed
   * step counts as at most two frames, so the motion resumes where it stopped
   * instead of leaping ahead in the replay.
   */
  private async animate(
    duration: number,
    step: (progress: number) => Promise<void>,
    profile = ease,
  ) {
    let elapsed = 0;
    let last = Date.now();
    for (;;) {
      const now = Date.now();
      elapsed += Math.min(now - last, 34);
      last = now;
      const t = Math.min(1, elapsed / duration);
      await step(profile(t));
      if (t === 1) break;
      await this.page.waitForTimeout(8);
    }
  }

  async start(at: Point = this.position) {
    this.position = at;
    await this.page.mouse.move(at.x, at.y);
  }

  async pause(milliseconds: number) {
    await this.page.waitForTimeout(milliseconds * this.pace);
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
      (options.duration ?? Math.min(1100, Math.max(450, distance * 1.1))) *
      this.pace;
    await this.animate(duration, (eased) =>
      this.page.mouse.move(
        from.x + (to.x - from.x) * eased,
        from.y + (to.y - from.y) * eased,
      ),
    );
    this.position = to;
  }

  /**
   * Carries the pressed pointer to a point the way a hand does: along a
   * slight arc, never a ruled line, with minimum-jerk timing. A layer under
   * the pointer follows it exactly, so the point must be one the editor can
   * reach; past the canvas edge the layer would stop and the pointer would
   * leave it behind.
   */
  private async carry(to: Point, stated?: number) {
    const from = this.position;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const distance = Math.hypot(dx, dy);
    const duration = (stated ?? Math.min(1400, 450 + distance)) * this.pace;
    // The arc bows to one side by a small share of the distance.
    const bow = distance ? Math.min(28, distance * 0.07) / distance : 0;
    const control = {
      x: (from.x + to.x) / 2 - dy * bow,
      y: (from.y + to.y) / 2 + dx * bow,
    };
    await this.animate(
      duration,
      (t) => {
        const u = 1 - t;
        return this.page.mouse.move(
          u * u * from.x + 2 * u * t * control.x + t * t * to.x,
          u * u * from.y + 2 * u * t * control.y + t * t * to.y,
        );
      },
      steady,
    );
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

  // Double-clicks at an offset in pixels from the target's corner, such as
  // over one word of a field.
  async doubleClick(target: Locator, offset: Point) {
    const corner = await this.target(target, { x: 0, y: 0 });
    await this.moveTo({ x: corner.x + offset.x, y: corner.y + offset.y });
    await this.pause(140);
    await this.page.mouse.dblclick(this.position.x, this.position.y);
  }

  // Presses, holds a moment as a hand takes hold, carries the pointer to the
  // point, and lets go once it has come to rest. Without a duration, a longer
  // drag takes longer.
  async drag(from: Locator | Point, to: Point, duration?: number) {
    await this.moveTo(from);
    await this.pause(160);
    await this.page.mouse.down();
    await this.pause(140);
    await this.carry(to, duration);
    await this.pause(160);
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

  // Eased two-axis wheel panning of the area under the cursor.
  async pan(deltaX: number, deltaY: number, stated = 500) {
    const moved = { x: 0, y: 0 };
    await this.animate(stated * this.pace, async (eased) => {
      const x = Math.round(deltaX * eased);
      const y = Math.round(deltaY * eased);
      if (x !== moved.x || y !== moved.y)
        await this.page.mouse.wheel(x - moved.x, y - moved.y);
      moved.x = x;
      moved.y = y;
    });
  }

  // Eased wheel scrolling over the element under the cursor, in whole-pixel
  // steps so the recording samples an even curve.
  async scroll(
    deltaY: number,
    stated = Math.min(1400, Math.max(800, Math.abs(deltaY) * 2.2)),
  ) {
    let scrolled = 0;
    await this.animate(stated * this.pace, async (eased) => {
      const next = Math.round(deltaY * eased);
      if (next !== scrolled) {
        await this.page.mouse.wheel(0, next - scrolled);
        scrolled = next;
      }
    });
  }
}
