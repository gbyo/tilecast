import { describe, expect, it } from "vitest";
import type { LayoutPlacement } from "../../api/types";
import {
  applyCrop,
  cropOf,
  imageBox,
  moveImage,
  resizeFrame,
  resizeImage,
  startCrop,
  zoomImage,
  type CropView,
} from "./mediaCrop";

const canvas = { width: 1920, height: 1080 };
const photo = (change: Partial<LayoutPlacement> = {}): LayoutPlacement => ({
  id: "photo",
  type: "asset",
  name: "Photo",
  x: 100,
  y: 100,
  width: 400,
  height: 400,
  layer: 1,
  opacity: 1,
  visible: true,
  locked: false,
  playback: { fit: "cover" },
  ...change,
});
const covers = ({ frame, image }: CropView) => {
  expect(image.x).toBeLessThanOrEqual(frame.x + 0.01);
  expect(image.y).toBeLessThanOrEqual(frame.y + 0.01);
  expect(image.x + image.width).toBeGreaterThanOrEqual(
    frame.x + frame.width - 0.01,
  );
  expect(image.y + image.height).toBeGreaterThanOrEqual(
    frame.y + frame.height - 0.01,
  );
};

describe("mediaCrop", () => {
  it("shows the whole picture behind the box that it fills", () => {
    expect(startCrop(photo(), 2)).toEqual({
      frame: { x: 100, y: 100, width: 400, height: 400 },
      image: { x: -100, y: 100, width: 800, height: 400 },
    });
  });

  it("starts with the visible picture when the box has space beside it", () => {
    const { frame, image } = startCrop(photo({ playback: undefined }), 2);
    expect(frame).toEqual({ x: 100, y: 200, width: 400, height: 200 });
    expect(image).toEqual(frame);
  });

  it("reads back the crop that it drew", () => {
    const frame = { x: 40, y: 60, width: 300, height: 500 };
    const crop = { x: 0.2, y: 0.75, zoom: 2.4 };
    expect(cropOf({ frame, image: imageBox(frame, crop, 1.5) })).toEqual(crop);
  });

  it("never uncovers the frame when the picture moves, zooms or scales", () => {
    const start = startCrop(photo(), 1.5);
    covers(moveImage(start, 5000, -5000));
    covers(zoomImage(moveImage(zoomImage(start, 4), 900, 900), 1));
    covers(resizeImage(start, "se", -5000, -5000));
    covers(resizeImage(zoomImage(start, 3), "nw", 5000, 5000));
    expect(cropOf(zoomImage(start, 99)).zoom).toBe(10);
  });

  it("zooms around the center of the frame", () => {
    const { frame, image } = zoomImage(startCrop(photo(), 1), 2);
    expect(image.x + image.width / 2).toBe(frame.x + frame.width / 2);
    expect(image.width).toBe(800);
  });

  it("crops a side without moving the picture, up to its edge", () => {
    const start = startCrop(photo(), 2);
    const cut = resizeFrame(start, "w", 150, 0);
    expect(cut.frame).toEqual({ x: 250, y: 100, width: 250, height: 400 });
    expect(cut.image).toEqual(start.image);
    // The picture reaches from -100 to 700, and the canvas starts at 0.
    const page = { x: 0, y: 0, ...canvas };
    expect(resizeFrame(start, "e", 9000, 0, page).frame.width).toBe(600);
    expect(resizeFrame(start, "w", -9000, 0, page).frame.x).toBe(0);
    expect(resizeFrame(start, "w", -9000, 0).frame.x).toBe(-100);
  });

  it("stores the frame and the crop, and nothing for a centered picture", () => {
    const item = photo();
    const start = startCrop(item, 2);
    applyCrop(item, moveImage(start, 200, 0), canvas);
    expect(item.playback).toEqual({
      fit: "cover",
      crop: { x: 0, y: 0.5, zoom: 1 },
    });
    applyCrop(item, start, canvas);
    expect(item.playback).toEqual({ fit: "cover" });
  });

  it("keeps the picture in place when a turned one is cropped", () => {
    const item = photo({ rotation: 90 });
    // The left half goes. On a picture turned to the right, that is the top.
    applyCrop(item, resizeFrame(startCrop(item, 1), "w", 200, 0), canvas);
    expect(item.width).toBe(200);
    expect(item.x + item.width / 2).toBeCloseTo(300);
    expect(item.y + item.height / 2).toBeCloseTo(400);
  });
});
