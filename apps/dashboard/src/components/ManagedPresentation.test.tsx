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
import {
  InstalledManagedPresentation,
  ManagedPresentation,
  useHasManagedPresentations,
} from "./ManagedPresentation";

const capabilities = vi.hoisted(() => ({
  list: ["widget.edit", "playlist.read"],
}));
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
  capabilities.list = ["widget.edit", "playlist.read"];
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

function renderPresentation(
  item: PackagePlaylist,
  element = <ManagedPresentation presentation={item} />,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/content"]}>
        <Routes>
          <Route path="/content" element={element} />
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

function AddManaged() {
  return useHasManagedPresentations() ? <p>Add managed</p> : <p>No managed</p>;
}

describe("legacy managed presentations in Studio", () => {
  it("stays on the package page after a feed took it over", async () => {
    vi.spyOn(api, "packagePlaylists").mockResolvedValue([presentation(true)]);
    renderPresentation(
      presentation(true),
      <InstalledManagedPresentation
        packageId="example.repository-status"
        requested={false}
      />,
    );
    expect(
      await screen.findByRole("button", { name: "Create editable copy" }),
    ).toBeInTheDocument();
  });

  it("shows nothing for a package that neither requests nor has one", async () => {
    const list = vi.spyOn(api, "packagePlaylists").mockResolvedValue([]);
    const { container } = renderPresentation(
      presentation(true),
      <InstalledManagedPresentation
        packageId="example.repository-status"
        requested={false}
      />,
    );
    await vi.waitFor(() => expect(list).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("offers managed composition only while one remains", async () => {
    vi.spyOn(api, "packagePlaylists").mockResolvedValueOnce([]);
    renderPresentation(presentation(true), <AddManaged />);
    expect(await screen.findByText("No managed")).toBeInTheDocument();
    cleanup();
    vi.spyOn(api, "packagePlaylists").mockResolvedValueOnce([
      presentation(false),
    ]);
    renderPresentation(presentation(false), <AddManaged />);
    expect(await screen.findByText("Add managed")).toBeInTheDocument();
  });

  it("keeps managed composition after a failed load, for the picker's retry", async () => {
    vi.spyOn(api, "packagePlaylists").mockRejectedValueOnce(
      new Error("offline"),
    );
    renderPresentation(presentation(false), <AddManaged />);
    expect(await screen.findByText("Add managed")).toBeInTheDocument();
  });
});
