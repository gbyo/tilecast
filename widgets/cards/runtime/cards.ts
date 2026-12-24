/**
 * Cards V2: generic record cards as the focal point of the Widget.
 *
 * The author picks a records source and maps its fields onto title,
 * subtitle, body, image, badge and metadata slots. Values format from
 * their typed metadata in the screen locale; the Widget never branches on
 * the source provider.
 *
 * The cards fill the box: the plan picks the columns that give them the
 * largest type, and leaves out the last cards when they would be too small
 * to read. Images render only when the mapped value resolves through the
 * Widget's own media grant. A card without one shows its initial, so the
 * titles of a row stay aligned.
 */
import { css, html, nothing, type TemplateResult } from "lit";
import {
  empty,
  failure,
  firstRecordsDataset,
  parseHexColor,
  ready,
  type ConfigResult,
  type WidgetField,
  type WidgetRecord,
  type WidgetResources,
  type WidgetResolution,
  type WidgetValue,
} from "@tilecast/widget-sdk";
import {
  authorColors,
  boardArea,
  boardHeading,
  boardStyles,
  boundText,
  cssProps,
  FitController,
  formatWidgetValue,
  GeometryController,
  planTiles,
  TilecastWidgetElement,
  emptyState,
  fieldRef,
  type WidgetSize,
} from "@tilecast/widget-kit";

export const CARDS_DENSITIES = ["comfortable", "compact"] as const;
export type CardsDensity = (typeof CARDS_DENSITIES)[number];

export interface CardsConfig {
  readonly dataSourceId: string;
  readonly titleField: string;
  readonly subtitleField: string;
  readonly bodyField: string;
  readonly imageField: string;
  readonly badgeField: string;
  readonly metadataField: string;
  readonly heading: string;
  readonly maximumItems: number;
  readonly emptyText: string;
  readonly density: CardsDensity;
  readonly background: string | null;
  readonly foreground: string | null;
}

export interface CardsCard {
  readonly id: string;
  readonly values: Readonly<Record<string, WidgetValue>>;
  /**
   * A host-authorized image URI resolved through the Widget's own media
   * grant, or "". Text slots format at render time in the screen locale.
   */
  readonly imageUri: string;
}

export type CardSlot =
  "title" | "subtitle" | "body" | "image" | "badge" | "metadata";

export interface CardsData {
  readonly cards: readonly CardsCard[];
  readonly fields: Readonly<Record<string, WidgetField>>;
  readonly total: number;
}

/** The CardsConfig keys that name mapped source fields. */
type CardFieldKey =
  | "titleField"
  | "subtitleField"
  | "bodyField"
  | "imageField"
  | "badgeField"
  | "metadataField";

const SLOT_KEYS: Readonly<Record<CardSlot, CardFieldKey>> = {
  title: "titleField",
  subtitle: "subtitleField",
  body: "bodyField",
  image: "imageField",
  badge: "badgeField",
  metadata: "metadataField",
};

export function parseCardsConfig(value: unknown): ConfigResult<CardsConfig> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, problem: "configuration must be an object" };
  }
  const raw = value as Record<string, unknown>;
  const source = fieldRef(raw["dataSourceId"]);
  if (source === null || source.length > 200) {
    return { ok: false, problem: "dataSourceId must be a Data Source id" };
  }
  const slots: Record<CardSlot, string | null> = {
    title: fieldRef(raw["titleField"]),
    subtitle: fieldRef(raw["subtitleField"]),
    body: fieldRef(raw["bodyField"]),
    image: fieldRef(raw["imageField"]),
    badge: fieldRef(raw["badgeField"]),
    metadata: fieldRef(raw["metadataField"]),
  };
  for (const [slot, key] of Object.entries(slots)) {
    if (key === null) {
      return { ok: false, problem: `${slot} must be a field name` };
    }
  }
  const heading = boundText(raw["heading"] ?? "", 120);
  const emptyText = boundText(raw["emptyText"] ?? "", 200);
  const maximumItems = raw["maximumItems"] ?? 6;
  if (
    typeof maximumItems !== "number" ||
    !Number.isInteger(maximumItems) ||
    maximumItems < 1 ||
    maximumItems > 100
  ) {
    return {
      ok: false,
      problem: "maximumItems must be an integer from 1 to 100",
    };
  }
  const density = raw["density"] ?? "comfortable";
  if (!CARDS_DENSITIES.includes(density as never)) {
    return { ok: false, problem: "density is not a Cards density" };
  }
  return {
    ok: true,
    config: {
      dataSourceId: source,
      titleField: slots.title as string,
      subtitleField: slots.subtitle as string,
      bodyField: slots.body as string,
      imageField: slots.image as string,
      badgeField: slots.badge as string,
      metadataField: slots.metadata as string,
      heading,
      maximumItems,
      emptyText,
      density: density as CardsDensity,
      background: parseHexColor(raw["background"]),
      foreground: parseHexColor(raw["foreground"]),
    },
  };
}

