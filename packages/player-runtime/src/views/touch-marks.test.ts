// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { ManualClock } from "../clock/scheduler";
import { TOUCH_MARK_MS, TouchMarks } from "./touch-marks";

describe("touch marks", () => {
  let layer: HTMLElement;
  let clock: ManualClock;
  let marks: TouchMarks;
  const touch = (clientX: number, clientY: number) =>
    layer.dispatchEvent(
      new MouseEvent("pointerdown", { clientX, clientY, bubbles: true }),
    );
  const shown = () =>
    [...layer.querySelectorAll<HTMLElement>(".touch-mark")].map((mark) => [
      mark.style.left,
      mark.style.top,
    ]);

  beforeEach(() => {
    layer = document.createElement("div");
    clock = new ManualClock({ wallMs: 0 });
    marks = new TouchMarks(layer, clock);
  });

  it("marks each touch where it lands, then removes it", () => {
    marks.start();
    touch(120, 340);
    clock.advance(500);
    touch(900, 20);
    expect(shown()).toEqual([
      ["120px", "340px"],
      ["900px", "20px"],
    ]);
    clock.advance(TOUCH_MARK_MS - 500);
    expect(shown()).toEqual([["900px", "20px"]]);
    clock.advance(500);
    expect(shown()).toEqual([]);
  });

  it("ignores touches before it starts and after it stops", () => {
    touch(1, 1);
    expect(shown()).toEqual([]);
    marks.start();
    touch(2, 2);
    marks.stop();
    expect(shown()).toEqual([]);
    expect(layer.classList.contains("visible")).toBe(false);
    touch(3, 3);
    expect(shown()).toEqual([]);
  });

  it("draws one mark for a touch when identify repeats", () => {
    marks.start();
    marks.start();
    touch(5, 5);
    expect(shown()).toHaveLength(1);
  });

  it("bounds the marks and drops the oldest", () => {
    marks.start();
    for (let index = 0; index < 14; index += 1) touch(index, 0);
    expect(shown()).toHaveLength(10);
    expect(shown()[0]).toEqual(["4px", "0px"]);
  });
});
