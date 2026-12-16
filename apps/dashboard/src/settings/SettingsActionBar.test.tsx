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
    expect(
      container.querySelector('[data-slot="settings-save-bar"]'),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    rerender(<SettingsActionBar {...props} dirty />);
    expect(
      container.querySelector('[data-slot="settings-save-bar"]'),
    ).toBeInTheDocument();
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
