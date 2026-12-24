// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import { useEffect, useRef } from "react";
import type { LayoutPlacement, LayoutTapAction } from "../api/types";
import type { VisitorWidget } from "../components/layout-editor/visitorWidgets";
import type { SelectedRecord } from "../content/selectedRecord";
import { LayoutPreviewPage } from "./LayoutPreviewPage";

const mocks = vi.hoisted(() => ({
  layout: vi.fn(),
  playlist: vi.fn(),
  settings: vi.fn(),
  asset: vi.fn(),
  contentDefinitions: vi.fn(),
  previewSavedDataSource: vi.fn(),
}));
vi.mock("../api/client", async (original) => {
  const module = await original<{ api: object }>();
  return { ...module, api: { ...module.api, ...mocks } };
});
vi.mock("../auth/AuthProvider", () => ({
  useAuth: () => ({ status: { authenticated: true } }),
}));
// The Widget itself has its own tests. This one selects an item when the
// visitor activates it.
vi.mock("../components/layout-editor/V2ZonePreview", async (original) => ({
  ...(await original<object>()),
  V2ZonePreview: ({
    visitor,
    record,
  }: {
    visitor?: VisitorWidget;
    record?: SelectedRecord;
  }) => {
    const box = useRef<HTMLDivElement>(null);
    useEffect(
      () =>
        visitor?.connect(box.current!, (input) => {
          if (input.type !== "activate") return;
          visitor.onAction?.({ event: "select", recordId: "r2" });
        }),
      [visitor],
    );
    return (
      <div ref={box}>
        {visitor && `view ${JSON.stringify(visitor.interaction.view)}`}
        {record && `only ${record.recordId}`}
      </div>
    );
  },
}));
vi.mock("./PlaylistPreviewPage", () => ({
  PlaylistPreviewPage: ({ onComplete }: { onComplete: () => void }) => (
    <button onClick={onComplete}>End of playlist</button>
  ),
}));

const card = (label: string, activate: LayoutTapAction): LayoutPlacement => ({
  id: label,
  type: "primitive",
  name: label,
  x: 0,
  y: 0,
  width: 400,
  height: 200,
  layer: 0,
  opacity: 1,
  visible: true,
  locked: false,
  primitive: { kind: "rectangle" },
  interaction: { label, on: { activate } },
});
const layout = (
  id: string,
  publishedRevision: number | null,
  ...placements: LayoutPlacement[]
) => ({
  id,
  name: `Layout ${id}`,
  publishedRevision,
  draft: {
    schemaVersion: 2,
    canvas: {
      width: 1920,
      height: 1080,
      orientation: "landscape",
      backgroundColor: "#000000",
      safeAreaPercent: 5,
    },
    placements,
    interaction: { idleSeconds: 20, warningSeconds: 5 },
  },
});

async function open(id: string) {
  render(
    <MemoryRouter initialEntries={[`/layouts/${id}/preview`]}>
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <Routes>
          <Route path="/layouts/:id/preview" element={<LayoutPreviewPage />} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  // A page ignores taps for a moment, as on a Player.
  await pass(400);
}
const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const tap = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await pass(400);
};

