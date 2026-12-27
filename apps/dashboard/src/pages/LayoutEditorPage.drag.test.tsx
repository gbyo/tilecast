// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import * as fontsApi from "../api/fonts";
import { toast } from "../components/ui/toast";
import * as authModule from "../auth/AuthProvider";
import type {
  Asset,
  Layout,
  LayoutDocument,
  LayoutPlacement,
} from "../api/types";
import * as previewCapture from "../content/widgetPreviewCapture";
import { createPrimitivePlacement } from "../components/layout-editor/layoutEditorHelpers";
import { LayoutEditorPage } from "./LayoutEditorPage";

// These tests exercise the pointer-drag move handler inside LayoutEditorPage,
// specifically the "snap first, then clamp" ordering used when dragging a
// placement: clamping must run last so an edge-placed item can never be
// snapped back outside the canvas (see LayoutEditorPage.tsx beginMove/move).

const canvas: LayoutDocument["canvas"] = {
  width: 1920,
  height: 1080,
  orientation: "landscape",
  backgroundColor: "#101820",
  safeAreaPercent: 5,
};
const defaultMatchMedia = window.matchMedia.bind(window);
// cmdk (the Add menu) measures and scrolls items, which jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
if (!Element.prototype.scrollIntoView)
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    value: () => {},
  });

