// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LayoutDocument } from "../api/types";

const api = vi.hoisted(() => ({
  assets: vi.fn(),
  createLayout: vi.fn(),
  saveLayoutDraft: vi.fn(),
}));
const fonts = vi.hoisted(() => ({
  listFonts: vi.fn(),
  importGoogleFont: vi.fn(),
}));
const uploads = vi.hoisted(() => ({
  uploadFile: vi.fn(),
  waitUntilReady: vi.fn(),
}));
vi.mock("../api/client", () => ({ api }));
vi.mock("../api/fonts", () => fonts);
vi.mock("../setup/displayTestModel", () => uploads);

import { layoutTemplates } from ".";
import { createFromTemplate } from "./create";

const design = layoutTemplates.find(({ id }) => id === "local-berries")!;
const input = {
  design,
  orientation: "landscape" as const,
  layoutId: "layout-1",
  name: "Berries",
  csrf: "csrf",
  canUpload: true,
};
const savedDocument = () =>
  api.saveLayoutDraft.mock.calls[0]![2] as LayoutDocument;
const photo = new Blob(["photo"], { type: "image/jpeg" });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve({ ok: true, blob: () => Promise.resolve(photo) }),
    ),
  );
  api.assets.mockResolvedValue({ items: [] });
  api.createLayout.mockResolvedValue({
    id: "layout-1",
    draftRevision: 1,
    draft: { placements: [] },
  });
  api.saveLayoutDraft.mockImplementation((id: string) => ({ id }));
  fonts.listFonts.mockResolvedValue([]);
  fonts.importGoogleFont.mockImplementation(
    ({ sourceId }: { sourceId: string }) =>
      Promise.resolve({ id: `font-${sourceId}` }),
  );
  uploads.uploadFile.mockResolvedValue({ id: "asset-1" });
  uploads.waitUntilReady.mockImplementation((asset: unknown) =>
    Promise.resolve(asset),
  );
});

describe("a Layout from a built-in template", () => {
  it("adds the fonts and the photo, and saves the design with them", async () => {
    const result = await createFromTemplate(input);
    expect(result).toMatchObject({ missingFonts: [], missingPhotos: 0 });
    expect(fonts.importGoogleFont).toHaveBeenCalledWith(
      {
        sourceId: "playfair-display",
        subsets: ["latin", "latin-ext"],
        styles: ["normal", "italic"],
      },
      "csrf",
    );
    expect(api.createLayout).toHaveBeenCalledWith(
      expect.objectContaining({ id: "layout-1", canvasWidth: 1920 }),
      "csrf",
    );
    const { placements } = savedDocument();
    expect(placements[0]).toMatchObject({ type: "asset", assetId: "asset-1" });
    expect(
      placements.find(({ name }) => name === "Headline")!.primitive!.fontId,
    ).toBe("font-playfair-display");
  });

  it("uses the fonts and the photo that are already there", async () => {
    fonts.listFonts.mockResolvedValue([
      { id: "own-playfair", family: "Playfair Display" },
      { id: "own-figtree", family: "Figtree", sourceId: "figtree" },
    ]);
    api.assets.mockResolvedValue({
      items: [
        { id: "other", originalFilename: "Strawberry basket.jpg" },
        {
          id: "earlier",
          originalFilename: "Strawberry basket.jpg",
          originalSize: photo.size,
          processingStatus: "ready",
        },
      ],
    });
    await createFromTemplate(input);
    expect(fonts.importGoogleFont).not.toHaveBeenCalled();
    expect(uploads.uploadFile).not.toHaveBeenCalled();
    expect(savedDocument().placements[0]!.assetId).toBe("earlier");
  });

  it("still creates the Layout when fonts and photos cannot be added", async () => {
    fonts.importGoogleFont.mockRejectedValue(new Error("catalog"));
    const result = await createFromTemplate({
      ...input,
      canUpload: false,
    });
    expect(result.missingFonts).toEqual(["Figtree", "Playfair Display"]);
    expect(result.missingPhotos).toBe(1);
    expect(savedDocument().placements[0]).toMatchObject({
      type: "primitive",
      primitive: { fillColor: "#C0272D" },
    });
  });

  it("does not save again when a retry finds the design in place", async () => {
    api.createLayout.mockResolvedValue({
      id: "layout-1",
      draftRevision: 2,
      draft: { placements: [{ id: "one" }] },
    });
    const { layout } = await createFromTemplate(input);
    expect(layout.id).toBe("layout-1");
    expect(api.saveLayoutDraft).not.toHaveBeenCalled();
  });
});
