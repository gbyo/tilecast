// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsActionBar } from "./SettingsActionBar";

afterEach(cleanup);

describe("SettingsActionBar", () => {
  it("shows the action bar only when there are unsaved changes", () => {
    const props = { saving: false, onCancel: vi.fn(), onSave: vi.fn() };
    const { container, rerender } = render(
      <SettingsActionBar {...props} dirty={false} />,
    );
    const bar = container.querySelector('[data-slot="settings-save-bar"]');
    expect(bar).toBeNull();
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    rerender(<SettingsActionBar {...props} dirty />);
    expect(
      container.querySelector('[data-slot="settings-save-bar"]'),
    ).toBeInTheDocument();
  });

  it("preserves custom labels and status-only messages", () => {
    const props = { saving: false, onCancel: vi.fn(), onSave: vi.fn() };
    const { rerender } = render(
      <SettingsActionBar
        {...props}
        dirty
        unsavedTitle="Unsaved wall"
        description={null}
        cancelLabel="Discard"
        saveLabel="Save wall"
        error="Save failed"
      />,
    );
    expect(screen.getByText("Unsaved wall")).toBeInTheDocument();
    expect(screen.getByText("Save failed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Discard" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Save wall" })).toBeEnabled();

    rerender(<SettingsActionBar {...props} dirty={false} success="Saved" />);
    expect(screen.getByText("Saved")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps unsaved actions sticky at the bottom of the settings content", () => {
    render(
      <SettingsActionBar
        dirty
        saving={false}
        onCancel={vi.fn()}
        onSave={vi.fn()}
      />,
    );

    const status = screen
      .getByText("Unsaved changes")
      .closest('[aria-live="polite"]');
    expect(status).not.toBeNull();
    expect(status).toHaveClass("sticky", "z-30");
    expect(status).toHaveClass(
      "bottom-[max(0.5rem,env(safe-area-inset-bottom))]",
    );
    expect(status).not.toHaveClass("fixed");
    expect(
      screen.getByRole("button", { name: "Save changes" }),
    ).toBeInTheDocument();
  });
});