function imageUri(
  value: WidgetValue | undefined,
  resources: WidgetResources,
): string {
  // Record asset values carry no variant. They resolve only when the host
  // granted exactly one verified variant for that asset.
  if (!value || value.kind !== "asset" || !value.assetId) return "";
  return resources.mediaForAsset(value.assetId) ?? "";
}

/** A record carries something worth showing when a mapped slot holds data. */
function hasDisplayableValue(
  record: WidgetRecord,
  config: CardsConfig,
): boolean {
  for (const slot of Object.keys(SLOT_KEYS) as CardSlot[]) {
    const key = config[SLOT_KEYS[slot]];
    if (key === "") continue;
    const value = record.values[key];
    if (!value) continue;
    if (
      typeof value.text === "string" ||
      typeof value.url === "string" ||
      typeof value.number === "number" ||
      typeof value.integer === "number" ||
      typeof value.boolean === "boolean" ||
      typeof value.date === "string" ||
      typeof value.datetime === "string" ||
      typeof value.durationSeconds === "number" ||
      (value.kind === "asset" && value.assetId)
    ) {
      return true;
    }
  }
  return false;
}

export function resolveCardsData(
  config: CardsConfig,
  resources: WidgetResources,
): WidgetResolution<CardsData> {
  if (config.dataSourceId === "") return empty("no_source");
  const document = resources.dataDocument(config.dataSourceId);
  if (!document) return empty("no_source");
  const dataset = firstRecordsDataset(document);
  if (!dataset) return failure("incompatible_source");
  const records: readonly WidgetRecord[] = dataset.records ?? [];
  if (records.length === 0) return empty("no_records");
  const fields: Record<string, WidgetField> = {};
  for (const field of dataset.fields ?? []) fields[field.key] = field;
  const cards: CardsCard[] = [];
  for (const record of records.slice(0, config.maximumItems)) {
    if (!hasDisplayableValue(record, config)) continue;
    const imageKey = config[SLOT_KEYS.image];
    cards.push({
      id: record.id,
      values: record.values,
      imageUri:
        imageKey === "" ? "" : imageUri(record.values[imageKey], resources),
    });
  }
  if (cards.length === 0) return empty("no_records");
  return ready({ cards, fields, total: records.length });
}

export class TilecastCardsWidget extends TilecastWidgetElement<
  CardsConfig,
  CardsData
