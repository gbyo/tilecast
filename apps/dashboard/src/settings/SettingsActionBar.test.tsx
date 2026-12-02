// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsActionBar } from "./SettingsActionBar";

afterEach(cleanup);

describe("SettingsActionBar", () => {
  it("keeps unsaved actions sticky within the settings page", () => {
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
    expect(status).toHaveClass("sticky", "w-full", "min-w-0", "z-30");
    expect(status).not.toHaveClass("fixed");
    expect(
      screen.getByRole("button", { name: "Save changes" }),
    ).toBeInTheDocument();
  });
});
