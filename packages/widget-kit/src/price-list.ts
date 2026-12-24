/**
 * The price list both Menu Boards draw: sections of items, each with its
 * price at the end of the line, and an optional rail of photos.
 *
 * The plan picks the columns at which the whole menu gets the largest type
 * in the box. A FitController on `.price-list` then corrects for the widths
 * of real glyphs, so a short menu fills the screen and a long one stays
 * whole. The columns are plain boxes: engines disagree about the space at a
 * break of a CSS multi-column flow.
 */
import { css, html, nothing, type TemplateResult } from "lit";
import { luminance, type WidgetTheme } from "@tilecast/widget-sdk";
import type { WidgetSize } from "./controllers/geometry.ts";
import { cssProps } from "./css-props.ts";

export interface PriceListItem {
  /** The record a visitor selects with the item. */
  readonly id?: string;
  readonly title: string;
  readonly description?: string;
  readonly price?: string;
  /** Shown after the title of an item that cannot be ordered now. */
  readonly unavailable?: string;
}

export interface PriceListSection {
  /** Display text of the section, or "" for items without one. */
  readonly title: string;
  readonly items: readonly PriceListItem[];
}

export interface PriceListPhoto {
  readonly url: string;
  readonly caption: string;
}

export interface PriceList {
  readonly heading: string;
  readonly sections: readonly PriceListSection[];
  /** At most MAX_PRICE_LIST_PHOTOS are drawn. */
  readonly photos?: readonly PriceListPhoto[];
  /** A quiet line below the list. */
  readonly note?: string;
  readonly compact?: boolean;
  /** Dots from each title to its price. */
  readonly leaders?: boolean;
  /** A visitor can scroll the list, so a long menu keeps its type size. */
  readonly scrolls?: boolean;
}

export const MAX_PRICE_LIST_PHOTOS = 3;

/** A warm accent that stays readable on the board's own background. */
export function priceListAccent(
  theme: WidgetTheme,
  background: string | null,
): string {
  return luminance(background ?? theme.background) > 0.4
    ? "#a5431c"
    : "#f2b65c";
}

/*
 * The layout in ems of an item's title. The styles below draw exactly these
 * sizes, so the plan and the page agree and FitController only corrects for
 * the widths of real glyphs.
 */
const ROW = 1.8;
const COMPACT_ROW = 1.48;
const DESCRIPTION = 0.98;
const SECTION_NAME = 1.5;
const SECTION_GAP = 0.8;
const COLUMN_GAP = 2.4;
const MAX_COLUMNS = 4;
/** The least height of a row in a list that a visitor can use. */
const TOUCH_ROW_PX = 56;
/** A smaller description cannot be read on a screen. */
const MINIMUM_DESCRIPTION_PX = 9.5;

/** The width of the widest ordinary row, in ems of its title. */
function measureOf(sections: readonly PriceListSection[]): number {
  let widest = 0;
  for (const { items } of sections)
    for (const item of items)
      widest = Math.max(
        widest,
        // One long name wraps rather than shrinking the whole board.
        Math.min(24, item.title.length + (item.unavailable?.length ?? 0)) *
          0.54 +
          (item.price?.length ?? 0) * 0.62,
      );
  return Math.max(10, widest + 1.6);
}

/** Rows that stay together in one column. */
interface Block {
  readonly section: PriceListSection;
  readonly items: readonly PriceListItem[];
  /** Whether the block starts its section, with the name above it. */
  readonly first: boolean;
  readonly height: number;
}

function blocksOf(
  sections: readonly PriceListSection[],
  row: (item: PriceListItem) => number,
  whole: boolean,
): Block[] {
  return sections.flatMap((section) => {
    const block = (items: readonly PriceListItem[], first: boolean): Block => ({
      section,
      items,
      first,
      height:
        items.reduce((sum, item) => sum + row(item), 0) +
        (first && section.title ? SECTION_NAME : 0),
    });
    return whole
      ? [block(section.items, true)]
      : section.items.map((item, index) => block([item], index === 0));
  });
}

