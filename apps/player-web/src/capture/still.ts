/**
 * One still image of the captured tab for the preview upload. The image
 * keeps its aspect ratio, is never upscaled, fits 960×540, and stays under
 * the Server's 500 KiB limit: quality drops first, then size.
 */
export const PREVIEW_MAX_WIDTH = 960;
export const PREVIEW_MAX_HEIGHT = 540;
export const PREVIEW_MAX_BYTES = 500 * 1024;

const QUALITIES = [0.75, 0.6, 0.45];
const SCALES = [1, 0.75, 0.5];

/** The largest size that fits the bounds without upscaling. */
export function fitWithin(
  width: number,
  height: number,
  maxWidth: number,
  maxHeight: number,
): { width: number; height: number } {
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export interface StillImage {
  blob: Blob;
  width: number;
  height: number;
}

export type Canvas = (
  width: number,
  height: number,
) => {
  draw(source: CanvasImageSource): void;
  encode(quality: number): Promise<Blob>;
};

export const offscreenCanvas: Canvas = (width, height) => {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("No 2D canvas");
  return {
    draw: (source) => context.drawImage(source, 0, 0, width, height),
    encode: (quality) => canvas.convertToBlob({ type: "image/jpeg", quality }),
  };
};

export async function stillImage(
  video: HTMLVideoElement,
  canvas: Canvas = offscreenCanvas,
): Promise<StillImage | undefined> {
  if (video.videoWidth === 0 || video.videoHeight === 0) return undefined;
  const fitted = fitWithin(
    video.videoWidth,
    video.videoHeight,
    PREVIEW_MAX_WIDTH,
    PREVIEW_MAX_HEIGHT,
  );
  for (const scale of SCALES) {
    const width = Math.max(1, Math.round(fitted.width * scale));
    const height = Math.max(1, Math.round(fitted.height * scale));
    const surface = canvas(width, height);
    surface.draw(video);
    for (const quality of QUALITIES) {
      const blob = await surface.encode(quality);
      if (blob.size > 0 && blob.size <= PREVIEW_MAX_BYTES) {
        return { blob, width, height };
      }
    }
  }
  return undefined;
}
