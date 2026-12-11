// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { PackagePlaylist } from "../api/domains/playlists";
import "../i18n";
import { ManagedPresentation } from "./ManagedPresentation";

const capabilities = vi.hoisted(() => ({ list: ["widget.edit"] }));
const libraryMode = vi.hoisted(() => ({ value: "all" }));

vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({
    status: { csrfToken: "csrf", capabilities: capabilities.list },
  }),
}));
vi.mock("../content/mediaPermissions", () => ({
  useMyAccess: () => ({
    data: { content: { libraryMode: libraryMode.value } },
  }),
}));
vi.mock("./playlist-editor/playlistEditorModel", () => ({
  useOpenPlaylistPreview: () => () => {},
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  capabilities.list = ["widget.edit"];
  libraryMode.value = "all";
});

const presentation = (adopted: boolean): PackagePlaylist => ({
  playlistId: "33333333-3333-4333-8333-333333333333",
  name: "Repository status",
  packageId: "example.repository-status",
  packageName: "Repository Status",
  packageVersion: "2.0.0",
  widgetId: "22222222-2222-4222-8222-222222222222",
  adopted,
});

function renderPresentation(item: PackagePlaylist) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/content"]}>
        <Routes>
          <Route
            path="/content"
            element={<ManagedPresentation presentation={item} />}
          />
          <Route path="/widgets/:id" element={<p>Widget editor</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("ManagedPresentation", () => {
  it("offers no copy before a feed takes over the presentation", () => {
    renderPresentation(presentation(false));
    expect(
      screen.queryByRole("button", { name: "Create editable copy" }),
    ).not.toBeInTheDocument();
  });

  it("copies the Widget of an adopted presentation and opens the copy", async () => {
    const copy = vi
      .spyOn(api, "createEditableWidgetCopy")
      .mockResolvedValue({ id: "copy-1" } as Awaited<
        ReturnType<typeof api.createEditableWidgetCopy>
      >);
    renderPresentation(presentation(true));
    expect(
      screen.getByText(/The package now publishes this data as a feed/),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Create editable copy" }),
    );
    expect(copy).toHaveBeenCalledWith(
      "22222222-2222-4222-8222-222222222222",
      "csrf",
    );
    expect(await screen.findByText("Widget editor")).toBeInTheDocument();
  });

  it("offers the copy only to people who edit Widgets", () => {
    capabilities.list = [];
    renderPresentation(presentation(true));
    expect(
      screen.queryByRole("button", { name: "Create editable copy" }),
    ).not.toBeInTheDocument();
  });

  it("offers no copy to an editor scoped to part of the library", () => {
    libraryMode.value = "selected";
    renderPresentation(presentation(true));
    expect(
      screen.queryByRole("button", { name: "Create editable copy" }),
    ).not.toBeInTheDocument();
  });
});