/** Fills columns in order, none higher than `limit`. */
function fill(blocks: readonly Block[], limit: number): Block[][] {
  const columns: Block[][] = [];
  let height = 0;
  for (const block of blocks) {
    const column = columns.at(-1);
    const next = height + (block.first ? SECTION_GAP : 0) + block.height;
    if (column && next <= limit) {
      column.push(block);
      height = next;
    } else {
      columns.push([block]);
      height = block.height;
    }
  }
  return columns;
}

/** The lowest set of at most `count` columns, and its height. */
function balance(blocks: readonly Block[], count: number) {
  let low = Math.max(...blocks.map(({ height }) => height));
  let high = blocks.reduce((sum, { height }) => sum + height + SECTION_GAP, 0);
  for (let step = 0; step < 14; step += 1) {
    const middle = (low + high) / 2;
    if (fill(blocks, middle).length <= count) high = middle;
    else low = middle;
  }
  return { columns: fill(blocks, high), height: high };
}

export interface PriceListPlan {
  readonly columns: readonly (readonly PriceListSection[])[];
  readonly descriptions: boolean;
  /** A strip or a small zone keeps only the items and their prices. */
  readonly bare: boolean;
  readonly photos: "none" | "side" | "top";
  readonly fontPx: number;
  /** The list is longer than its box, and the visitor scrolls it. */
  readonly scrolls: boolean;
}

/** The columns at which the whole menu gets the largest type in the box. */
export function planPriceList(
  list: PriceList,
  size: WidgetSize,
): PriceListPlan {
  const { width, height } = size;
  const sections = list.sections.filter(({ items }) => items.length > 0);
  const bare = width > 0 && (height <= 220 || width <= 260);
  const photos =
    bare || !list.photos?.length ? "none" : width > height ? "side" : "top";
  const short = Math.min(width, height);
  const gutter = 2 * Math.min(120, Math.max(8, short * 0.06));
  const areaWidth = width * (photos === "side" ? 0.69 : 1) - gutter;
  const areaHeight =
    height * (photos === "top" ? 0.76 : 1) -
    gutter -
    (list.heading && !bare ? short * 0.155 : 0) -
    (list.note ? short * 0.07 : 0);
  const measure = measureOf(sections);

  const best = (descriptions: boolean) => {
    const row = (item: PriceListItem) =>
      (list.compact ? COMPACT_ROW : ROW) +
      (descriptions && item.description ? DESCRIPTION : 0);
    let chosen = { score: 0, fontPx: 0, columns: [] as Block[][] };
    for (let count = 1; count <= MAX_COLUMNS && sections.length; count += 1) {
      const whole = balance(blocksOf(sections, row, true), count);
      const split = balance(blocksOf(sections, row, false), count);
      // A section only continues in the next column when that pays.
      const { columns, height: tall } =
        split.height < whole.height * 0.8 ? split : whole;
      const fontPx = Math.min(
        130,
        short * 0.12,
        areaHeight / tall,
        areaWidth / (count * measure + (count - 1) * COLUMN_GAP),
      );
      // An eye loses the row between a name and a price far to its right.
      const columnWidth = areaWidth / count - COLUMN_GAP * fontPx;
      const score = fontPx * (columnWidth > 1.8 * measure * fontPx ? 0.7 : 1);
      if (columns.length === count && score > chosen.score * 1.02)
        chosen = { score, fontPx, columns };
      // Without a size, as in a test, everything stands in one column.
      if (width === 0) return { score: 1, fontPx: 16, columns };
    }
    return chosen;
  };

  const described = !list.compact && !bare;
  let plan = best(described);
  const descriptions =
    described && (width === 0 || plan.fontPx * 0.66 >= MINIMUM_DESCRIPTION_PX);
  if (described && !descriptions) plan = best(false);
  const rowHeight = list.compact ? COMPACT_ROW : ROW;
  const scrolls =
    list.scrolls === true &&
    width > 0 &&
    sections.length > 0 &&
    plan.fontPx < Math.max(short * 0.034, TOUCH_ROW_PX / rowHeight);
  if (scrolls) {
    const fontPx = Math.max(14, short * 0.04);
    const count = areaWidth > (2 * measure + COLUMN_GAP) * fontPx ? 2 : 1;
    const row = (item: PriceListItem) =>
      Math.max(
        TOUCH_ROW_PX / fontPx,
        rowHeight + (described && item.description ? DESCRIPTION : 0),
      );
    const { columns } = balance(blocksOf(sections, row, true), count);
    plan = { score: 0, fontPx, columns };
  }
  return {
    scrolls,
    columns: plan.columns.map((blocks) => {
      const parts: { title: string; items: PriceListItem[] }[] = [];
      let last: PriceListSection | null = null;
      for (const block of blocks) {
        if (block.section !== last)
          parts.push({
            title: block.first ? block.section.title : "",
            items: [],
          });
        parts.at(-1)?.items.push(...block.items);
        last = block.section;
      }
      return parts;
    }),
    descriptions: scrolls ? described : descriptions,
    bare,
    photos,
    fontPx: Math.max(9, plan.fontPx),
  };
}

