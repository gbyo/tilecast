// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import type { Asset, LayoutDocument, LayoutPlacement } from "../../api/types";
import { TapActionFields } from "./TapActionFields";

const mocks = vi.hoisted(() => ({
  layouts: vi.fn(),
  playlists: vi.fn(),
  createLayout: vi.fn(),
  saveLayoutDraft: vi.fn(),
  contentDefinitions: vi.fn(),
  previewSavedDataSource: vi.fn(),
}));
vi.mock("../../api/client", async (original) => {
  const module = await original<{ api: object }>();
  return { ...module, api: { ...module.api, ...mocks } };
});
vi.mock("../../auth/AuthProvider", () => ({
  useAuth: () => ({ status: { csrfToken: "csrf" } }),
}));

const summary = (id: string, name: string, publishedRevision?: number) => ({
  id,
  name,
  publishedRevision,
});

function start(rest: Partial<LayoutPlacement> = {}): LayoutDocument {
  return {
    schemaVersion: 2,
    canvas: {
      width: 1920,
      height: 1080,
      orientation: "landscape",
      backgroundColor: "#123456",
      safeAreaPercent: 5,
    },
    placements: [
      {
        id: "card",
        type: "primitive",
        name: "Rooms card",
        x: 0,
        y: 0,
        width: 400,
        height: 200,
        layer: 0,
        opacity: 1,
        visible: true,
        locked: false,
        primitive: { kind: "rectangle" },
        ...rest,
      },
    ],
  };
}

function setup(document = start(), webContent = false, content?: Asset) {
  mocks.layouts.mockResolvedValue({
    items: [
      { ...summary("person", "Person", 1), recordDataSourceId: "staff" },
      { ...summary("product", "Product", 1), recordDataSourceId: "shop" },
      summary("home", "Lobby", 1),
      summary("rooms", "Rooms", 2),
      summary("events", "Events"),
    ],
  });
  mocks.playlists.mockResolvedValue({ items: [summary("p1", "Tour", 1)] });
  const saved: LayoutDocument[] = [];
  const open = vi.fn();
  function Editor() {
    const [draft, setDraft] = useState(document);
    return (
      <TapActionFields
        item={draft.placements[0]!}
        content={content}
        document={draft}
        layoutId="home"
        layoutName="Lobby"
        webContent={webContent}
        open={open}
        update={(id, change) => {
          const next = structuredClone(draft);
          change(next.placements.find((item) => item.id === id)!);
          saved.push(next);
          setDraft(next);
        }}
      />
    );
  }
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <Editor />
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  return {
    user,
    saved,
    open,
    action: () => saved.at(-1)?.placements[0]?.interaction,
    placement: () => saved.at(-1)?.placements[0],
    choose: async (name: string, field = "Action") => {
      await user.click(await screen.findByRole("combobox", { name: field }));
      await user.click(await screen.findByRole("option", { name }));
    },
  };
}