> {
  static override styles = [
    ...(TilecastWidgetElement.styles as never[]),
    boardStyles,
    css`
      .grid {
        flex: 1 1 0;
        min-height: 0;
        min-width: 0;
        display: grid;
        grid-template-columns: repeat(var(--columns), minmax(0, 1fr));
        grid-auto-rows: minmax(0, 1fr);
        gap: var(--gap);
        overflow: hidden;
        font-size: max(9px, calc(var(--tc-fit, 1) * var(--unit)));
      }
      .grid[data-scrolls] {
        grid-auto-rows: var(--row);
      }
      .card {
        display: flex;
        flex-direction: column;
        min-width: 0;
        min-height: 0;
        background: var(--tc-color-surface);
        border-radius: clamp(6px, 0.7em, 36px);
        overflow: hidden;
      }
      .media {
        position: relative;
        flex: 0 0 46%;
        min-height: 0;
        display: grid;
        place-items: center;
        overflow: hidden;
        background: var(--tc-color-surface-raised);
        color: var(--tc-color-fg-subtle);
        font-size: 2.6em;
        font-weight: 600;
        line-height: 1;
      }
      .photo {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        object-fit: cover;
      }
      .words {
        flex: 1 1 0;
        min-width: 0;
        min-height: 0;
        overflow: hidden;
        display: flex;
        flex-direction: column;
        gap: 0.32em;
        padding: 1em 1.1em;
      }
      .grid[data-wide] .card:has(.media) {
        flex-direction: row;
      }
      .grid[data-wide] .media {
        flex: 0 0 38%;
        min-height: 0;
      }
      .grid[data-wide] .media + .words {
        flex: 1 1 0;
      }
      /* Centered, but what does not fit leaves at the bottom only. */
      .grid[data-wide] .words > :first-child {
        margin-top: auto;
      }
      .grid[data-wide] .words > :last-child {
        margin-bottom: auto;
      }
      /* A line that has no room is left out whole, not squeezed. */
      .words > * {
        flex: none;
      }
      [data-tc-left-out] {
        visibility: hidden;
      }
      .title {
        font-size: 1.42em;
        font-weight: 700;
        letter-spacing: -0.022em;
        line-height: 1.14;
        overflow-wrap: anywhere;
      }
      .subtitle {
        font-weight: 550;
        line-height: 1.25;
        color: var(--tc-color-fg-muted);
      }
      .body {
        margin-top: 0.2em;
        font-size: 0.92em;
        line-height: 1.38;
        color: var(--tc-color-fg-muted);
        -webkit-line-clamp: 4;
      }
      .title,
      .subtitle,
      .body {
        overflow: hidden;
        display: -webkit-box;
        -webkit-box-orient: vertical;
      }
      .title,
      .subtitle {
        -webkit-line-clamp: 2;
      }
      .badge {
        font-size: 0.8em;
        font-weight: 650;
        line-height: 1.25;
        color: var(--tc-color-accent);
      }
      .metadata {
        margin-top: auto;
        padding-top: 0.35em;
        font-size: 0.8em;
        font-weight: 500;
        color: var(--tc-color-fg-subtle);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .cards-wrap[data-density="compact"] .body {
        display: none;
      }
      .cards-wrap[data-density="compact"] .words {
        gap: 0.2em;
        padding: 0.75em 0.9em;
      }

      /* Small Layout zone: titles carry the grid. */
      @container tc-widget (max-width: 200px) {
        .subtitle,
        .body,
        .metadata {
          display: none;
        }
      }
    `,
  ];

  private readonly geometry = new GeometryController(this);
  private readonly fit = new FitController(this, {
    target: () =>
      this.renderRoot.querySelector<HTMLElement>(".grid:not([data-scrolls])"),
    minimum: 0.4,
    within: ".words",
    items: ".words > *",
    text: ".title, .subtitle, .body",
    textMinimum: 0.62,
  });

  protected override themeOverrides(config: CardsConfig) {
    return authorColors(config);
  }

  protected override renderEmpty(reason: string): TemplateResult {
    if (this.config?.emptyText) {
      return emptyState({ title: this.config.emptyText });
    }
    return super.renderEmpty(reason);
  }

  protected override renderContent(data: CardsData | null): TemplateResult {
    if (!data) return html``;
    const locale = this.context.locale;
    const slot = (
      card: CardsCard,
      name: Exclude<CardSlot, "image">,
    ): string => {
      const key = this.config[SLOT_KEYS[name]];
      if (key === "") return "";
      return formatWidgetValue(card.values[key], data.fields[key], { locale });
    };
    const words = data.cards.map((card) => ({
      card,
      title: slot(card, "title"),
      subtitle: slot(card, "subtitle"),
      body: this.config.density === "compact" ? "" : slot(card, "body"),
      badge: slot(card, "badge"),
      metadata: slot(card, "metadata"),
    }));
    const pictures = data.cards.some(({ imageUri }) => imageUri !== "");
    const plan = planCards(words, {
      area: boardArea(this.geometry.size, this.config.heading !== ""),
      pictures,
      scrolls: this.interactive,
    });
    return html`<div
      class="cards-wrap tc-board"
      data-density=${this.config.density}
    >
      ${boardHeading(this.config.heading)}
      <div
        class="grid"
        data-tc-scroller
        ?data-wide=${plan.wide}
        ?data-scrolls=${plan.scrolls}
        style=${cssProps({
          "--columns": `${plan.columns}`,
          "--unit": `${plan.unit.toFixed(2)}px`,
          "--gap": `${plan.gap.toFixed(1)}px`,
          "--row": `${plan.row.toFixed(1)}px`,
        })}
      >
        ${words.slice(0, plan.shown).map(
          ({ card, title, subtitle, body, badge, metadata }) =>
            html`<article class="card" data-tc-item=${card.id}>
              ${
                pictures
                  ? html`<div class="media">
                      ${
                        card.imageUri
                          ? html`<img
                              class="photo"
                              src=${card.imageUri}
                              alt=""
                            />`
                          : html`<span aria-hidden="true"
                              >${[...title][0]?.toLocaleUpperCase(locale)}</span
                            >`
                      }
                    </div>`
                  : nothing
              }
              <div class="words">
                ${badge ? html`<div class="badge">${badge}</div>` : nothing}
                ${title ? html`<div class="title">${title}</div>` : nothing}
                ${
                  subtitle
                    ? html`<div class="subtitle">${subtitle}</div>`
                    : nothing
                }
                ${body ? html`<div class="body">${body}</div>` : nothing}
                ${
                  metadata
                    ? html`<div class="metadata">${metadata}</div>`
                    : nothing
                }
              </div>
            </article>`,
        )}
      </div>
    </div>`;
  }
}

