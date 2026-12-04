// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { GuidanceNotice } from "./GuidanceNotice";
import { ContextualGuidance } from "./ContextualGuidance";
import { useGuidanceDismissal } from "./dismissals";

let userId = "one";
let capabilities = ["schedule.edit"];
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    status: { authenticated: true, user: { id: userId }, capabilities },
  }),
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  userId = "one";
  capabilities = ["schedule.edit"];
});

describe("contextual guidance", () => {
  it("remembers dismissal for the account without hiding it for another user", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <GuidanceNotice id="tipSchedules" dismissible />,
    );
    expect(screen.getByText("Repeat a schedule")).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Dismiss Repeat a schedule" }),
    );
    expect(screen.queryByText("Repeat a schedule")).not.toBeInTheDocument();
    userId = "two";
    rerender(<GuidanceNotice id="tipSchedules" dismissible />);
    expect(screen.getByText("Repeat a schedule")).toBeVisible();
  });

  it("shows route tips only to the relevant capable account", () => {
    const { rerender } = render(
      <MemoryRouter initialEntries={["/schedules"]}>
        <ContextualGuidance />
      </MemoryRouter>,
    );
    expect(screen.getByText("Repeat a schedule")).toBeVisible();
    capabilities = [];
    rerender(
      <MemoryRouter initialEntries={["/schedules"]}>
        <ContextualGuidance />
      </MemoryRouter>,
    );
    expect(screen.queryByText("Repeat a schedule")).not.toBeInTheDocument();
  });

  it("shows a recommendation again when its affected set changes", async () => {
    function Probe({ subject }: { subject: string }) {
      const state = useGuidanceDismissal("legacy", subject);
      return state.dismissed ? null : (
        <button onClick={state.dismiss}>Dismiss fixture</button>
      );
    }
    const { rerender } = render(<Probe subject="a" />);
    await userEvent.click(screen.getByRole("button"));
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    rerender(<Probe subject="a,b" />);
    expect(screen.getByRole("button")).toBeVisible();
  });
});
