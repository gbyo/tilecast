import { describe, expect, it } from "vitest";
import { fitWithin, PREVIEW_MAX_BYTES, stillImage, type Canvas } from "./still";

describe("still image", () => {
  it("fits without upscaling or cropping", () => {
    expect(fitWithin(1920, 1080, 960, 540)).toEqual({
      width: 960,
      height: 540,
    });
    expect(fitWithin(1080, 1920, 960, 540)).toEqual({
      width: 304,
      height: 540,
    });
    expect(fitWithin(640, 360, 960, 540)).toEqual({ width: 640, height: 360 });
  });

  it("lowers quality, then size, to stay under the upload limit", async () => {
    const tried: string[] = [];
    const canvas: Canvas = (width, height) => ({
      draw: () => undefined,
      encode: async (quality) => {
        tried.push(`${width}x${height}@${quality}`);
        const size = width * height * quality * 2.2;
        return new Blob([new Uint8Array(Math.round(size))]);
      },
    });
    const video = { videoWidth: 1920, videoHeight: 1080 } as HTMLVideoElement;
    const image = await stillImage(video, canvas);
    expect(image!.blob.size).toBeLessThanOrEqual(PREVIEW_MAX_BYTES);
    expect(tried[0]).toBe("960x540@0.75");
    expect(image).toMatchObject({ width: 720, height: 405 });
  });

  it("has nothing to encode before the first frame", async () => {
    const video = { videoWidth: 0, videoHeight: 0 } as HTMLVideoElement;
    expect(await stillImage(video)).toBeUndefined();
  });
});
