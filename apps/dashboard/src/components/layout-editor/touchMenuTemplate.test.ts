import { beforeEach, expect, it, vi } from "vitest";
import type { Layout, LayoutDocument } from "../../api/types";
import { buildTouchMenu, createTouchMenuPages } from "./touchMenuTemplate";

const mocks = vi.hoisted(() => ({
  createLayout: vi.fn(),
  saveLayoutDraft: vi.fn(),
}));
vi.mock("../../api/client", () => ({ api: mocks }));

const draft = (width: number, height: number): LayoutDocument => ({
  schemaVersion: 2,
  canvas: {
    width,
    height,
    orientation: width > height ? "landscape" : "portrait",
    backgroundColor: "#101418",
    safeAreaPercent: 5,
  },
  placements: [],
});
const menu = (document: LayoutDocument) =>
  buildTouchMenu(document, {
    heading: "Welcome",
    cards: ["Directory", "Events", "Information"],
    pageBody: "Add your content here.",
    pageName: (card) => `Lobby – ${card}`,
  });

let stored: Map<string, Layout>;
beforeEach(() => {
  vi.resetAllMocks();
  stored = new Map();
  mocks.createLayout.mockImplementation(
    (input: {
      id: string;
      name: string;
      canvasWidth: number;
      canvasHeight: number;
    }) => {
      // The Server returns the Layout of an earlier request with this ID.
      const layout = stored.get(input.id) ?? {
        id: input.id,
        name: input.name,
        draftRevision: 1,
        draft: draft(input.canvasWidth, input.canvasHeight),
      };
      stored.set(layout.id, layout as Layout);
      return Promise.resolve(structuredClone(layout));
    },
  );
  mocks.saveLayoutDraft.mockImplementation(
    (id: string, _revision: number, document: LayoutDocument) => {
      stored.get(id)!.draft = document;
      return Promise.resolve(stored.get(id));
    },
  );
});

it.each([
  [1920, 1080],
  [1080, 1920],
  [3840, 2160],
  [2160, 3840],
])("fits its cards on a %i × %i canvas", (width, height) => {
  const { document } = menu(draft(width, height));
  const [heading, ...cards] = document.placements;
  let end = { x: 0, y: heading!.y + heading!.height };
  for (const card of cards) {
    expect(card.x).toBeGreaterThan(0);
    expect(card.x + card.width).toBeLessThan(width);
    expect(card.y + card.height).toBeLessThan(height);
    expect(card.x >= end.x || card.y >= end.y).toBe(true);
    expect(Math.min(card.width, card.height)).toBeGreaterThan(200);
    end = { x: card.x + card.width, y: card.y + card.height };
  }
});

it("links each card to its own page", async () => {
  const document = await createTouchMenuPages(menu(draft(1920, 1080)), "csrf");
  expect([...stored.values()].map((page) => page.name)).toEqual([
    "Lobby – Directory",
    "Lobby – Events",
    "Lobby – Information",
  ]);
  const pages = [...stored.values()];
  expect(
    document.placements.slice(1).map((card) => card.interaction),
  ).toMatchObject([
    { label: "Directory", on: { activate: { layoutId: pages[0]!.id } } },
    { label: "Events", on: { activate: { layoutId: pages[1]!.id } } },
    { label: "Information", on: { activate: { layoutId: pages[2]!.id } } },
  ]);
  expect(pages[1]!.draft.placements[0]!.primitive!.text).toBe("Events");
});

it("continues after an error without a second copy of a page", async () => {
  const pending = menu(draft(1920, 1080));
  const save = mocks.saveLayoutDraft.getMockImplementation()!;
  // The first page is created and the second one is saved, but the answers
  // are lost.
  const create = mocks.createLayout.getMockImplementation()!;
  mocks.createLayout.mockImplementationOnce((...args: unknown[]) => {
    void create(...args);
    return Promise.reject(new Error("offline"));
  });
  mocks.saveLayoutDraft.mockImplementationOnce((...args: unknown[]) => {
    void save(...args);
    return Promise.reject(new Error("offline"));
  });
  await expect(createTouchMenuPages(pending, "csrf")).rejects.toThrow(
    "offline",
  );
  await createTouchMenuPages(pending, "csrf");
  expect(stored.size).toBe(3);
  expect(mocks.saveLayoutDraft).toHaveBeenCalledTimes(3);
});
