// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { LayoutPageMap } from "../../api/types";
import { PageMapDialog } from "./PageMapDialog";

const mocks = vi.hoisted(() => ({
  layoutPageMap: vi.fn(),
  layout: vi.fn(),
  publishLayout: vi.fn(),
}));
vi.mock("../../api/client", async (original) => {
  const module = await original<{ api: object }>();
  return { ...module, api: { ...module.api, ...mocks } };
});
vi.mock("../../auth/AuthProvider", () => ({
  useAuth: () => ({ status: { csrfToken: "csrf" } }),
}));

const link = (layoutId: string, label: string) => ({
  layoutId,
  label,
  action: "open_layout" as const,
});
const map: LayoutPageMap = {
  exceeded: false,
  pages: [
    {
      type: "layout",
      id: "home",
      name: "Lobby",
      state: "published",
      openedFrom: [link("rooms", "Start")],
    },
    {
      type: "layout",
      id: "rooms",
      name: "Rooms",
      state: "unpublished",
      openedFrom: [link("home", "Room list")],
    },
    {
      type: "playlist",
      id: "tour",
      name: "Tour",
      state: "changed",
      openedFrom: [link("rooms", "Video tour")],
    },
    {
      type: "layout",
      id: "gone",
      name: "",
      state: "deleted",
      openedFrom: [link("home", "Events")],
    },
  ],
};

function setup(canPublish = true, data = map) {
  mocks.layoutPageMap.mockResolvedValue(data);
  const openEditor = vi.fn();
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <PageMapDialog
        layoutId="home"
        open
        canPublish={canPublish}
        onOpenChange={() => undefined}
        openEditor={openEditor}
      />
    </QueryClientProvider>,
  );
  return openEditor;
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("lists what opens each page and which links do nothing", async () => {
  const openEditor = setup();
  expect(await screen.findByText("Visitors start here")).toBeInTheDocument();
  expect(screen.getByText("“Room list” on Lobby")).toBeInTheDocument();
  expect(screen.getByText("“Video tour” on Rooms")).toBeInTheDocument();
  expect(screen.getByText("Not published")).toBeInTheDocument();
  expect(screen.getByText("Unpublished changes")).toBeInTheDocument();
  expect(screen.getByText("Deleted content")).toBeInTheDocument();
  // The unpublished and the deleted page, but not the changed playlist.
  expect(
    screen.getAllByText("On a screen, a tap that opens it does nothing."),
  ).toHaveLength(2);
  expect(
    screen.queryByRole("button", { name: "Deleted content" }),
  ).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Tour" }));
  expect(openEditor).toHaveBeenCalledWith("/playlists/tour");
});

it("publishes only the linked Layouts that were never published", async () => {
  mocks.layout.mockResolvedValue({ id: "rooms", draftRevision: 4 });
  mocks.publishLayout.mockResolvedValue({ id: "revision", revision: 1 });
  setup();
  await userEvent.click(
    await screen.findByRole("button", { name: "Publish 1 linked Layout" }),
  );
  await waitFor(() => expect(mocks.layoutPageMap).toHaveBeenCalledTimes(2));
  expect(mocks.publishLayout.mock.calls).toEqual([["rooms", 4, "csrf"]]);
});

it("leaves a page that was published while the map was open", async () => {
  mocks.layout.mockResolvedValue({
    id: "rooms",
    draftRevision: 6,
    publishedRevision: 1,
  });
  setup();
  await userEvent.click(
    await screen.findByRole("button", { name: "Publish 1 linked Layout" }),
  );
  await waitFor(() => expect(mocks.layoutPageMap).toHaveBeenCalledTimes(2));
  expect(mocks.publishLayout).not.toHaveBeenCalled();
});

it("offers no publishing without permission", async () => {
  setup(false, { ...map, exceeded: true });
  await screen.findByText("Visitors start here");
  expect(
    screen.getByText(/more than 64 Layouts or 32 playlists/),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /Publish/ }),
  ).not.toBeInTheDocument();
});
