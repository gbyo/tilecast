// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api/client";
import { ApiError } from "../../api/errors";
import { BrowserPlayerSetup } from "./BrowserPlayerControls";

vi.mock("../../auth/AuthProvider", () => ({
  useAuth: () => ({ status: { csrfToken: "csrf" } }),
}));

beforeEach(() => {
  vi.stubGlobal("location", {
    protocol: "https:",
    origin: "https://signage.example.org",
  });
  vi.spyOn(api, "locations").mockResolvedValue({ items: [] } as never);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function createWith(error: Error) {
  vi.spyOn(api, "createBrowserPlayer").mockRejectedValue(error);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <BrowserPlayerSetup onOpenScreen={() => {}} onBack={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByLabelText(/screen name/i), {
    target: { value: "Lobby" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Create Browser Player" }),
  );
  return (await screen.findByRole("alert")).textContent;
}

describe("Browser Player setup errors", () => {
  it("names the setting when the public address does not match", async () => {
    expect(
      await createWith(new ApiError("no", 403, "browser_origin_required")),
    ).toContain("Set TILECAST_PUBLIC_URL to https://signage.example.org,");
  });

  it("keeps the general message for another failure", async () => {
    expect(await createWith(new Error("offline"))).toContain(
      "Check your connection",
    );
  });
});
