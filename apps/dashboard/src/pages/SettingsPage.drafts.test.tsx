// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import { SettingsPage } from "./SettingsPage";
import { api } from "../api/client";
import { SidebarProvider } from "../components/ui/sidebar";
import type { SettingDefinition } from "../api/types";
import { builtinCapabilities } from "../test/capabilities";

vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    status: {
      csrfToken: "csrf",
      user: { id: "owner", role: "owner" },
      capabilities: builtinCapabilities("owner"),
    },
  }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const definition: SettingDefinition = {
  key: "organization.name",
  category: "general",
  type: "string",
  title: "Organization name",
  default: "",
  scope: "organization",
  sensitive: false,
  restartRequired: false,
  immediate: true,
  futureOnly: false,
};

it("keeps an unsaved edit while the person moves between sections", async () => {
  vi.spyOn(api, "settings").mockResolvedValue({
    schemaVersion: 1,
    revision: 1,
    values: { "organization.name": "Old school" },
    definitions: [definition],
    updatedAt: "2026-10-02T12:00:00Z",
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createMemoryRouter(
    [
      { path: "/settings/*", element: <SettingsPage /> },
      { path: "/", element: <p>Overview</p> },
    ],
    { initialEntries: ["/settings/general"] },
  );
  try {
    render(
      <QueryClientProvider client={client}>
        <SidebarProvider>
          <RouterProvider router={router} />
        </SidebarProvider>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    const name = () =>
      screen.findByRole("textbox", { name: "Organization name" });
    await user.type(await name(), " district");
    await user.click(screen.getByRole("link", { name: "Branding" }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/settings/branding"),
    );
    expect(screen.getAllByText("Unsaved").length).toBeGreaterThan(0);

    await user.click(screen.getByRole("link", { name: "General" }));
    expect(await name()).toHaveValue("Old school district");

    // Leaving Settings would discard it.
    void router.navigate("/");
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/settings/general");
  } finally {
    cleanup();
    client.clear();
  }
});