// A width/height that is not a multiple of 10 so `canvas.width - width` and
// `canvas.height - height` are not multiples of 10 either. This is what
// exposes the bug: snapping the clamped edge position rounds it back out of
// bounds.
function buildLayout(placements?: LayoutPlacement[]): Layout {
  const placement = {
    ...createPrimitivePlacement("text", canvas),
    x: 100,
    y: 100,
    width: 105,
    height: 155,
  };
  return {
    id: "layout-1",
    name: "Lobby",
    description: "",
    orientation: "landscape",
    canvasWidth: canvas.width,
    canvasHeight: canvas.height,
    draft: {
      schemaVersion: 2,
      canvas,
      placements: placements ?? [placement],
    },
    draftRevision: 1,
    hasUnpublishedChanges: false,
    dependencies: [],
    usage: {
      screens: [],
      schedules: [],
      campaigns: [],
      linkedFrom: [],
      startPageOf: [],
    },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

function mockAuth(canPublish = false) {
  vi.spyOn(authModule, "useAuth").mockReturnValue({
    status: {
      authenticated: true,
      user: { id: "u1", name: "User", username: "user", role: "owner" },
      csrfToken: "tok",
      capabilities: canPublish ? ["layout.edit", "layout.publish"] : [],
    },
    isLoading: false,
  } as unknown as ReturnType<typeof authModule.useAuth>);
}

function renderLayoutEditor(
  assets: Asset[] = [],
  placements?: LayoutPlacement[],
  canvasOverride: Partial<LayoutDocument["canvas"]> = {},
  extra: Partial<Layout> = {},
) {
  const layout = { ...buildLayout(placements), ...extra };
  layout.draft.canvas = { ...canvas, ...canvasOverride };
  vi.spyOn(api, "layout").mockResolvedValue(layout);
  // Mirror the server's type filter: the unfiltered resolution page sees
  // every asset while each Recent-shelf pool sees only its own section.
  vi.spyOn(api, "assets").mockImplementation((params) => {
    const type = params.get("type");
    const items =
      type === null
        ? assets
        : assets.filter((asset) =>
            type === "widget"
              ? asset.type === "widget"
              : asset.type === "image" || asset.type === "video",
          );
    return Promise.resolve({
      items,
      total: items.length,
      page: 1,
      pageSize: 100,
    });
  });
  vi.spyOn(api, "playlists").mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    pageSize: 100,
  });
  vi.spyOn(api, "listDataSources").mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    pageSize: 100,
  });
  vi.spyOn(api, "saveLayoutDraft").mockResolvedValue({
    draftRevision: 2,
  } as never);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/layouts/layout-1"]}>
        <Routes>
          <Route path="/layouts/:id" element={<LayoutEditorPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

// Drags the placement by an absolute pixel delta. The stage bounds are
// mocked to exactly match the canvas size, so a `bounds` delta of 1 client
// pixel maps to exactly 1 canvas pixel, keeping the arithmetic simple.
function dragBy(placementEl: Element, dx: number, dy: number) {
  fireEvent.pointerDown(placementEl, { clientX: 0, clientY: 0, pointerId: 1 });
  fireEvent.pointerMove(window, { clientX: dx, clientY: dy, pointerId: 1 });
  fireEvent.pointerUp(window, { clientX: dx, clientY: dy, pointerId: 1 });
}

function pctOfWidth(value: number) {
  return (value / canvas.width) * 100;
}
function pctOfHeight(value: number) {
  return (value / canvas.height) * 100;
}

beforeEach(() => {
  // jsdom reports all zeroes for layout geometry; give the stage a concrete
  // size equal to the canvas so drag deltas translate 1:1 into canvas pixels.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    width: canvas.width,
    height: canvas.height,
    top: 0,
    left: 0,
    right: canvas.width,
    bottom: canvas.height,
    x: 0,
    y: 0,
    toJSON: () => "",
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  window.matchMedia = defaultMatchMedia;
});

function mockDesktop() {
  if (!("ResizeObserver" in window)) {
    (window as unknown as Record<string, unknown>).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  window.matchMedia = (query) => ({
    matches: query === "(min-width: 1024px)",
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
  });
}

async function openLayers() {
  fireEvent.click(screen.getByRole("button", { name: "Layers" }));
  return within(await screen.findByRole("dialog", { name: "Layers" }));
}

const saveStatus = () => screen.getAllByRole("status")[0]!;

function box(
  id: string,
  kind: "text" | "group" | "rectangle",
  rect: { x: number; y: number; width: number; height: number },
  extra: Partial<LayoutPlacement> = {},
): LayoutPlacement {
  return {
    ...createPrimitivePlacement(kind, canvas),
    id,
    name: id,
    ...rect,
    ...extra,
  };
}

// Selects placements the way the canvas does: a plain press, then shift-press.
function selectAll(elements: Element[]) {
  elements.forEach((element, index) => {
    fireEvent.pointerDown(element, {
      clientX: 0,
      clientY: 0,
      pointerId: 1,
      shiftKey: index > 0,
    });
    fireEvent.pointerUp(window, { clientX: 0, clientY: 0, pointerId: 1 });
  });
}

const left = (element: Element) =>
  parseFloat((element as HTMLElement).style.left);
const widthOf = (element: Element) =>
  parseFloat((element as HTMLElement).style.width);

describe("Layout editor drag: multi-selection", () => {
  it("resizes only the dragged item and leaves the other selected items in place", async () => {
    mockAuth();
    const { container } = renderLayoutEditor(
      [],
      [
        box("a", "text", { x: 100, y: 100, width: 200, height: 100 }),
        box("b", "text", { x: 600, y: 100, width: 200, height: 100 }),
      ],
    );
    await screen.findAllByText("New text");
    const [a, b] = Array.from(container.querySelectorAll(".layout-placement"));
    selectAll([a!, b!]);

    const handles = screen.getAllByRole("button", { name: "Resize" });
    expect(handles).toHaveLength(2);
    dragBy(handles[0]!, 50, 0);

    expect(widthOf(a!)).toBeCloseTo(pctOfWidth(250), 3);
    expect(left(b!)).toBeCloseTo(pctOfWidth(600), 3);
    expect(widthOf(b!)).toBeCloseTo(pctOfWidth(200), 3);
  });

  it("moves the children of every selected group, not only of the dragged item", async () => {
    mockAuth();
    const { container } = renderLayoutEditor(
      [],
      [
        box("g", "group", { x: 100, y: 100, width: 400, height: 300 }),
        box(
          "c",
          "text",
          { x: 150, y: 150, width: 100, height: 50 },
          { groupId: "g", layer: 2 },
        ),
        box(
          "p",
          "text",
          { x: 1000, y: 100, width: 200, height: 100 },
          {
            layer: 3,
          },
        ),
      ],
    );
    await screen.findAllByText("New text");
    const [group, child, other] = Array.from(
      container.querySelectorAll(".layout-placement"),
    );
    // Select the group, then the unrelated item, and drag the unrelated one.
    selectAll([group!, other!]);
    dragBy(other!, 20, 0);

    expect(left(other!)).toBeCloseTo(pctOfWidth(1020), 3);
    expect(left(group!)).toBeCloseTo(pctOfWidth(120), 3);
    expect(left(child!)).toBeCloseTo(pctOfWidth(170), 3);
  });
});

describe("Layout editor drag: nested group movement", () => {
  it("keeps off-grid descendants attached when a mixed selection reaches an edge", async () => {
    mockAuth();
    const { container } = renderLayoutEditor(
      [],
      [
        box("outer", "group", { x: 1520, y: 100, width: 400, height: 300 }),
        box(
          "inner",
          "group",
          { x: 1543, y: 123, width: 250, height: 200 },
          { groupId: "outer", layer: 2 },
        ),
        box(
          "child",
          "text",
          { x: 1557, y: 137, width: 100, height: 50 },
          { groupId: "inner", layer: 3 },
        ),
        box(
          "other",
          "text",
          { x: 1000, y: 100, width: 200, height: 100 },
          { layer: 4 },
        ),
      ],
    );
    await screen.findAllByText("New text");
    const [outer, inner, child, other] = Array.from(
      container.querySelectorAll(".layout-placement"),
    );
    selectAll([outer!, other!]);
    dragBy(other!, 80, 0);
    expect(left(outer!)).toBeCloseTo(pctOfWidth(1520), 3);
    expect(left(inner!)).toBeCloseTo(pctOfWidth(1543), 3);
    expect(left(child!)).toBeCloseTo(pctOfWidth(1557), 3);
    expect(left(other!)).toBeCloseTo(pctOfWidth(1080), 3);

    dragBy(other!, -23, 0);
    expect(left(outer!)).toBeCloseTo(pctOfWidth(1500), 3);
    expect(left(inner!)).toBeCloseTo(pctOfWidth(1523), 3);
    expect(left(child!)).toBeCloseTo(pctOfWidth(1537), 3);
  });
});

describe("Layout editor drag: descendant canvas bounds", () => {
  it("clamps the entire group when a displaced subgroup reaches the edge first", async () => {
    mockAuth();
    const { container } = renderLayoutEditor(
      [],
      [
        box("outer", "group", { x: 1000, y: 100, width: 400, height: 300 }),
        box(
          "inner",
          "group",
          { x: 1670, y: 123, width: 250, height: 200 },
          { groupId: "outer", layer: 2 },
        ),
        box(
          "child",
          "text",
          { x: 1700, y: 137, width: 100, height: 50 },
          { groupId: "inner", layer: 3 },
        ),
      ],
    );
    await screen.findAllByText("New text");
    const [outer, inner, child] = Array.from(
      container.querySelectorAll(".layout-placement"),
    );
    dragBy(outer!, 80, 0);
    expect(left(outer!)).toBeCloseTo(pctOfWidth(1000), 3);
    expect(left(inner!)).toBeCloseTo(pctOfWidth(1670), 3);
    expect(left(child!)).toBeCloseTo(pctOfWidth(1700), 3);
    dragBy(outer!, -20, 0);
    expect(left(outer!)).toBeCloseTo(pctOfWidth(980), 3);
    expect(left(inner!)).toBeCloseTo(pctOfWidth(1650), 3);
    expect(left(child!)).toBeCloseTo(pctOfWidth(1680), 3);
  });
});

describe("Layout editor drag: canvas shrink recovery", () => {
  it("clamps individual placements on an axis with no shared valid offset", async () => {
    mockAuth();
    const { container } = renderLayoutEditor(
      [],
      [
        box("group", "group", { x: 100, y: 100, width: 300, height: 300 }),
        box(
          "child",
          "text",
          { x: 850, y: 137, width: 200, height: 50 },
          { groupId: "group", layer: 2 },
        ),
      ],
      // An older editor could leave a group wider than its canvas.
      { width: 900, orientation: "custom" },
    );
    await screen.findAllByText("New text");
    const [group] = Array.from(container.querySelectorAll(".layout-placement"));
    dragBy(group!, -200, 20);
    await waitFor(
      () => {
        const draft = vi.mocked(api.saveLayoutDraft).mock.lastCall?.[2];
        expect(draft?.canvas.width).toBe(900);
        expect(draft?.placements).toHaveLength(2);
        for (const placement of draft!.placements) {
          expect(placement.x).toBeGreaterThanOrEqual(0);
          expect(placement.x + placement.width).toBeLessThanOrEqual(900);
        }
        const parent = draft!.placements.find((p) => p.id === "group")!;
        const child = draft!.placements.find((p) => p.id === "child")!;
        expect(child.y - parent.y).toBe(37);
      },
      { timeout: 2_000 },
    );
  });
});

describe("Layout editor drag: snap-then-clamp", () => {
  it("keeps a dragged item fully inside the canvas even when snapping would push it out of bounds", async () => {
    mockAuth();
    renderLayoutEditor();
    const placement = await screen.findByText("New text");
    const placementEl = placement.closest(".layout-placement")!;

    // Drag far past the bottom-right edge. Both axes overshoot by an amount
    // that is already a multiple of 10, so snapping is a no-op here — the
    // bug this guards against is clamp running *before* snap, which would
    // round the already-clamped edge position (1815, 925 — neither a
    // multiple of 10, since width/height are not multiples of 10) back out
    // of bounds to (1820, 930).
    dragBy(placementEl, 5000, 5000);

    const style = (placementEl as HTMLElement).style;
    // CSSOM serialization rounds percentages; resolve differences well below a pixel.
    expect(parseFloat(style.left)).toBeCloseTo(pctOfWidth(1815), 3);
    expect(parseFloat(style.top)).toBeCloseTo(pctOfHeight(925), 3);
    // Size is untouched by a plain move.
    expect(parseFloat(style.width)).toBeCloseTo(pctOfWidth(105), 3);
    expect(parseFloat(style.height)).toBeCloseTo(pctOfHeight(155), 3);

    // Explicitly assert the invariant the fix restores: the item's right and
    // bottom edges never exceed the canvas.
    expect(
      parseFloat(style.left) + parseFloat(style.width),
    ).toBeLessThanOrEqual(100.0001);
    expect(
      parseFloat(style.top) + parseFloat(style.height),
    ).toBeLessThanOrEqual(100.0001);
  });

  it("still snaps to the nearest 10px grid away from the canvas edges", async () => {
    mockAuth();
    renderLayoutEditor();
    const placement = await screen.findByText("New text");
    const placementEl = placement.closest(".layout-placement")!;

    // 100 + 23 -> snaps to 120; 100 + 27 -> snaps to 130. Neither clamps.
    dragBy(placementEl, 23, 27);

    const style = (placementEl as HTMLElement).style;
    expect(parseFloat(style.left)).toBeCloseTo(pctOfWidth(120), 3);
    expect(parseFloat(style.top)).toBeCloseTo(pctOfHeight(130), 3);
  });

  it("resizes through editor chrome outside the clipped artwork canvas", async () => {
    mockAuth();
    renderLayoutEditor();
    const placement = await screen.findByText("New text");
    const placementEl = placement.closest<HTMLElement>(".layout-placement")!;
    dragBy(placementEl, 5000, 5000);
    const handle = screen.getByRole("button", { name: "Resize" });
    const artwork = placementEl.closest(".layout-canvas")!;
    expect(artwork).not.toContainElement(handle);
    expect(artwork.parentElement).toContainElement(handle);

    // A handle at the bottom-right corner still lets the item shrink inward.
    dragBy(handle, -20, -30);
    expect(parseFloat(placementEl.style.width)).toBeCloseTo(pctOfWidth(85), 3);
    expect(parseFloat(placementEl.style.height)).toBeCloseTo(
      pctOfHeight(125),
      3,
    );
  });

  it("moves by the raw unsnapped delta (still clamped) when snapping is disabled", async () => {
    mockAuth();
    renderLayoutEditor();
    const placement = await screen.findByText("New text");
    const placementEl = placement.closest(".layout-placement")!;

    fireEvent.click(screen.getByRole("button", { name: "Snap" }));

    // Same delta as the snapping test, but now expect the exact unrounded
    // position: 100 + 23 = 123, 100 + 27 = 127.
    dragBy(placementEl, 23, 27);

    const style = (placementEl as HTMLElement).style;
    expect(parseFloat(style.left)).toBeCloseTo(pctOfWidth(123), 3);
    expect(parseFloat(style.top)).toBeCloseTo(pctOfHeight(127), 3);
  });

  it("does not create an unsaved change when a placement is only selected", async () => {
    mockAuth();
    renderLayoutEditor();
    const placement = await screen.findByText("New text");
    const placementEl = placement.closest(".layout-placement")!;

    fireEvent.pointerDown(placementEl, {
      clientX: 100,
      clientY: 100,
      pointerId: 1,
    });
    fireEvent.pointerUp(window, {
      clientX: 100,
      clientY: 100,
      pointerId: 1,
    });

    expect(screen.getByText("Saved")).toBeInTheDocument();
    expect(api.saveLayoutDraft).not.toHaveBeenCalled();
  });

  it("keeps the draft saved when optional thumbnail capture fails", async () => {
    mockAuth();
    vi.spyOn(previewCapture, "captureLayoutPreview").mockRejectedValue(
      new Error("Canvas capture unavailable"),
    );
    renderLayoutEditor();
    const placement = await screen.findByText("New text");
    const placementEl = placement.closest(".layout-placement")!;

    dragBy(placementEl, 20, 20);

    await waitFor(() => expect(api.saveLayoutDraft).toHaveBeenCalledTimes(1), {
      timeout: 2_000,
    });
    await waitFor(() => expect(screen.getByText("Saved")).toBeInTheDocument());
    expect(screen.queryByText("Retry save")).not.toBeInTheDocument();
  });

  it("prevents a shelf thumbnail from taking over the library drag", async () => {
    mockAuth();
    renderLayoutEditor([
      {
        id: "poster",
        name: "Poster",
        type: "image",
        thumbnailUrl: "/poster.jpg",
        createdAt: "2026-07-28T12:00:00Z",
      } as Asset,
    ]);

    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Add to canvas" }));
    const recent = await screen.findByTitle("Add Poster");
    expect(recent).toHaveAttribute("draggable", "true");
    expect(recent.querySelector("img")).toHaveAttribute("draggable", "false");
  });
});

describe("Layout editor chrome", () => {
  it("shows Layout settings from the dock and the inspector card for a selection", async () => {
    mockAuth();
    mockDesktop();
    renderLayoutEditor();
    await screen.findByText("New text");

    expect(screen.queryByRole("complementary")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Layout settings" }));
    const settings = screen.getByRole("complementary", {
      name: "Layout settings",
    });
    expect(
      within(settings).getByRole("combobox", { name: "Canvas preset" }),
    ).toBeInTheDocument();

    const layers = await openLayers();
    const layerList = layers.getByRole("list", { name: "Layers" });
    expect(within(layerList).getAllByRole("listitem")).toHaveLength(1);
    fireEvent.click(layers.getByRole("button", { name: "Text" }));
    expect(
      within(
        await screen.findByRole("complementary", { name: "Layer inspector" }),
      ).getByRole("textbox", { name: "Layer name" }),
    ).toHaveValue("Text");
    expect(
      screen.queryByRole("complementary", { name: "Layout settings" }),
    ).toBeNull();
    expect(
      screen.getByRole("toolbar", { name: "Selection actions" }),
    ).toBeInTheDocument();
  });

  it("starts a Layout from a template, which cannot be published", async () => {
    mockAuth(true);
    mockDesktop();
    renderLayoutEditor([], undefined, {}, { isTemplate: true });
    const duplicate = vi
      .spyOn(api, "duplicateLayout")
      .mockResolvedValue({ id: "layout-2" } as never);
    const use = await screen.findByRole("button", { name: "Use template" });
    expect(screen.getByText("Template")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Publish/ })).toBeNull();
    fireEvent.click(use);
    await vi.waitFor(() =>
      expect(duplicate).toHaveBeenCalledWith(
        "layout-1",
        "tok",
        expect.objectContaining({ template: false }),
      ),
    );
  });

  it("groups Undo and Redo and keeps file commands in the Menubar", async () => {
    mockAuth();
    mockDesktop();
    renderLayoutEditor();
    await screen.findByText("New text");

    const history = screen.getByRole("group", { name: "Undo and redo" });
    expect(
      within(history).getByRole("button", { name: "Undo" }),
    ).toBeDisabled();
    expect(
      within(history).getByRole("button", { name: "Redo" }),
    ).toBeDisabled();
    // No standalone rename or history triggers beside the Menubar.
    expect(screen.queryByRole("button", { name: /Rename/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "History" })).toBeNull();

    fireEvent.click(screen.getByRole("menuitem", { name: "File" }));
    expect(
      await screen.findByRole("menuitem", { name: /Rename Layout/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: /History/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /Save now/ })).toHaveAttribute(
      "data-disabled",
    );
  });

  it("keeps publishing visible on tablet layouts while secondary commands stay in the file menu", async () => {
    mockAuth(true);
    renderLayoutEditor();
    await screen.findByText("New text");

    expect(screen.getByRole("button", { name: "Publish" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();
    const fileActions = screen.getByRole("button", {
      name: "Layout file actions",
    });
    fireEvent.click(fileActions);
    expect(await screen.findByText("Draft only")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Preview" })).toBeVisible();
  });

  it("reports review-required publication as a submission", async () => {
    mockAuth(true);
    mockDesktop();
    const add = vi.spyOn(toast, "add");
    const publish = vi.spyOn(api, "publishLayout").mockResolvedValue({
      id: "submission-1",
      contentType: "layout",
      contentId: "layout-1",
      workingRevision: 1,
      snapshot: {},
      snapshotSha256: "c".repeat(64),
      submittedAt: "2026-09-30T06:30:00.000Z",
      status: "in_review",
      reviewRequired: true,
      allowSelfApproval: false,
      newerWorkingDraft: false,
      affectedScreenCount: 2,
      affectedLocationCount: 2,
    });
    renderLayoutEditor();

    fireEvent.click(await screen.findByRole("button", { name: "Publish" }));
    await waitFor(() =>
      expect(add).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Layout submitted for review.",
          description: "2 screens across 2 locations",
        }),
      ),
    );
    expect(publish).toHaveBeenCalledWith("layout-1", 1, "tok");
    expect(add).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "Layout published." }),
    );
  });

  it("shows the publication state separately from autosave on desktop", async () => {
    mockAuth(true);
    mockDesktop();
    renderLayoutEditor();
    await screen.findByText("New text");

    expect(screen.getByText("Draft only")).toBeVisible();
    expect(saveStatus()).toHaveTextContent("Saved");
    expect(screen.getByRole("button", { name: "Publish" })).toBeEnabled();
  });

  it("reports autosave as status text rather than a disabled button", async () => {
    mockAuth();
    renderLayoutEditor();
    const placement = await screen.findByText("New text");

    expect(saveStatus()).toHaveTextContent("Saved");
    expect(screen.queryByRole("button", { name: /Saved/ })).toBeNull();

    dragBy(placement.closest(".layout-placement")!, 20, 20);
    expect(saveStatus()).toHaveTextContent("Unsaved");
    await waitFor(() => expect(api.saveLayoutDraft).toHaveBeenCalled(), {
      timeout: 2_000,
    });
    await waitFor(() => expect(saveStatus()).toHaveTextContent("Saved"));
  });

  it("offers a retry when a save fails", async () => {
    mockAuth();
    renderLayoutEditor();
    vi.mocked(api.saveLayoutDraft).mockRejectedValueOnce(new Error("offline"));
    const placement = await screen.findByText("New text");

    dragBy(placement.closest(".layout-placement")!, 20, 20);
    await waitFor(() => expect(saveStatus()).toHaveTextContent("Not saved"), {
      timeout: 2_000,
    });
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Layout file actions" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: /Save now/ }));
    await waitFor(() => expect(saveStatus()).toHaveTextContent("Saved"));
  });
});

