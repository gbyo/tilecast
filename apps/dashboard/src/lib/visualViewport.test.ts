// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { observeVisualViewport } from "./visualViewport";

function setupViewport() {
  const visual = Object.assign(new EventTarget(), {
    height: 800,
    offsetTop: 0,
    scale: 1,
  });
  vi.stubGlobal("visualViewport", visual);
  vi.stubGlobal("innerHeight", 800);
  const dispose = observeVisualViewport(window);
  return { visual, dispose };
}

const root = document.documentElement;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("observeVisualViewport", () => {
  it("tracks keyboard resize and viewport panning, then restores normal geometry", () => {
    const { visual, dispose } = setupViewport();
    expect(root.dataset.visualViewportConstrained).toBeUndefined();
    visual.height = 320;
    visual.dispatchEvent(new Event("resize"));
    expect(root.dataset.visualViewportConstrained).toBe("true");
    expect(root.style.getPropertyValue("--studio-visible-height")).toBe(
      "320px",
    );
    visual.offsetTop = 60;
    visual.dispatchEvent(new Event("scroll"));
    expect(root.style.getPropertyValue("--studio-visible-top")).toBe("60px");
    visual.height = 800;
    visual.offsetTop = 0;
    visual.dispatchEvent(new Event("resize"));
    expect(root.dataset.visualViewportConstrained).toBeUndefined();
    expect(root.style.getPropertyValue("--studio-visible-height")).toBe("");
    dispose();
  });

  it("does not reposition dialogs during pinch zoom", () => {
    const { visual, dispose } = setupViewport();
    visual.height = 400;
    visual.scale = 2;
    visual.dispatchEvent(new Event("resize"));
    expect(root.dataset.visualViewportConstrained).toBeUndefined();
    visual.scale = 1;
    visual.dispatchEvent(new Event("resize"));
    expect(root.dataset.visualViewportConstrained).toBe("true");
    visual.scale = 1.5;
    visual.dispatchEvent(new Event("resize"));
    expect(root.dataset.visualViewportConstrained).toBeUndefined();
    dispose();
  });

  it("leaves browsers that resize the layout viewport alone and removes listeners on teardown", () => {
    const { visual, dispose } = setupViewport();
    vi.stubGlobal("innerHeight", 400);
    visual.height = 400;
    window.dispatchEvent(new Event("resize"));
    expect(root.dataset.visualViewportConstrained).toBeUndefined();
    visual.height = 250;
    visual.dispatchEvent(new Event("resize"));
    expect(root.dataset.visualViewportConstrained).toBe("true");
    dispose();
    expect(root.dataset.visualViewportConstrained).toBeUndefined();
    expect(root.style.getPropertyValue("--studio-visible-top")).toBe("");
    visual.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("resize"));
    expect(root.dataset.visualViewportConstrained).toBeUndefined();
  });

  it("is a no-op when VisualViewport is unavailable", () => {
    vi.stubGlobal("visualViewport", undefined);
    expect(() => observeVisualViewport(window)()).not.toThrow();
    expect(root.dataset.visualViewportConstrained).toBeUndefined();
  });
});
