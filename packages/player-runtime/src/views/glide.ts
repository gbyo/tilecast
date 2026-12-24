/**
 * One finger scrolls a Widget. The content follows the finger once for each
 * frame. When the finger leaves in motion, the content slows down as it does on
 * a phone.
 */

/** The time in which the speed falls to about a third. */
const DECAY_MS = 325;
/** The last part of the movement that decides the speed. */
const SAMPLE_MS = 100;
/** Pixels for each millisecond. A slower movement is not visible. */
const MINIMUM_SPEED = 0.03;
const LONGEST_FRAME_MS = 50;

interface Sample {
  x: number;
  y: number;
  at: number;
}

export class Glide {
  private samples: Sample[] = [];
  private sent: { x: number; y: number } = { x: 0, y: 0 };
  private frame: number | null = null;

  constructor(
    private readonly scroll: (
      x: number,
      y: number,
      dx: number,
      dy: number,
    ) => void,
  ) {}

  start(x: number, y: number, at: number): void {
    this.stop();
    this.samples = [{ x, y, at }];
    this.sent = { x, y };
  }

  move(x: number, y: number, at: number): void {
    this.samples.push({ x, y, at });
    this.samples = this.samples.filter(
      (sample, index) =>
        at - sample.at <= SAMPLE_MS || index === this.samples.length - 1,
    );
    this.frame ??= requestAnimationFrame(() => {
      this.frame = null;
      this.flush();
    });
  }

  release(at: number): void {
    this.cancel();
    this.flush();
    const last = this.samples.at(-1);
    const first = this.samples.find((sample) => at - sample.at <= SAMPLE_MS);
    if (!last || !first || last.at <= first.at) return this.stop();
    let vx = (first.x - last.x) / (last.at - first.at);
    let vy = (first.y - last.y) / (last.at - first.at);
    let before: number | null = null;
    const step = (now: number) => {
      const elapsed = Math.min(LONGEST_FRAME_MS, now - (before ?? now));
      before = now;
      if (elapsed > 0) {
        this.scroll(last.x, last.y, vx * elapsed, vy * elapsed);
        const slower = Math.exp(-elapsed / DECAY_MS);
        vx *= slower;
        vy *= slower;
      }
      this.frame =
        Math.hypot(vx, vy) < MINIMUM_SPEED ? null : requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }

  stop(): void {
    this.cancel();
    this.samples = [];
  }

  private flush(): void {
    const last = this.samples.at(-1);
    if (!last) return;
    const dx = this.sent.x - last.x;
    const dy = this.sent.y - last.y;
    this.sent = { x: last.x, y: last.y };
    if (dx !== 0 || dy !== 0) this.scroll(last.x, last.y, dx, dy);
  }

  private cancel(): void {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }
}
