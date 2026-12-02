// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsActionBar } from "./SettingsActionBar";

afterEach(cleanup);

describe("SettingsActionBar", () => {
  it("keeps unsaved actions in flow at the safe-area bottom", () => {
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
    expect(status).toHaveClass(
      "sticky",
      "bottom-[max(0.5rem,env(safe-area-inset-bottom))]",
      "z-30",
    );
    expect(status).not.toHaveClass("fixed");
    expect(
      screen.getByRole("button", { name: "Save changes" }),
    ).toBeInTheDocument();
  });
});
