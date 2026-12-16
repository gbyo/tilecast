// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AdaptiveWorkflow,
  type AdaptiveWorkflowFrame,
} from "./AdaptiveWorkflow";

const layout = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/use-phone-layout", () => ({
  usePhoneLayout: () => layout.phone,
}));

afterEach(() => {
  cleanup();
  layout.phone = false;
});

function show(
  props: { embedded?: boolean; frame?: AdaptiveWorkflowFrame } = {},
) {
  render(
    <AdaptiveWorkflow
      {...props}
      open
      onOpenChange={() => undefined}
      title="Review package"
      description="Check what it can do."
      footer={<button type="button">Install</button>}
    >
      <p>Permissions</p>
    </AdaptiveWorkflow>,
  );
}

function slot(name: string) {
  return document.querySelector(`[data-slot="${name}"]`);
}

describe("AdaptiveWorkflow", () => {
  it("uses a centered dialog on a wide viewport", () => {
    show();
    expect(slot("dialog-content")).not.toBeNull();
    expect(screen.getByRole("dialog")).toHaveAccessibleName("Review package");
    expect(
      screen.getByRole("region", { name: "Review package" }),
    ).toHaveTextContent("Permissions");
    expect(screen.getByRole("button", { name: "Install" })).toBeVisible();
  });

  it("uses a side sheet for the side frame", () => {
    show({ frame: "side" });
    expect(slot("sheet-content")).not.toBeNull();
    expect(slot("dialog-content")).toBeNull();
  });

  it("uses one bottom drawer at phone width, whatever the frame", () => {
    layout.phone = true;
    show({ frame: "side" });
    expect(slot("drawer-content")).not.toBeNull();
    expect(slot("sheet-content")).toBeNull();
    expect(screen.getAllByText("Permissions")).toHaveLength(1);
  });

  it("renders inline with no web modal when embedded", () => {
    show({ embedded: true });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Review package" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Install" })).toBeInTheDocument();
  });
});
