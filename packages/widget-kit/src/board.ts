/**
 * The board: a heading over content that fills the rest of the Widget.
 *
 * List, Table, Cards and Timeline share it, so their headings line up when
 * two of them are on one screen. On a wide strip the heading moves beside
 * the content.
 */
import { css, html, nothing, type TemplateResult } from "lit";
import type { WidgetSize } from "./controllers/geometry.ts";

export const boardStyles = css`
  .tc-board {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    gap: clamp(6px, 3.4cqmin, 64px);
    min-height: 0;
    padding: var(--tc-gutter);
  }
  .tc-board-heading {
    flex: none;
    max-width: 100%;
    font-size: clamp(14px, min(9cqh, 6.4cqw), 180px);
    font-weight: 700;
    letter-spacing: -0.03em;
    line-height: 1.12;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  [data-tc-left-out] {
    visibility: hidden;
  }
  @container tc-widget (min-aspect-ratio: 3/1) {
    .tc-board {
      flex-direction: row;
      align-items: center;
      gap: clamp(12px, 18cqh, 120px);
    }
    .tc-board-heading {
      max-width: 24cqw;
      font-size: clamp(14px, min(24cqh, 3.4cqw), 180px);
      white-space: normal;
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
    }
    .tc-board > :not(.tc-board-heading) {
      align-self: stretch;
    }
  }
`;

export function boardHeading(text: string): TemplateResult | typeof nothing {
  return text
    ? html`<div class="heading tc-board-heading">${text}</div>`
    : nothing;
}

/**
 * Author colors for a board. An author who picks a text color but has no
 * accent to pick gets the text color as the accent, so the default blue does
 * not clash with their colors.
 */
export function authorColors(config: {
  readonly background: string | null;
  readonly foreground: string | null;
}): Partial<Record<"background" | "foreground" | "accent", string | null>> {
  const { background, foreground } = config;
  return foreground
    ? { background, foreground, accent: foreground }
    : { background, foreground };
}

export interface TilePlan {
  readonly columns: number;
  readonly rows: number;
  /** Items that have a place. */
  readonly shown: number;
  /** The largest type at which one item fits its place. */
  readonly unit: number;
}

/**
 * Places equal items in the arrangement that gives them the largest type.
 *
 * `width` and `height` are what one item needs, in multiples of its type
 * size. When the type would be smaller than `minimum`, the last items are
 * left out.
 */
export function planTiles(
  count: number,
  area: WidgetSize,
  item: { readonly width: number; readonly height: number },
  { gap, minimum }: { readonly gap: number; readonly minimum: number },
): TilePlan {
  if (!(area.width > 0 && area.height > 0)) {
    // Not measured yet: keep every item, for the first frame to replace.
    const columns = Math.max(1, Math.ceil(Math.sqrt(count)));
    const rows = Math.max(1, Math.ceil(count / columns));
    return { columns, rows, shown: count, unit: minimum };
  }
  for (let shown = Math.max(1, count); ; shown -= 1) {
    let best: TilePlan | null = null;
    let bestScore = 0;
    for (let columns = 1; columns <= shown; columns += 1) {
      const rows = Math.ceil(shown / columns);
      const unit = Math.min(
        (area.width - gap * (columns - 1)) / columns / item.width,
        (area.height - gap * (rows - 1)) / rows / item.height,
      );
      // A full last row looks better than slightly larger type.
      const score = unit * (shown / (columns * rows)) ** 0.5;
      if (score <= bestScore) continue;
      bestScore = score;
      best = { columns, rows, shown, unit };
    }
    if (best && (best.unit >= minimum || shown === 1)) return best;
    if (shown === 1) return { columns: 1, rows: 1, shown, unit: minimum };
  }
}

const clamp = (low: number, value: number, high: number) =>
  Math.min(high, Math.max(low, value));

/** The box under or beside the heading, as `boardStyles` draws it. */
export function boardArea(
  { width, height }: WidgetSize,
  heading: boolean,
): WidgetSize {
  const short = Math.min(width, height);
  const gutter = clamp(8, short * 0.06, 120);
  const inner = { width: width - gutter * 2, height: height - gutter * 2 };
  if (!heading) return inner;
  if (width >= height * 3) {
    const beside = clamp(12, height * 0.18, 120) + width * 0.24;
    return { width: inner.width - beside, height: inner.height };
  }
  const type = clamp(14, Math.min(height * 0.09, width * 0.064), 180);
  const gap = clamp(6, short * 0.034, 64);
  return { width: inner.width, height: inner.height - type * 1.12 - gap };
}
