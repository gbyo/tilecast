// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { shouldHandleStudioShortcut } from "./studioShortcuts";

afterEach(() => {
  document.body.replaceChildren();
});

function shortcut(target: HTMLElement, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key: "b",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
    ...options,
  });
  target.dispatchEvent(event);
  return shouldHandleStudioShortcut(event, "b");
}

describe("Studio keyboard shortcuts", () => {
  it("accepts the shell shortcut outside editing surfaces", () => {
    expect(shortcut(document.body)).toBe(true);
  });

  it("does not capture typing or modified shortcuts", () => {
    const input = document.createElement("input");
    document.body.append(input);
    expect(shortcut(input)).toBe(false);
    expect(shortcut(document.body, { shiftKey: true })).toBe(false);
    expect(shortcut(document.body, { repeat: true })).toBe(false);
  });

  it("leaves a higher-priority dialog in control", () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("data-open", "");
    document.body.append(dialog);
    expect(shortcut(document.body)).toBe(false);
  });
});