describe("tap action fields", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("saves an action only when it has a target", async () => {
    const { user, saved, action, choose } = setup();
    await choose("Open a Layout");
    expect(saved).toHaveLength(0);
    await user.click(screen.getByRole("combobox", { name: "Layout" }));
    // The Layout itself is not a target.
    expect(await screen.findByRole("option", { name: "Rooms" })).toBeVisible();
    expect(screen.queryByRole("option", { name: "Lobby" })).toBeNull();
    await user.click(screen.getByRole("option", { name: /Events/ }));
    expect(action()).toEqual({
      label: "Rooms card",
      on: { activate: { action: "open_layout", layoutId: "events" } },
    });
    expect(screen.getByText(/Not published yet/)).toBeVisible();
    await choose("Do nothing");
    expect(action()).toBeUndefined();
  });

  it("never saves an empty label", async () => {
    const { user, saved, action, choose } = setup();
    await choose("Go back");
    const label = screen.getByRole("textbox", { name: "Label" });
    await user.clear(label);
    expect(label).toHaveValue("");
    await user.type(label, "Return");
    expect(label).toHaveValue("Return");
    expect(action()?.label).toBe("Return");
    expect(
      saved.every((item) => item.placements[0]!.interaction!.label.trim()),
    ).toBe(true);
    await user.clear(label);
    await user.tab();
    expect(label).toHaveValue(action()!.label);
  });

  it("creates a Layout with the same canvas and links to it", async () => {
    mocks.createLayout.mockResolvedValue({
      id: "new",
      draftRevision: 1,
      draft: start(),
    });
    mocks.saveLayoutDraft.mockImplementation(
      (id: string, _revision: number, draft: LayoutDocument) =>
        Promise.resolve({ id, name: "Lobby – Rooms card", draft }),
    );
    const { user, action, choose } = setup();
    await choose("Open a Layout");
    await user.click(
      screen.getByRole("button", { name: "Create a new Layout" }),
    );
    await waitFor(() =>
      expect(action()?.on.activate).toEqual({
        action: "open_layout",
        layoutId: "new",
      }),
    );
    expect(mocks.createLayout).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Lobby – Rooms card" }),
      "csrf",
    );
    expect(mocks.saveLayoutDraft.mock.calls[0]?.[2]).toMatchObject({
      canvas: { backgroundColor: "#123456" },
    });
  });

  it("reports a missing target, web content, and a small area", async () => {
    const { open, user } = setup(
      start({
        width: 20,
        interaction: {
          label: "Tour",
          on: { activate: { action: "open_playlist", playlistId: "gone" } },
        },
      }),
      true,
    );
    expect(await screen.findByText(/no longer available/)).toBeVisible();
    expect(screen.getByText(/shows a web page/)).toBeVisible();
    expect(screen.getByText(/small for a finger/)).toBeVisible();
    await user.click(screen.getByRole("combobox", { name: "Playlist" }));
    await user.click(await screen.findByRole("option", { name: "Tour" }));
    await user.click(screen.getByRole("button", { name: "Open in editor" }));
    expect(open).toHaveBeenCalledWith("/playlists/p1");
  });

  describe("for a Widget", () => {
    const widget = start({ type: "widget", widgetId: "w" });
    const list = {
      id: "w",
      widget: { provider: "list", configuration: { dataSourceId: "staff" } },
    } as unknown as Asset;
    const open = () => {
      mocks.contentDefinitions.mockResolvedValue({
        dataSources: [],
        widgets: [
          {
            id: "list",
            component: {
              interaction: {
                input: ["select", "scroll"],
                events: [
                  { name: "select", label: "", recordSource: "dataSourceId" },
                ],
              },
            },
          },
        ],
      });
      return setup(widget, false, list);
    };
    const selected = "When an item is selected";

    it("replaces the tap action and maps an event", async () => {
      const { user, placement, choose } = open();
      await choose("Go back");
      await waitFor(() => expect(mocks.contentDefinitions).toHaveBeenCalled());
      await choose("Use the Widget");
      expect(placement()).toMatchObject({
        widgetInput: { label: "Rooms card" },
      });
      expect(placement()).not.toHaveProperty("interaction");
      expect(screen.getByText("Visitors can scroll it.")).toBeVisible();

      await choose("Open its details page", selected);
      await user.click(screen.getByRole("combobox", { name: "Details page" }));
      // Only pages for the same source can show the item.
      expect(
        await screen.findByRole("option", { name: "Person" }),
      ).toBeVisible();
      expect(screen.queryByRole("option", { name: "Product" })).toBeNull();
      expect(screen.queryByRole("option", { name: "Rooms" })).toBeNull();
      await user.click(screen.getByRole("option", { name: "Person" }));
      expect(placement()?.widgetInput?.on).toEqual({
        select: { action: "open_record", layoutId: "person" },
      });

      await choose("Do nothing", selected);
      expect(placement()?.widgetInput?.on).toEqual({});
      await choose("Do nothing");
      expect(placement()).not.toHaveProperty("widgetInput");
    });

    it("creates a details page from the fields of the source", async () => {
      mocks.previewSavedDataSource.mockResolvedValue({
        fields: [
          { key: "photo", label: "Photo", type: "asset" },
          { key: "name", label: "Name", type: "text" },
          { key: "room", label: "Room", type: "text" },
          { key: "bio", label: "About", type: "text" },
        ],
        records: [],
      });
      mocks.createLayout.mockResolvedValue({
        id: "new",
        draftRevision: 1,
        draft: start(),
      });
      mocks.saveLayoutDraft.mockImplementation(
        (id: string, _revision: number, draft: LayoutDocument) =>
          Promise.resolve({ id, name: "Rooms card – details", draft }),
      );
      const { user, placement, choose } = open();
      await waitFor(() => expect(mocks.contentDefinitions).toHaveBeenCalled());
      await choose("Use the Widget");
      await choose("Open its details page", selected);
      await user.click(
        screen.getByRole("button", { name: "Create a details page" }),
      );
      await waitFor(() =>
        expect(placement()?.widgetInput?.on).toEqual({
          select: { action: "open_record", layoutId: "new" },
        }),
      );
      const draft = mocks.saveLayoutDraft.mock.calls[0]?.[2] as LayoutDocument;
      expect(draft.interaction).toEqual({ record: { dataSourceId: "staff" } });
      expect(
        draft.placements.map(({ primitive }) => [
          primitive?.binding?.prefix,
          primitive?.binding?.field,
          primitive?.binding?.record,
        ]),
      ).toEqual([
        [undefined, "name", "selected"],
        ["Room: ", "room", "selected"],
        [undefined, "bio", "selected"],
      ]);
    });
  });
});
