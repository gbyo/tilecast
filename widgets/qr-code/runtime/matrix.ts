/** QR encoding and drawing, shared by the Widgets that show a code. */
import { svg, type TemplateResult } from "lit";
import qrcode from "qrcode-generator";

/** Quiet-zone width in modules; every drawn code reserves it. */
const QUIET_ZONE = 4;

export interface QrMatrix {
  readonly count: number;
  readonly dark: (row: number, col: number) => boolean;
}

/**
 * The encoder keeps only the low byte of each character. Handing it UTF-8
 * bytes keeps text outside Latin-1 intact, and phones read UTF-8.
 */
const utf8 = (text: string) =>
  Array.from(new TextEncoder().encode(text), (byte) =>
    String.fromCharCode(byte),
  ).join("");

/** The most bytes a code holds at error correction levels M and L. */
const LEVEL_M_BYTES = 2331;
const LEVEL_L_BYTES = 2953;

export const fitsQrCode = (payload: string) =>
  utf8(payload).length <= LEVEL_L_BYTES;

/** The code for a payload, or null when it is empty or too long for one. */
export function encodeQrCode(payload: string): QrMatrix | null {
  const bytes = utf8(payload);
  if (bytes === "" || bytes.length > LEVEL_L_BYTES) return null;
  const code = qrcode(0, bytes.length > LEVEL_M_BYTES ? "L" : "M");
  code.addData(bytes);
  code.make();
  return {
    count: code.getModuleCount(),
    dark: (row, col) => code.isDark(row, col),
  };
}

/**
 * The code as an SVG with class `code`, in the theme's foreground on its
 * background. The caller keeps that pair dark on light, so the code scans.
 */
export function renderQrMatrix(
  matrix: QrMatrix,
  label: string,
): TemplateResult {
  const cells: string[] = [];
  for (let row = 0; row < matrix.count; row++) {
    for (let col = 0; col < matrix.count; col++) {
      if (matrix.dark(row, col)) {
        cells.push(`M${col + QUIET_ZONE} ${row + QUIET_ZONE}h1v1h-1z`);
      }
    }
  }
  const size = matrix.count + QUIET_ZONE * 2;
  return svg`<svg
    class="code"
    viewBox="0 0 ${size} ${size}"
    shape-rendering="crispEdges"
    role="img"
    aria-label=${label}
  >
    <rect width=${size} height=${size} fill="var(--tc-color-bg)" />
    <path d=${cells.join("")} fill="var(--tc-color-fg)" />
  </svg>`;
}