describe("Layout editor layers and zoom controls", () => {
  it("opens Layout preview in a popup and keeps history as a dialog", async () => {
    vi.stubEnv("TZ", "America/Los_Angeles");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-30T06:30:00.000Z"));
    mockAuth();
    vi.spyOn(api, "layoutRevisions").mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
    });
    const replace = vi.fn();
    const focus = vi.fn();
    const popup = {
      opener: window,
      location: { replace },
      focus,
      close: vi.fn(),
    } as unknown as Window;
    const open = vi.spyOn(window, "open").mockReturnValue(popup);
    renderLayoutEditor();
    await screen.findByText("New text");

    const user = userEvent.setup();
    expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();
    const fileActions = screen.getByRole("button", {
      name: "Layout file actions",
    });
    await user.click(fileActions);
    expect(
      await screen.findByRole("menuitem", { name: "Undo" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Redo" })).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Preview" }));
    expect(open).toHaveBeenCalledWith(
      "about:blank",
      "tilecast-layout-preview-layout-1",
      "popup=yes,width=1280,height=800,resizable=yes,scrollbars=no",
    );
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith(
        expect.stringMatching(
          /^\/layouts\/layout-1\/preview\?date=2026-09-29$/,
        ),
      ),
    );
    expect(popup.opener).toBeNull();
    expect(focus).toHaveBeenCalled();

    // History and secondary editor actions live in the compact file menu.
    expect(screen.queryByRole("button", { name: "History" })).toBeNull();
    await user.click(fileActions);
    await user.click(await screen.findByRole("menuitem", { name: "History…" }));
    expect(
      await screen.findByRole("dialog", { name: "Version history" }),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Version history" }),
      ).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(fileActions).toHaveFocus());
  });

  it("offers the desktop editor command families without hiding the primary toolbar", async () => {
    mockAuth();
    mockDesktop();
    renderLayoutEditor();

    expect(
      await screen.findByRole("menubar", { name: "Layout editor commands" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Preview" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /Select all/ }),
    );
    const layers = await openLayers();

    expect(layers.getByRole("button", { name: "Text" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("toggles layer visibility with real buttons, by mouse and keyboard", async () => {
    mockAuth();
    renderLayoutEditor();
    await screen.findByText("New text");
    const layers = await openLayers();

    const hide = await layers.findByRole("button", {
      name: "Hide Text",
    });
    expect(hide.tagName).toBe("BUTTON");

    const user = userEvent.setup();
    hide.focus();
    await user.keyboard("{Enter}");
    expect(
      await screen.findByRole("button", { name: "Show Text" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Show Text" }));
    expect(
      await screen.findByRole("button", { name: "Hide Text" }),
    ).toBeInTheDocument();
  });

  it("exposes the visibility menu on layer rows", async () => {
    mockAuth();
    renderLayoutEditor();
    await screen.findByText("New text");
    const layers = await openLayers();

    const row = layers
      .getByRole("button", { name: "Text" })
      .closest("[data-layer-row]")!;
    fireEvent.contextMenu(row);
    expect(
      await screen.findByRole("menuitem", { name: "Hide" }),
    ).toBeInTheDocument();
  });

  it("groups zoom as minus, percent, plus, and fit", async () => {
    // The minus, percent, plus, and fit group is the desktop toolbar.
    mockDesktop();
    mockAuth();
    renderLayoutEditor();
    await screen.findByText("New text");

    expect(
      screen.getByRole("group", { name: "Canvas zoom" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Fit canvas to view" }),
    ).toBeInTheDocument();
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"],
    });
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(screen.getByText("110%")).toBeInTheDocument();
  });

  it("keeps the zoom when the Layout changes", async () => {
    mockDesktop();
    mockAuth();
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1400);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(900);
    renderLayoutEditor();
    const placement = await screen.findByText("New text");
    const presets = screen.getByRole("button", { name: "Zoom presets" });
    // The fit zoom for this stage and canvas.
    await waitFor(() => expect(presets).toHaveTextContent(/^52%$/));
    // Advance the animated zoom and its coalesced React commit together.
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"],
    });
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(presets).toHaveTextContent(/^62%$/);

    dragBy(placement.closest(".layout-placement")!, 40, 20);

    await screen.findByText("Unsaved");
    // Flush any viewport updates caused by the edit.
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(presets).toHaveTextContent(/^62%$/);
  });

  it("keeps related inspector sections independently expandable", async () => {
    // The inspector is the desktop side panel; narrow screens use a sheet.
    mockDesktop();
    mockAuth();
    renderLayoutEditor();
    await screen.findByText("New text");
    const layers = await openLayers();
    fireEvent.click(layers.getByRole("button", { name: "Text" }));

    // What the item is comes first; less common settings start folded.
    const text = await screen.findByRole("region", { name: "Text" });
    expect(within(text).getByRole("textbox", { name: "Text" })).toHaveValue(
      "New text",
    );
    expect(screen.getByRole("spinbutton", { name: "Width" })).toBeVisible();
    expect(screen.queryByLabelText("Layer opacity")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Appearance" }));
    expect(screen.getByLabelText("Layer opacity")).toBeInTheDocument();
    expect(screen.getByRole("spinbutton", { name: "Width" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "When tapped Do nothing" }),
    ).toBeInTheDocument();

    // A section stays open while the author moves between items.
    fireEvent.click(layers.getByRole("button", { name: "Text" }));
    expect(screen.getByLabelText("Layer opacity")).toBeInTheDocument();
  });

  it("opens choosers from the Add menu and keeps the picker until it closes", async () => {
    mockAuth();
    renderLayoutEditor();
    await screen.findByText("New text");
    const user = userEvent.setup();

    const openPlaylists = async () => {
      await user.click(screen.getByRole("button", { name: "Add to canvas" }));
      await user.click(await screen.findByText("Playlist…"));
      expect(await screen.findByRole("dialog")).toBeInTheDocument();
    };
    await openPlaylists();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );

    // A fresh open works after the previous picker finished closing.
    await openPlaylists();
  });

  it("filters the Add menu and arms a drawing tool", async () => {
    mockAuth();
    renderLayoutEditor();
    await screen.findByText("New text");
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Add to canvas" }));
    await user.type(
      await screen.findByPlaceholderText("Add to canvas…"),
      "rect",
    );
    expect(screen.queryByText("Media…")).toBeNull();
    await user.click(await screen.findByText("Rectangle"));
    expect(
      await screen.findByText(/Click or drag on the canvas/),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(document.activeElement).toHaveClass("layout-stage-scroll"),
    );
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByText(/Click or drag on the canvas/)).toBeNull(),
    );
  });

  it("lets Base UI own canvas shortcuts while a context menu is open", async () => {
    mockDesktop();
    mockAuth();
    renderLayoutEditor();
    const placement = await screen.findByText("New text");
    const tile = placement.closest(".layout-placement")!;
    fireEvent.contextMenu(tile);
    const menu = await screen.findByRole("menu");
    expect(menu).toBeVisible();
    // A window-level shortcut must not save or delete the object behind the menu.
    fireEvent.keyDown(window, { key: "Delete" });
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(placement).toBeInTheDocument();
    expect(api.saveLayoutDraft).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("menu")).not.toBeInTheDocument(),
    );
    fireEvent.keyDown(window, { key: "Delete" });
    await waitFor(() => expect(placement).not.toBeInTheDocument());
  });

  it("keeps deletion local to focused inputs and editable controls", async () => {
    // The inspector is the desktop side panel; narrow screens use a sheet.
    mockDesktop();
    mockAuth();
    renderLayoutEditor();
    const placement = await screen.findByText("New text");
    dragBy(placement.closest(".layout-placement")!, 0, 0);
    expect(
      await screen.findByRole("textbox", { name: "Layer name" }),
    ).toBeInTheDocument();

    const input = document.createElement("input");
    document.body.append(input);
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    document.body.append(editable);
    const previousTabIndex = document.body.getAttribute("tabindex");
    document.body.tabIndex = -1;
    try {
      input.focus();
      fireEvent.keyDown(input, { key: "Backspace" });
      expect(placement).toBeInTheDocument();

      editable.focus();
      fireEvent.keyDown(editable, { key: "Delete" });
      expect(placement).toBeInTheDocument();

      document.body.focus();
      fireEvent.keyDown(document.body, { key: "Delete" });
      await waitFor(() => expect(placement).not.toBeInTheDocument());
    } finally {
      input.remove();
      editable.remove();
      if (previousTabIndex === null) document.body.removeAttribute("tabindex");
      else document.body.setAttribute("tabindex", previousTabIndex);
    }
  });

  it("keeps text editing keys local while allowing editor commands from controls", async () => {
    mockAuth();
    renderLayoutEditor();
    const control = await screen.findByRole("button", {
      name: "Add to canvas",
    });
    const press = (
      target: HTMLElement,
      key: string,
      modifiers: Pick<KeyboardEventInit, "ctrlKey" | "metaKey" | "code"> = {},
    ) => {
      const event = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...modifiers,
      });
      target.dispatchEvent(event);
      return event;
    };

    expect(press(control, "z", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(press(control, "+", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(press(control, " ", { code: "Space" }).defaultPrevented).toBe(false);

    const input = document.createElement("input");
    document.body.append(input);
    try {
      expect(press(input, "z", { ctrlKey: true }).defaultPrevented).toBe(false);
    } finally {
      input.remove();
    }
  });
});

/** A pointer drag between two points of the canvas. */
function drag(
  target: Element,
  from: [number, number],
  to: [number, number],
  keys: { shiftKey?: boolean; ctrlKey?: boolean } = {},
) {
  fireEvent.pointerDown(target, {
    clientX: from[0],
    clientY: from[1],
    button: 0,
    ...(keys.shiftKey ? {} : keys),
  });
  fireEvent.pointerMove(window, { clientX: to[0], clientY: to[1], ...keys });
  fireEvent.pointerUp(window, { clientX: to[0], clientY: to[1], ...keys });
}
const placed = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLElement>(".layout-placement"));

describe("Layout editor canvas tools", () => {
  const pair = () => [
    box("a", "text", { x: 103, y: 103, width: 200, height: 100 }),
    box("b", "text", { x: 600, y: 500, width: 200, height: 100 }, { layer: 2 }),
  ];

  it("snaps to the edge of another layer, and shows the guide during the drag", async () => {
    mockAuth();
    const { container } = renderLayoutEditor([], pair());
    await screen.findAllByText("New text");
    const [, b] = placed(container);
    fireEvent.pointerDown(b!, { clientX: 0, clientY: 0, button: 0 });
    fireEvent.pointerMove(window, { clientX: -494, clientY: 0 });
    expect(left(b!)).toBeCloseTo(pctOfWidth(103), 3);
    expect(
      container.querySelector('.layout-guide[data-axis="x"]'),
    ).toBeInTheDocument();
    fireEvent.pointerUp(window, { clientX: -494, clientY: 0 });
    expect(container.querySelector(".layout-guide")).toBeNull();
    // Ctrl or Cmd places the item freely.
    fireEvent.pointerDown(b!, { clientX: 0, clientY: 0, button: 0 });
    fireEvent.pointerMove(window, { clientX: 3, clientY: 0, metaKey: true });
    fireEvent.pointerUp(window, { clientX: 3, clientY: 0, metaKey: true });
    expect(left(b!)).toBeCloseTo(pctOfWidth(106), 3);
  });

  it("resizes from the left side, and keeps proportions with Shift", async () => {
    mockAuth();
    const { container } = renderLayoutEditor([], pair());
    await screen.findAllByText("New text");
    const [, b] = placed(container);
    selectAll([b!]);
    drag(container.querySelector('[data-handle="w"]')!, [600, 550], [500, 550]);
    expect(left(b!)).toBeCloseTo(pctOfWidth(500), 3);
    expect(widthOf(b!)).toBeCloseTo(pctOfWidth(300), 3);
    drag(
      container.querySelector('[data-handle="nw"]')!,
      [500, 500],
      [350, 500],
      { shiftKey: true },
    );
    expect(widthOf(b!)).toBeCloseTo(pctOfWidth(450), 3);
    expect(parseFloat(b!.style.height)).toBeCloseTo(pctOfHeight(150), 3);
    expect(parseFloat(b!.style.top)).toBeCloseTo(pctOfHeight(450), 3);
  });

  it("selects the layers that a drag from an empty part of the stage touches", async () => {
    mockAuth();
    const { container } = renderLayoutEditor(
      [],
      [
        ...pair(),
        box("c", "text", { x: 1500, y: 100, width: 100, height: 100 }),
      ],
    );
    await screen.findAllByText("New text");
    const stage = container.querySelector(".layout-stage-scroll")!;
    drag(stage, [50, 50], [650, 550]);
    expect(
      container.querySelectorAll(".layout-selection-outline"),
    ).toHaveLength(2);
    fireEvent.pointerDown(stage, { clientX: 5, clientY: 5, button: 0 });
    fireEvent.pointerUp(window, { clientX: 5, clientY: 5 });
    expect(container.querySelector(".layout-selection-outline")).toBeNull();
  });

  it("starts a selection on a locked background", async () => {
    mockAuth();
    const { container } = renderLayoutEditor(
      [],
      [
        box(
          "background",
          "rectangle",
          { x: 0, y: 0, width: 1920, height: 1080 },
          { locked: true, layer: 0 },
        ),
        ...pair(),
      ],
    );
    await screen.findAllByText("New text");
    drag(placed(container)[0]!, [50, 50], [650, 550]);
    expect(
      container.querySelectorAll(".layout-selection-outline"),
    ).toHaveLength(2);
    expect(left(placed(container)[0]!)).toBe(0);
  });

  it("types text on the canvas, and stores it as one undo step", async () => {
    mockAuth();
    const { container } = renderLayoutEditor([], [pair()[0]!]);
    await screen.findByText("New text");
    fireEvent.doubleClick(placed(container)[0]!);
    const editor = screen.getByRole("textbox", {
      name: "Edit a on the canvas",
    });
    expect(editor).toHaveFocus();
    await userEvent.type(editor, "Go Falcons", {
      initialSelectionStart: 0,
      initialSelectionEnd: 8,
    });
    // A letter shortcut of the editor stays out of the text field.
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.keyboard("{Escape}");
    expect(
      screen.queryByRole("textbox", { name: "Edit a on the canvas" }),
    ).toBeNull();
    expect(placed(container)[0]).toHaveTextContent("Go Falcons");
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    expect(placed(container)[0]).toHaveTextContent("New text");
  });

  it("saves text that is still being typed", async () => {
    mockAuth();
    const { container } = renderLayoutEditor([], [pair()[0]!]);
    await screen.findByText("New text");
    fireEvent.doubleClick(placed(container)[0]!);
    const editor = screen.getByRole("textbox", {
      name: "Edit a on the canvas",
    });
    fireEvent.change(editor, { target: { value: "Go Falcons" } });
    // Leaving the page before the save asks first.
    const leave = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);
    await waitFor(
      () =>
        expect(
          vi.mocked(api.saveLayoutDraft).mock.lastCall?.[2].placements[0],
        ).toMatchObject({ primitive: { text: "Go Falcons" } }),
      { timeout: 3000 },
    );
    expect(editor).toHaveFocus();
  });

  it("does not type over a locked text or a text from a Data Source", async () => {
    mockAuth();
    const bound = box("bound", "text", {
      x: 600,
      y: 600,
      width: 200,
      height: 100,
    });
    bound.primitive!.binding = { dataSourceId: "source", field: "title" };
    const { container } = renderLayoutEditor(
      [],
      [{ ...pair()[0]!, locked: true }, bound],
    );
    await screen.findByText("New text");
    for (const item of placed(container)) fireEvent.doubleClick(item);
    expect(container.querySelector("[data-canvas-text-editor]")).toBeNull();
  });

  it("reorders layers by dragging a row, and with Alt and an arrow", async () => {
    mockAuth();
    const { container } = renderLayoutEditor([], pair());
    await screen.findAllByText("New text");
    const layers = await openLayers();
    const names = () =>
      layers
        .getAllByRole("listitem")
        .map((row) => row.getAttribute("data-layer-row"));
    expect(names()).toEqual(["b", "a"]);
    const dataTransfer = {
      setData: vi.fn(),
      effectAllowed: "",
      dropEffect: "",
    };
    fireEvent.dragStart(layers.getByRole("button", { name: "Reorder a" }), {
      dataTransfer,
    });
    const target = layers.getAllByRole("listitem")[0]!;
    // jsdom has no DragEvent, so the pointer position is set on the event. The
    // mocked rows are as tall as the canvas, so this is the upper half.
    for (const type of ["dragOver", "drop"] as const) {
      const event = createEvent[type](target, { dataTransfer });
      Object.defineProperty(event, "clientY", { value: 1 });
      fireEvent(target, event);
    }
    expect(names()).toEqual(["a", "b"]);
    fireEvent.keyDown(layers.getByRole("button", { name: "Reorder a" }), {
      key: "ArrowDown",
      altKey: true,
    });
    expect(names()).toEqual(["b", "a"]);
    expect(container.querySelectorAll(".layout-placement")).toHaveLength(2);
  });
});

describe("Layout editor styling, animation and reuse", () => {
  const title = (extra: Partial<LayoutPlacement> = {}) =>
    box("title", "text", { x: 600, y: 500, width: 200, height: 100 }, extra);
  const lastSaved = () => vi.mocked(api.saveLayoutDraft).mock.lastCall![2];
  const save = () =>
    fireEvent.keyDown(window, { key: "s", code: "KeyS", metaKey: true });
  beforeEach(() => {
    localStorage.clear();
    mockDesktop();
  });

  it("turns a layer from the handle above it, as one undo step", async () => {
    mockAuth();
    const { container } = renderLayoutEditor([], [title()]);
    await screen.findAllByText("New text");
    const [layer] = placed(container);
    selectAll([layer!]);
    const handle = () => container.querySelector(".layout-rotate-handle");
    // From above the center to the right of it: a quarter turn.
    drag(handle()!, [700, 450], [900, 552]);
    expect(layer!.style.transform).toBe("rotate(90deg)");
    const field = screen.getByRole("spinbutton", { name: "Rotation" });
    expect(field).toHaveValue(90);
    await userEvent.setup().click(screen.getByRole("button", { name: "Undo" }));
    expect(layer!.style.transform).toBe("");
  });

  it("styles a text with italics, a gradient, a shadow and an entrance", async () => {
    mockAuth();
    const { container } = renderLayoutEditor([], [title()]);
    await screen.findAllByText("New text");
    const [layer] = placed(container);
    selectAll([layer!]);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Italic" }));
    if (!screen.queryByRole("switch", { name: "Shadow" }))
      await user.click(screen.getByRole("button", { name: /^Appearance/ }));
    await user.click(screen.getByRole("switch", { name: "Shadow" }));
    await user.click(screen.getByRole("combobox", { name: "Fill style" }));
    await user.click(
      await screen.findByRole("option", { name: "Linear gradient" }),
    );
    if (!screen.queryByRole("combobox", { name: "Entrance" }))
      await user.click(screen.getByRole("button", { name: /^Animation/ }));
    await user.click(screen.getByRole("combobox", { name: "Entrance" }));
    await user.click(
      await screen.findByRole("option", { name: "Word by word" }),
    );
    save();
    await waitFor(() =>
      expect(lastSaved().placements[0]).toMatchObject({
        primitive: {
          italic: true,
          backgroundGradient: { type: "linear", angle: 180 },
        },
        shadow: { y: 8, blur: 24 },
        entrance: { effect: "words", durationMs: 1200 },
      }),
    );
  });

  it("pastes layers that were copied in another Layout", async () => {
    mockAuth();
    const first = renderLayoutEditor([], [title()]);
    await screen.findAllByText("New text");
    selectAll([placed(first.container)[0]!]);
    fireEvent.keyDown(window, { key: "c", code: "KeyC", metaKey: true });
    first.unmount();
    const second = renderLayoutEditor([], [title({ id: "other" })]);
    await screen.findAllByText("New text");
    fireEvent.keyDown(window, { key: "v", code: "KeyV", metaKey: true });
    await waitFor(() => expect(placed(second.container)).toHaveLength(2));
  });

  it("leaves out copied layers whose data or font no longer exists", async () => {
    mockAuth();
    vi.spyOn(api, "getDataSource").mockRejectedValue(new Error("not found"));
    vi.spyOn(fontsApi, "listFonts").mockResolvedValue([]);
    const bound = title({ id: "bound", name: "bound" });
    bound.primitive!.binding = { dataSourceId: "gone", field: "title" };
    const styled = title({ id: "styled", name: "styled" });
    styled.primitive!.fontId = "gone-font";
    const first = renderLayoutEditor([], [bound, styled, title()]);
    await screen.findAllByText("New text");
    selectAll(placed(first.container));
    fireEvent.keyDown(window, { key: "c", code: "KeyC", metaKey: true });
    first.unmount();
    const second = renderLayoutEditor([], [title({ id: "other" })]);
    await screen.findAllByText("New text");
    fireEvent.keyDown(window, { key: "v", code: "KeyV", metaKey: true });
    await waitFor(() => expect(placed(second.container)).toHaveLength(2));
    expect(api.getDataSource).toHaveBeenCalledWith("gone");
  });

  it("leaves out a copied picture that the Server does not accept yet", async () => {
    mockAuth();
    vi.spyOn(api, "asset").mockResolvedValue({
      id: "still",
      processingStatus: "processing",
    } as unknown as Awaited<ReturnType<typeof api.asset>>);
    const picture = {
      ...title({ id: "picture", name: "picture" }),
      type: "asset",
      primitive: undefined,
      assetId: "still",
    } as LayoutPlacement;
    const first = renderLayoutEditor([], [picture, title()]);
    await screen.findAllByText("New text");
    selectAll(placed(first.container));
    fireEvent.keyDown(window, { key: "c", code: "KeyC", metaKey: true });
    first.unmount();
    const second = renderLayoutEditor([], [title({ id: "other" })]);
    await screen.findAllByText("New text");
    fireEvent.keyDown(window, { key: "v", code: "KeyV", metaKey: true });
    await waitFor(() => expect(placed(second.container)).toHaveLength(2));
    expect(api.asset).toHaveBeenCalledWith("still");
  });

  it("previews a version before it restores it", async () => {
    mockAuth(true);
    const revision = (number: number, text: string) => ({
      id: `revision-${number}`,
      layoutId: "layout-1",
      revision: number,
      document: {
        schemaVersion: 2 as const,
        canvas,
        placements: [
          title({
            primitive: {
              ...createPrimitivePlacement("text", canvas).primitive!,
              text,
            },
          }),
        ],
      },
      documentSha256: "",
      publishedByName: "Ana",
      publishedAt: "2026-10-01T09:00:00Z",
    });
    // Only the older version shows this picture, and no list includes it.
    const older = revision(1, "Summer");
    Object.assign(older.document.canvas, { backgroundAssetId: "old-picture" });
    const getAsset = vi
      .spyOn(api, "asset")
      .mockRejectedValue(new Error("not found"));
    vi.spyOn(api, "layoutRevisions").mockResolvedValue({
      items: [revision(2, "Autumn"), older],
      total: 2,
      page: 1,
      pageSize: 12,
    });
    const restored = buildLayout();
    restored.draftRevision = 7;
    restored.draft = revision(1, "Summer").document;
    const restore = vi
      .spyOn(api, "restoreLayoutRevision")
      .mockResolvedValue(restored);
    const { container } = renderLayoutEditor([], [title()]);
    await screen.findAllByText("New text");
    const user = userEvent.setup();
    await user.click(screen.getByRole("menuitem", { name: "File" }));
    await user.click(await screen.findByRole("menuitem", { name: "History…" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Version history" }),
    );
    // Its thumbnail asks for the picture before anyone selects it.
    await waitFor(() => expect(getAsset).toHaveBeenCalledWith("old-picture"));
    await user.click(
      await dialog.findByRole("button", { name: /Version 1.*Ana/ }),
    );
    expect(restore).not.toHaveBeenCalled();
    await user.click(dialog.getByRole("button", { name: "Restore as draft" }));
    await waitFor(() =>
      expect(placed(container)[0]).toHaveTextContent("Summer"),
    );
    expect(restore).toHaveBeenCalledWith("layout-1", "revision-1", 1, "tok");
    // Undo brings back the draft from before.
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(placed(container)[0]).toHaveTextContent("New text");
  });

  it("replaces a picture, and keeps its place and settings", async () => {
    mockAuth();
    const picture = (id: string, name: string) =>
      ({
        id,
        name,
        type: "image",
        processingStatus: "ready",
        variants: [],
        tags: [],
        collections: [],
        metadata: {},
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      }) as unknown as Asset;
    vi.spyOn(api, "contentFolders").mockResolvedValue([]);
    vi.spyOn(api, "contentCollections").mockResolvedValue([]);
    vi.spyOn(api, "contentTags").mockResolvedValue([]);
    const placement = {
      ...title({
        rotation: 10,
        shadow: { color: "#000000", x: 0, y: 4, blur: 9 },
      }),
      type: "asset" as const,
      name: "Summer",
      assetId: "summer",
      primitive: undefined,
    };
    const { container } = renderLayoutEditor(
      [picture("summer", "Summer"), picture("autumn", "Autumn")],
      [placement],
    );
    await waitFor(() => expect(placed(container)).toHaveLength(1));
    selectAll([placed(container)[0]!]);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Replace…" }));
    const dialog = within(
      await screen.findByRole("dialog", { name: "Replace media" }),
    );
    fireEvent.click(await dialog.findByRole("checkbox", { name: "Autumn" }));
    await user.click(dialog.getByRole("button", { name: /^Replace/ }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    save();
    await waitFor(() =>
      expect(lastSaved().placements[0]).toMatchObject({
        id: "title",
        name: "Autumn",
        assetId: "autumn",
        x: 600,
        width: 200,
        rotation: 10,
        shadow: { blur: 9 },
      }),
    );
  });

  describe("cropping", () => {
    const photo = {
      id: "photo",
      name: "Photo",
      type: "image",
      processingStatus: "ready",
      thumbnailUrl: "/thumbnail/photo",
      width: 1600,
      height: 800,
      variants: [],
      tags: [],
      collections: [],
      metadata: {},
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
    } as unknown as Asset;
    const open = async (change: Partial<LayoutPlacement> = {}) => {
      mockAuth();
      const view = renderLayoutEditor(
        [photo],
        [
          {
            ...title(),
            type: "asset",
            name: "Photo",
            assetId: "photo",
            primitive: undefined,
            x: 600,
            y: 600,
            width: 200,
            height: 200,
            playback: { fit: "cover", muted: true },
            ...change,
          },
        ],
      );
      await waitFor(() =>
        expect(
          view.container.querySelector("[data-layout-placement] img"),
        ).not.toBeNull(),
      );
      fireEvent.doubleClick(placed(view.container)[0]!);
      return view;
    };
    const editor = () => screen.queryByRole("group", { name: "Crop Photo" });

    it("reaches a photo through a shape that lies over it", async () => {
      mockAuth();
      const { container } = renderLayoutEditor(
        [photo],
        [
          {
            ...title(),
            id: "photo-layer",
            type: "asset",
            name: "Photo",
            assetId: "photo",
            primitive: undefined,
            playback: { fit: "cover", muted: true },
          },
          box(
            "shade",
            "rectangle",
            { x: 0, y: 0, width: 1920, height: 1080 },
            { layer: 9 },
          ),
        ],
      );
      await waitFor(() =>
        expect(
          container.querySelector("[data-layout-placement] img"),
        ).not.toBeNull(),
      );
      const [under, shade] = ["photo-layer", "shade"].map((id) =>
        container.querySelector(`[data-layout-placement="${id}"]`)!,
      );
      document.elementsFromPoint = () => [shade!, under!];
      fireEvent.doubleClick(shade!);
      expect(editor()).toBeInTheDocument();
      Reflect.deleteProperty(document, "elementsFromPoint");
    });

    it("crops a picture on the canvas as one undo step", async () => {
      const { container } = await open();
      expect(editor()).toHaveFocus();
      // The picture is 400 wide behind a frame of 200, so 100 is the most.
      for (let step = 0; step < 6; step++)
        fireEvent.keyDown(editor()!, { key: "ArrowRight", shiftKey: true });
      const left = editor()!.querySelector('[data-handle="s"]')!;
      drag(left, [700, 800], [700, 750]);
      fireEvent.keyDown(editor()!, { key: "Enter" });
      expect(editor()).toBeNull();
      const image = container.querySelector<HTMLImageElement>(
        "[data-layout-placement] img",
      )!;
      expect(image.style.objectPosition).toBe("20% 0%");
      save();
      await waitFor(() =>
        expect(lastSaved().placements[0]).toMatchObject({
          x: 600,
          y: 600,
          width: 200,
          height: 150,
          playback: {
            fit: "cover",
            muted: true,
            crop: { x: 0.2, y: 0, zoom: 1.3333 },
          },
        }),
      );
      fireEvent.keyDown(window, { key: "z", metaKey: true });
      expect(parseFloat(placed(container)[0]!.style.height)).toBeCloseTo(
        (200 / 1080) * 100,
        3,
      );
    });

    it("keeps the crop on a press outside, and drops it with Escape", async () => {
      const { container } = await open();
      fireEvent.keyDown(editor()!, { key: "+" });
      fireEvent.keyDown(editor()!, { key: "Escape" });
      expect(editor()).toBeNull();
      expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();

      fireEvent.doubleClick(placed(container)[0]!);
      fireEvent.keyDown(editor()!, { key: "+" });
      fireEvent.pointerDown(container.querySelector(".layout-stage-scroll")!, {
        button: 0,
        clientX: 5,
        clientY: 5,
      });
      fireEvent.pointerUp(window, { clientX: 5, clientY: 5 });
      expect(editor()).toBeNull();
      expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled();
    });

    it("leaves a picture alone when nothing moved, or when it is locked", async () => {
      const { unmount } = await open({ playback: undefined });
      fireEvent.keyDown(editor()!, { key: "Enter" });
      expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
      unmount();
      await open({ locked: true });
      expect(editor()).toBeNull();
    });
  });
});