beforeEach(() => {
  vi.useFakeTimers();
  mocks.settings.mockResolvedValue({ values: {} });
  mocks.playlist.mockResolvedValue({ id: "p", name: "Tour", items: [] });
  const pages: Record<string, object> = {
    start: layout(
      "start",
      1,
      card("Rooms", { action: "open_layout", layoutId: "rooms" }),
      card("Tour", { action: "open_playlist", playlistId: "p" }),
      card("Unused", { action: "home" }),
    ),
    rooms: layout(
      "rooms",
      null,
      card("Room 12", { action: "open_layout", layoutId: "room" }),
    ),
    room: layout("room", 1, card("Leave", { action: "back" })),
    plain: layout("plain", 1),
  };
  mocks.layout.mockImplementation((id: string) =>
    pages[id]
      ? Promise.resolve(pages[id])
      : Promise.reject(new Error("not found")),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it("follows taps, and offers a way back on a page without one", async () => {
  await open("start");
  expect(screen.queryByRole("button", { name: "Unused" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Home" })).toBeNull();
  await tap("Rooms");
  expect(screen.getByText(/Layout rooms is not published/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Home" })).toBeVisible();
  await tap("Room 12");
  expect(screen.getByText("Showing Layout room")).toBeVisible();
  // This page has its own control.
  expect(screen.queryByRole("button", { name: "Home" })).toBeNull();
  await tap("Leave");
  await tap("Home");
  expect(screen.getByRole("button", { name: "Tour" })).toBeVisible();
});

it("goes back after a playlist played once", async () => {
  await open("start");
  await tap("Tour");
  expect(screen.getByRole("button", { name: "Home" })).toBeVisible();
  await tap("End of playlist");
  expect(screen.getByRole("button", { name: "Tour" })).toBeVisible();
});

it("asks for the visitor and then starts over", async () => {
  await open("start");
  await tap("Rooms");
  await pass(15_000);
  expect(screen.getByText("Are you still there?")).toBeVisible();
  await tap("Continue");
  expect(screen.queryByText("Are you still there?")).toBeNull();
  expect(screen.getByRole("button", { name: "Room 12" })).toBeVisible();
  await pass(21_000);
  expect(screen.getByRole("button", { name: "Rooms" })).toBeVisible();
});

/** A Widget that selects "r2" and opens the page of a person. */
function openStaff(interaction: object) {
  const widget = (rest: Partial<LayoutPlacement>): LayoutPlacement => ({
    ...card("Staff", { action: "home" }),
    type: "widget",
    primitive: undefined,
    interaction: undefined,
    widgetId: "w",
    ...rest,
  });
  const start = layout(
    "staff",
    1,
    widget({
      widgetInput: {
        label: "Staff list",
        on: { select: { action: "open_record", layoutId: "person" } },
      },
    }),
  );
  const person = layout("person", 1, widget({ record: "selected" }), {
    ...card("Name", { action: "home" }),
    interaction: undefined,
    primitive: {
      kind: "text",
      binding: {
        dataSourceId: "s",
        field: "title",
        prefix: "Name: ",
        record: "selected",
      },
    },
  });
  Object.assign(person.draft.interaction, interaction);
  mocks.layout.mockImplementation((id: string) =>
    Promise.resolve(id === "staff" ? start : person),
  );
  mocks.asset.mockResolvedValue({
    id: "w",
    type: "widget",
    widget: { provider: "list", configuration: { dataSourceId: "s" } },
  });
  mocks.contentDefinitions.mockResolvedValue({
    dataSources: [],
    widgets: [
      {
        id: "list",
        configurationSchema: { fields: [] },
        component: {
          type: "tilecast.list",
          version: 1,
          tagName: "tc-widget-list",
          entrypoint: "index.ts",
          configTemplate: {},
          empty: "render",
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
  mocks.previewSavedDataSource.mockImplementation((id: string) =>
    Promise.resolve({
      fields: [{ key: "title", label: "Title", type: "text" }],
      records: [
        { id: "r1", values: { title: "Ada" } },
        ...(id === "s" ? [{ id: "r2", values: { title: "Grace" } }] : []),
      ],
    }),
  );
}

it("opens the selected item of a Widget", async () => {
  openStaff({ record: { dataSourceId: "s" } });
  await open("staff");
  expect(screen.getByText("view undefined")).toBeInTheDocument();
  await tap("Staff list");
  fireEvent.keyDown(document.body, { key: "Enter" });
  await pass(400);
  expect(screen.getByText("Name: Grace")).toBeInTheDocument();
  expect(screen.getByText("only r2")).toBeInTheDocument();
  await tap("Home");
  expect(screen.getByRole("button", { name: "Staff list" })).toBeVisible();
  expect(screen.getByText("view undefined")).toBeInTheDocument();
});

it.each([
  ["has no such item", { record: { dataSourceId: "other" } }],
  ["is an ordinary Layout", {}],
])("ignores a selected item when the page %s", async (_name, interaction) => {
  openStaff(interaction);
  await open("staff");
  await tap("Staff list");
  fireEvent.keyDown(document.body, { key: "Enter" });
  await pass(400);
  expect(screen.queryByRole("button", { name: "Home" })).toBeNull();
  expect(screen.getByRole("button", { name: "Staff list" })).toBeVisible();
});

it("shows a sample on a details page, and lets the author change it", async () => {
  const page = layout("person", null, {
    ...card("Name", { action: "home" }),
    interaction: undefined,
    primitive: {
      kind: "text",
      binding: { dataSourceId: "s", field: "title", record: "selected" },
    },
  });
  Object.assign(page.draft.interaction, { record: { dataSourceId: "s" } });
  mocks.layout.mockResolvedValue(page);
  mocks.previewSavedDataSource.mockResolvedValue({
    fields: [
      { key: "email", label: "Email", type: "text" },
      { key: "title", label: "Title", type: "text" },
    ],
    records: [
      { id: "r1", values: { email: "a@example.org", title: "Ada" } },
      { id: "r2", values: { email: "g@example.org", title: "Grace" } },
    ],
  });
  await open("person");
  const sample = screen.getByRole("combobox", { name: "Sample item" });
  expect(sample).toHaveTextContent("Ada");
  fireEvent.click(sample);
  await pass(100);
  const option = screen.getByRole("option", { name: "Grace" });
  fireEvent.pointerDown(option, { pointerType: "mouse" });
  fireEvent.click(option, { detail: 1 });
  await pass(100);
  expect(sample).toHaveTextContent("Grace");
  expect(screen.getAllByText("Grace").length).toBeGreaterThan(1);
});

it("adds nothing to a Layout without actions", async () => {
  await open("plain");
  expect(screen.queryByRole("button", { name: "Show tap areas" })).toBeNull();
  await pass(60_000);
  expect(screen.queryByText("Are you still there?")).toBeNull();
});

it("leaves out a group whose value is empty, as a Player does", async () => {
  mocks.previewSavedDataSource.mockResolvedValue({
    fields: [{ key: "title", label: "title", type: "text" }],
    records: [],
  });
  const text = (id: string, groupId?: string): LayoutPlacement => {
    const layer = card(id, { action: "home" });
    delete layer.interaction;
    return { ...layer, groupId, primitive: { kind: "text", text: id } };
  };
  const group = (id: string, empty: boolean): LayoutPlacement => ({
    ...text(id),
    primitive: {
      kind: "group",
      ...(empty && {
        binding: { dataSourceId: "s", field: "title", hideWhenEmpty: true },
      }),
    },
  });
  mocks.layout.mockResolvedValue(
    layout(
      "a",
      1,
      group("empty-group", true),
      text("hidden", "empty-group"),
      group("other-group", false),
      text("shown", "other-group"),
    ),
  );
  await open("a");
  expect(screen.getByText("shown")).toBeVisible();
  expect(screen.queryByText("hidden")).toBeNull();
  expect(screen.queryByText("other-group")).toBeNull();
});

it("leaves no control where a screen hides a group", async () => {
  mocks.previewSavedDataSource.mockResolvedValue({
    fields: [{ key: "title", label: "Title", type: "text" }],
    records: [{ id: "r1", values: { title: "" } }],
  });
  const member: LayoutPlacement = {
    ...card("Hidden", { action: "home" }),
    groupId: "g",
  };
  const group: LayoutPlacement = {
    ...card("g", { action: "home" }),
    interaction: undefined,
    primitive: {
      kind: "group",
      binding: { dataSourceId: "s", field: "title", hideWhenEmpty: true },
    },
  };
  const page = layout(
    "grouped",
    1,
    group,
    member,
    card("Shown", { action: "open_layout", layoutId: "room" }),
  );
  mocks.layout.mockResolvedValue(page);
  await open("grouped");
  expect(screen.getByRole("button", { name: "Shown" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Hidden" })).toBeNull();
});