/** Draws the list in a Widget's own box, from its GeometryController. */
export function priceList(list: PriceList, size: WidgetSize): TemplateResult {
  const plan = planPriceList(list, size);
  return html`<div
    class="price-board"
    data-photos=${plan.photos}
    ?data-compact=${list.compact === true}
    ?data-leaders=${list.leaders !== false}
  >
    <div class="price-main">
      ${
        list.heading && !plan.bare
          ? html`<div class="heading">${list.heading}</div>`
          : nothing
      }
      <div class="price-area">
        <div
          class="price-list"
          data-tc-scroller=${list.scrolls ? "" : nothing}
          data-tc-rows=${list.scrolls ? "" : nothing}
          ?data-scrolls=${plan.scrolls}
          style=${cssProps({
            "--type": `${plan.fontPx.toFixed(2)}px`,
            "--tc-fit": plan.scrolls ? "1" : null,
          })}
        >
          ${plan.columns.map(
            (sections) =>
              html`<div class="price-column">
                ${sections.map(
                  (section) =>
                    html`<section>
                      ${
                        section.title
                          ? html`<h3 class="section-name">${section.title}</h3>`
                          : nothing
                      }
                      <ul>
                        ${section.items.map((item) =>
                          renderItem(item, plan.descriptions),
                        )}
                      </ul>
                    </section>`,
                )}
              </div>`,
          )}
        </div>
      </div>
      ${
        list.note
          ? html`<div class="price-note" role="note">${list.note}</div>`
          : nothing
      }
    </div>
    ${
      plan.photos === "none"
        ? nothing
        : html`<div class="price-photos">
            ${(list.photos ?? []).slice(0, MAX_PRICE_LIST_PHOTOS).map(
              ({ url, caption }) =>
                html`<figure>
                  <img src=${url} alt="" />
                  <figcaption>${caption}</figcaption>
                </figure>`,
            )}
          </div>`
    }
  </div>`;
}

function renderItem(item: PriceListItem, description: boolean): TemplateResult {
  return html`<li
    class=${item.unavailable ? "item unavailable" : "item"}
    data-tc-item=${item.id ?? nothing}
  >
    <div class="line">
      <span class="title">${item.title}</span>
      ${
        item.unavailable
          ? html`<span class="tag">${item.unavailable}</span>`
          : nothing
      }
      <span class="leader" aria-hidden="true"></span>
      ${item.price ? html`<span class="price">${item.price}</span>` : nothing}
    </div>
    ${
      description && item.description
        ? html`<div class="description">${item.description}</div>`
        : nothing
    }
  </li>`;
}

