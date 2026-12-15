// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Asset, LayoutPlacement } from "../../api/types";
import { LayoutPlacementView } from "./LayoutPlacementView";

const placement: LayoutPlacement = {
  id: "placement-1",
  type: "asset",
  name: "Artwork",
  assetId: "asset-1",
  x: 0,
  y: 0,
  width: 640,
  height: 360,
  layer: 0,
  opacity: 1,
  visible: true,
  locked: false,
};

function imageSource(content: Partial<Asset>) {
  const { container } = render(
    <LayoutPlacementView
      item={placement}
      canvas={{
        width: 1920,
        height: 1080,
        orientation: "landscape",
        backgroundColor: "#000000",
        safeAreaPercent: 5,
      }}
      content={
        {
          id: "asset-1",
          name: "Artwork",
          thumbnailUrl: "/thumbnail",
          processingStatus: "ready",
          ...content,
        } as Asset
      }
    />,
  );
  return container.querySelector("img")?.getAttribute("src");
}

describe("LayoutPlacementView media", () => {
  it("shows the full image, which keeps its detail and transparency", () => {
    expect(imageSource({ type: "image" })).toBe(
      "/api/v1/assets/asset-1/preview",
    );
  });

  it("shows the thumbnail until the image is ready", () => {
    expect(imageSource({ type: "image", processingStatus: "processing" })).toBe(
      "/thumbnail",
    );
  });

  it("shows a video's poster", () => {
    expect(imageSource({ type: "video" })).toBe("/thumbnail");
  });
});
