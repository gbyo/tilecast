// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as auth from "../auth/AuthProvider";
import { mockAuthAs } from "../test/capabilities";
import { PluginCapabilityGate } from "./PluginCapabilityGate";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function open(path = "/keypad") {
  const router = createMemoryRouter(
    [
      {
        path: "/keypad",
        element: (
          <PluginCapabilityGate capability="plugin.queue.call">
            <p>Keypad</p>
          </PluginCapabilityGate>
        ),
      },
      { path: "*", element: null },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

describe("PluginCapabilityGate", () => {
  it("shows a staff page to a role that holds the plugin capability", () => {
    mockAuthAs("custom.clerk", ["plugins.use", "plugin.queue.call"]);
    open();
    expect(screen.getByText("Keypad")).toBeInTheDocument();
  });

  it("explains the missing capability to anyone else", () => {
    mockAuthAs("editor");
    open();
    expect(screen.queryByText("Keypad")).toBeNull();
    expect(screen.getByText("You can't open this page")).toBeInTheDocument();
  });

  it("sends a signed-out visitor to sign in and back", () => {
    vi.spyOn(auth, "useAuth").mockReturnValue({
      isLoading: false,
      status: { authenticated: false, setupRequired: false },
    } as never);
    const router = open("/keypad?counter=Window+1");
    expect(router.state.location.pathname).toBe("/login");
    expect(
      new URLSearchParams(router.state.location.search).get("returnTo"),
    ).toBe("/keypad?counter=Window+1");
  });
});
