// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./dialog";

afterEach(cleanup);

function renderDialog(className?: string, showCloseButton = true) {
  render(
    <Dialog open>
      <DialogContent className={className} showCloseButton={showCloseButton}>
        <DialogHeader>
          <DialogTitle>Dialog title</DialogTitle>
          <DialogDescription>Dialog description</DialogDescription>
        </DialogHeader>
      </DialogContent>
    </Dialog>,
  );
  return document.body.querySelector<HTMLElement>(
    '[data-slot="dialog-content"]',
  )!;
}

describe("DialogContent sizing", () => {
  it("keeps a compact default width with viewport margins", () => {
    const dialog = renderDialog();

    expect(dialog).toHaveClass("w-[calc(100%-2rem)]", "max-w-sm");
    expect(dialog).toHaveClass("max-h-[calc(100dvh-2rem)]", "overflow-y-auto");
    expect(dialog).not.toHaveClass("sm:max-w-sm");
  });

  it("reserves inline-end space only when the close control is present", () => {
    const dialog = renderDialog();
    expect(dialog).toHaveAttribute("data-has-close", "true");
    expect(dialog.querySelector('[data-slot="dialog-header"]')).toHaveClass(
      "group-data-[has-close=true]/dialog-content:pe-10",
      "any-pointer-coarse:group-data-[has-close=true]/dialog-content:pe-14",
    );
    cleanup();
    expect(renderDialog(undefined, false)).not.toHaveAttribute(
      "data-has-close",
    );
  });

  it("allows split-pane and fullscreen dialogs to own their scrolling", () => {
    const dialog = renderDialog("overflow-hidden max-h-dvh");
    expect(dialog).toHaveClass("overflow-hidden", "max-h-dvh");
    expect(dialog).not.toHaveClass(
      "overflow-y-auto",
      "max-h-[calc(100dvh-2rem)]",
    );
  });

  it("lets callers replace the default maximum width", () => {
    const dialog = renderDialog("max-w-2xl");

    expect(dialog).toHaveClass("max-w-2xl", "w-[calc(100%-2rem)]");
    expect(dialog).not.toHaveClass("max-w-sm", "sm:max-w-sm");
  });
});
