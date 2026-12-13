/**
 * The display test image: a Tilecast-branded pattern at the screen's own
 * resolution, with references for cropping, overscan and aspect ratio.
 * Studio draws it, so no image is bundled and the text is localized.
 */

const MAX_WIDTH = 3840;
const MAX_HEIGHT = 2160;
const FALLBACK = { width: 1920, height: 1080 };

/** The reported resolution, scaled down to at most 4K, or 1080p. */
export function testPatternSize(screen: {
  screenWidth?: number;
  screenHeight?: number;
}) {
  const width = Math.round(screen.screenWidth ?? 0);
  const height = Math.round(screen.screenHeight ?? 0);
  if (width < 320 || height < 320 || width > 16_384 || height > 16_384)
    return FALLBACK;
  const scale = Math.min(
    1,
    MAX_WIDTH / Math.max(width, height),
    MAX_HEIGHT / Math.min(width, height),
  );
  return {
    width: Math.round(width * scale),
    height: Math.round(height * scale),
  };
}

export type TestPatternText = {
  title: string;
  screen: string;
  resolution: string;
  safeArea: string;
};

const BARS = [
  "#ffffff",
  "#f5d90a",
  "#00c2d1",
  "#2fbf71",
  "#d23bd6",
  "#e5484d",
  "#3e63dd",
  "#111113",
];

function corner(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  dx: number,
  dy: number,
  size: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + dx * size, y);
  ctx.lineTo(x, y);
  ctx.lineTo(x, y + dy * size);
  ctx.stroke();
}

/** Draws the pattern. Separate from encoding so it stays testable. */
export function drawTestPattern(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  text: TestPatternText,
  font = "Geist, ui-sans-serif, system-ui, sans-serif",
) {
  const unit = Math.min(width, height);
  const line = Math.max(1, Math.round(unit / 540));
  ctx.fillStyle = "#0b0c0e";
  ctx.fillRect(0, 0, width, height);

  // A square grid: cells that look stretched mean the aspect ratio is wrong.
  const cell = unit / 12;
  ctx.strokeStyle = "rgba(255,255,255,0.12)";
  ctx.lineWidth = line;
  for (
    let x = width / 2 - cell * Math.ceil(width / 2 / cell);
    x <= width;
    x += cell
  ) {
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, 0);
    ctx.lineTo(Math.round(x) + 0.5, height);
    ctx.stroke();
  }
  for (
    let y = height / 2 - cell * Math.ceil(height / 2 / cell);
    y <= height;
    y += cell
  ) {
    ctx.beginPath();
    ctx.moveTo(0, Math.round(y) + 0.5);
    ctx.lineTo(width, Math.round(y) + 0.5);
    ctx.stroke();
  }

  // A border on the outermost pixels shows whether the display crops edges.
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = line * 2;
  ctx.strokeRect(line, line, width - line * 2, height - line * 2);
  ctx.lineWidth = line * 4;
  const mark = unit / 10;
  corner(ctx, line * 6, line * 6, 1, 1, mark);
  corner(ctx, width - line * 6, line * 6, -1, 1, mark);
  corner(ctx, line * 6, height - line * 6, 1, -1, mark);
  corner(ctx, width - line * 6, height - line * 6, -1, -1, mark);

  // Safe areas at 90% and 80%, where overscan commonly cuts.
  ctx.setLineDash([line * 8, line * 6]);
  ctx.lineWidth = line;
  for (const [inset, color] of [
    [0.05, "rgba(245,217,10,0.7)"],
    [0.1, "rgba(0,194,209,0.7)"],
  ] as const) {
    ctx.strokeStyle = color;
    ctx.strokeRect(
      width * inset,
      height * inset,
      width * (1 - inset * 2),
      height * (1 - inset * 2),
    );
  }
  ctx.setLineDash([]);

  // A circle that must look round, with a centre cross.
  const radius = unit * 0.3;
  ctx.strokeStyle = "rgba(255,255,255,0.55)";
  ctx.lineWidth = line * 2;
  ctx.beginPath();
  ctx.arc(width / 2, height / 2, radius, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(width / 2 - mark / 2, height / 2);
  ctx.lineTo(width / 2 + mark / 2, height / 2);
  ctx.moveTo(width / 2, height / 2 - mark / 2);
  ctx.lineTo(width / 2, height / 2 + mark / 2);
  ctx.stroke();

  // Colour bars and a grey ramp along the bottom safe area.
  const barTop = height * 0.8 - unit * 0.09;
  const barHeight = unit * 0.05;
  const barLeft = width * 0.2;
  const barWidth = (width * 0.6) / BARS.length;
  BARS.forEach((color, index) => {
    ctx.fillStyle = color;
    ctx.fillRect(
      barLeft + index * barWidth,
      barTop,
      Math.ceil(barWidth),
      barHeight,
    );
  });
  const steps = 11;
  const stepWidth = (width * 0.6) / steps;
  for (let index = 0; index < steps; index += 1) {
    const level = Math.round((index / (steps - 1)) * 255);
    ctx.fillStyle = `rgb(${level},${level},${level})`;
    ctx.fillRect(
      barLeft + index * stepWidth,
      barTop + barHeight,
      Math.ceil(stepWidth),
      barHeight / 2,
    );
  }

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#ffffff";
  ctx.font = `600 ${Math.round(unit * 0.035)}px ${font}`;
  ctx.fillText("Tilecast", width / 2, height * 0.1 + unit * 0.07);
  ctx.font = `600 ${Math.round(unit * 0.07)}px ${font}`;
  ctx.fillText(text.title, width / 2, height / 2 - unit * 0.06, width * 0.7);
  ctx.font = `400 ${Math.round(unit * 0.035)}px ${font}`;
  ctx.fillStyle = "rgba(255,255,255,0.85)";
  ctx.fillText(text.screen, width / 2, height / 2 + unit * 0.04, width * 0.6);
  ctx.fillStyle = "rgba(255,255,255,0.65)";
  ctx.font = `400 ${Math.round(unit * 0.026)}px ${font}`;
  ctx.fillText(
    text.resolution,
    width / 2,
    height / 2 + unit * 0.1,
    width * 0.6,
  );
  ctx.textAlign = "left";
  ctx.fillStyle = "rgba(0,194,209,0.9)";
  ctx.font = `400 ${Math.round(unit * 0.02)}px ${font}`;
  ctx.fillText(
    text.safeArea,
    width * 0.1 + line * 8,
    height * 0.1 + unit * 0.025,
  );
}

/** Renders the pattern as a PNG file ready for the normal upload path. */
export async function renderTestPattern(
  size: { width: number; height: number },
  text: TestPatternText,
  filename: string,
): Promise<File> {
  try {
    await document.fonts?.load("600 48px Geist");
  } catch {
    // The system font is an acceptable fallback.
  }
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas_unavailable");
  drawTestPattern(ctx, size.width, size.height, text);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/png"),
  );
  if (!blob) throw new Error("canvas_unavailable");
  return new File([blob], filename, { type: "image/png" });
}