export const priceListStyles = css`
  .price-board {
    position: absolute;
    inset: 0;
    display: flex;
    overflow: hidden;
  }
  .price-main {
    flex: 1 1 0;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 3.5cqmin;
    padding: var(--tc-gutter);
  }
  .heading {
    flex: none;
    font-size: clamp(16px, min(10.5cqmin, 7cqw), 220px);
    font-weight: 700;
    letter-spacing: -0.03em;
    line-height: 1.05;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding-bottom: 0.08em;
  }
  .price-area {
    flex: 1 1 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  /* A short menu sits nearer to its heading than to the bottom edge. */
  .price-area::before,
  .price-area::after {
    content: "";
    flex: 1 1 0;
  }
  .price-area::after {
    flex-grow: 2;
  }
  .price-list {
    flex: 0 1 auto;
    min-height: 0;
    display: flex;
    align-items: flex-start;
    gap: 2.4em;
    overflow: hidden;
    font-size: max(9px, calc(var(--tc-fit, 1) * var(--type, 16px)));
    line-height: 1.2;
  }
  .price-column {
    flex: 1 1 0;
    min-width: 0;
  }
  .price-list section + section {
    padding-top: 0.8em;
  }
  .section-name {
    margin: 0;
    padding-bottom: 0.2em;
    color: var(--tc-color-accent);
    font-size: 1.12em;
    font-weight: 700;
    letter-spacing: -0.015em;
    line-height: 1.15;
    overflow-wrap: anywhere;
  }
  .price-list ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .item {
    padding: 0.3em 0;
  }
  :host([data-selectable]) .item[data-tc-item] {
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    justify-content: center;
  }
  .price-board[data-compact] .item {
    padding: 0.14em 0;
  }
  .line {
    display: flex;
    align-items: baseline;
    gap: 0.35em;
  }
  .title {
    min-width: 0;
    font-weight: 600;
    letter-spacing: -0.012em;
    overflow-wrap: anywhere;
  }
  .leader {
    flex: 1 1 1em;
    min-width: 0.6em;
    align-self: baseline;
  }
  .price-board[data-leaders] .leader {
    height: 0;
    border-bottom: max(1.5px, 0.07em) dotted var(--tc-color-fg-subtle);
  }
  .price {
    flex: none;
    font-weight: 700;
    font-variant-numeric: tabular-nums lining-nums;
    white-space: nowrap;
  }
  .description {
    max-width: 32em;
    margin-top: 0.12em;
    color: var(--tc-color-fg-muted);
    font-size: 0.66em;
    line-height: 1.3;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    overflow: hidden;
  }
  .unavailable .title,
  .unavailable .price {
    color: var(--tc-color-fg-subtle);
    text-decoration: line-through;
    text-decoration-thickness: 0.06em;
  }
  .tag {
    flex: none;
    font-size: 0.68em;
    font-weight: 700;
    color: var(--tc-color-accent);
    white-space: nowrap;
  }
  .price-note {
    flex: none;
    font-size: var(--tc-type-caption);
    color: var(--tc-color-fg-muted);
  }

  .price-photos {
    flex: none;
    width: 31cqw;
    display: flex;
    flex-direction: column;
    gap: max(2px, 0.4cqmin);
  }
  .price-photos figure {
    position: relative;
    flex: 1 1 0;
    min-width: 0;
    min-height: 0;
    margin: 0;
    overflow: hidden;
    background: var(--tc-color-surface);
  }
  .price-photos img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .price-photos figcaption {
    position: absolute;
    left: 2.2cqmin;
    bottom: 2.2cqmin;
    max-width: calc(100% - 4.4cqmin);
    padding: 0.28em 0.6em;
    border-radius: 0.4em;
    overflow-wrap: anywhere;
    background: var(--tc-color-bg);
    color: var(--tc-color-fg);
    font-size: clamp(11px, 3.1cqmin, 60px);
    font-weight: 600;
    line-height: 1.2;
  }

  .price-board[data-photos="top"] {
    flex-direction: column-reverse;
  }
  .price-board[data-photos="top"] .price-photos {
    width: 100%;
    height: 24cqh;
    flex-direction: row;
  }
`;
