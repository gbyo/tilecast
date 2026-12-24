import { describe, expect, it } from "vitest";
import type { RuntimeItem, RuntimeLayoutPayload } from "../../host/contract";
import { cropCss } from "../../views/layout-effects";
import { createProjector } from "../projector";

function project(playback: Record<string, unknown>, assetId = "image") {
  const manifest = {
    assets: [
      { assetId: "image", variantId: "original", mimeType: "image/png" },
      { assetId: "video", variantId: "original", mimeType: "video/mp4" },
    ],
    widgets: [],
    dataSources: [],
    playlists: [],
    layouts: [
      {
        id: "layout",
        document: {
          schemaVersion: 2,
          canvas: { width: 1920, height: 1080, backgroundColor: "#000" },
          placements: [
            {
              id: "photo",
              type: "asset",
              assetId,
              variantId: "original",
              x: 0,
              y: 0,
              width: 960,
              height: 1080,
              layer: 0,
              opacity: 1,
              visible: true,
              playback,
            },
          ],
        },
      },
    ],
  };
  const projector = createProjector({
    schema: 1,
    clockOffsetMs: 0,
    manifest,
    media: [
      { assetId: "image", variantId: "original", uri: "authorized-image" },
      { assetId: "video", variantId: "original", uri: "authorized-video" },
    ],
  })!;
  const item: RuntimeItem = {
    id: "layout",
    kind: "layout",
    layout: { layoutId: "layout" },
    src: "",
    durationMs: null,
    fitMode: "contain",
    audioEnabled: false,
    volume: 0,
    videoStartOffsetMs: null,
    videoEndOffsetMs: null,
  };
  const presentation = projector.project(
    { state: "playing", generation: 1, items: [item] },
    Date.parse("2026-10-13T12:00:00Z"),
  );
  if (presentation.state !== "playing") throw new Error("expected playing");
  return (presentation.items[0]!.layout as RuntimeLayoutPayload).zones[0]!;
}

describe("the crop of a photo or video in a Layout", () => {
  const crop = { x: 0.25, y: 0.75, zoom: 2 };

  it("reaches the zone when the media fills its box", () => {
    expect(project({ fit: "cover", crop }).image).toMatchObject({ crop });
    expect(
      project({ fit: "cover", crop }, "video").playlistItems![0],
    ).toMatchObject({ crop });
  });

  it("is ignored when all of the media shows", () => {
    expect(project({ fit: "contain", crop }).image).not.toHaveProperty("crop");
  });

  it("stays in range", () => {
    expect(
      project({ fit: "cover", crop: { x: -4, y: 9, zoom: 400 } }).image,
    ).toMatchObject({ crop: { x: 0, y: 1, zoom: 10 } });
  });

  it("zooms around the point that it keeps in view", () => {
    expect(cropCss(crop)).toEqual({
      objectPosition: "25% 75%",
      transform: "scale(2)",
      transformOrigin: "25% 75%",
    });
    expect(cropCss({ x: 0.5, y: 0, zoom: 1 })).toEqual({
      objectPosition: "50% 0%",
    });
  });
});