type CardWords = Partial<
  Record<"title" | "subtitle" | "body" | "badge" | "metadata", string>
>;

export interface CardsPlan {
  readonly columns: number;
  readonly shown: number;
  readonly unit: number;
  readonly gap: number;
  /** The height of a row when a visitor scrolls the cards. */
  readonly row: number;
  /** The picture is beside the words. */
  readonly wide: boolean;
  readonly scrolls: boolean;
}

/** What a card needs, in multiples of its type size. */
const CARD_WIDTH = 13;
const PICTURE_SHARE = 0.46;
/** Smaller type cannot be read from a distance. */
const LEGIBLE_PX = 8;
const TOUCH_PX = 17;

export function planCards(
  cards: readonly CardWords[],
  {
    area,
    pictures,
    scrolls = false,
  }: { area: WidgetSize; pictures: boolean; scrolls?: boolean },
): CardsPlan {
  const short = Math.max(0, Math.min(area.width, area.height));
  const gap = Math.min(40, Math.max(6, short * 0.03));
  const some = (slot: keyof CardWords) => cards.some((card) => card[slot]);
  const words =
    2.3 +
    (some("badge") ? 1.3 : 0) +
    (some("title") ? 1.7 : 0) +
    (some("subtitle") ? 1.5 : 0) +
    (some("body") ? 2.9 : 0) +
    (some("metadata") ? 1.5 : 0);
  const height = pictures ? words / (1 - PICTURE_SHARE) : words;
  const minimum = Math.max(scrolls ? TOUCH_PX : LEGIBLE_PX, short * 0.018);
  const tall = planTiles(
    cards.length,
    area,
    { width: CARD_WIDTH, height },
    { gap, minimum },
  );
  const beside = pictures
    ? planTiles(
        cards.length,
        area,
        { width: CARD_WIDTH / 0.62, height: words },
        { gap, minimum },
      )
    : tall;
  // Pictures look best on top, so the other form has to be clearly larger.
  const wide =
    beside.shown > tall.shown ||
    (beside.shown === tall.shown && beside.unit > tall.unit * 1.25);
  const { columns, shown, unit } = wide ? beside : tall;
  if (scrolls && shown < cards.length) {
    const across = Math.max(
      1,
      Math.floor((area.width + gap) / (minimum * CARD_WIDTH + gap)),
    );
    const type = Math.min(
      minimum * 1.3,
      (area.width - gap * (across - 1)) / across / CARD_WIDTH,
    );
    return {
      columns: across,
      shown: cards.length,
      unit: type,
      gap,
      row: type * height,
      wide: false,
      scrolls: true,
    };
  }
  return {
    columns,
    shown,
    // The estimate is for long text. Short text can be larger, and the fit
    // takes back what does not have room.
    unit: Math.min(unit * 1.4, Math.max(LEGIBLE_PX, short * 0.085)),
    gap,
    row: 0,
    wide,
    scrolls: false,
  };
}
