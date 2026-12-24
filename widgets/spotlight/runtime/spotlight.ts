/**
 * Spotlight V2: one featured record as the hero of the Widget.
 *
 * The author picks a records source and maps semantic slots onto its
 * fields: title, subtitle, body, badge, and metadata. The first usable
 * prepared record is shown; Spotlight never sorts, aggregates, or queries.
 * Managed artwork arrives only through the presentation's media grant, and
 * ready is reported after the image decodes, following Image Notice.
 *
 * Wide space sets artwork beside the copy and portrait stacks them. The
 * copy starts as large as the design allows and shrinks until all of it
 * fits; strips and small zones drop the body before the title.
 */
import {
  css,
  html,
  nothing,
  type PropertyValues,
  type TemplateResult,
} from "lit";
import {
  announceEmpty,
  announceError,
  announceReady,
  empty,
  failure,
  firstRecordsDataset,
  parseHexColor,
  ready,
  widgetInputRevision,
  type ConfigResult,
  type WidgetField,
  type WidgetResources,
  type WidgetResolution,
  type WidgetValue,
} from "@tilecast/widget-sdk";
import {
  authorColors,
  badge,
  boundText,
  fieldRef,
  FitController,
  formatWidgetValue,
  TilecastWidgetElement,
  emptyState,
} from "@tilecast/widget-kit";

const IDENTIFIER = /^[A-Za-z0-9-]{0,64}$/;

function assetRef(value: unknown): string | null {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || !IDENTIFIER.test(value)) return null;
  return value;
}

export interface SpotlightConfig {
  readonly dataSourceId: string;
  readonly titleField: string;
  readonly subtitleField: string;
  readonly bodyField: string;
  readonly badgeField: string;
  readonly metadataField: string;
  readonly assetId: string;
  readonly variantId: string;
  readonly emptyText: string;
  readonly background: string | null;
  readonly foreground: string | null;
}

export interface SpotlightData {
  readonly values: Readonly<Record<string, WidgetValue>>;
  readonly fields: Readonly<Record<string, WidgetField>>;
  /** The host-authorized artwork URI, or null. */
  readonly src: string | null;
}

export function parseSpotlightConfig(
  value: unknown,
): ConfigResult<SpotlightConfig> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, problem: "configuration must be an object" };
  }
  const raw = value as Record<string, unknown>;
  const source = fieldRef(raw["dataSourceId"]);
  if (source === null || source.length > 200) {
    return { ok: false, problem: "dataSourceId must be a Data Source id" };
  }
  const titleField = fieldRef(raw["titleField"]);
  const subtitleField = fieldRef(raw["subtitleField"]);
  const bodyField = fieldRef(raw["bodyField"]);
  const badgeField = fieldRef(raw["badgeField"]);
  const metadataField = fieldRef(raw["metadataField"]);
  if (
    titleField === null ||
    subtitleField === null ||
    bodyField === null ||
    badgeField === null ||
    metadataField === null
  ) {
    return { ok: false, problem: "mapped fields must be field names" };
  }
  const image = (raw["image"] ?? {}) as Record<string, unknown>;
  const assetId = assetRef(image["assetId"]);
  const variantId = assetRef(image["variantId"]);
  if (assetId === null || variantId === null) {
    return { ok: false, problem: "image must name a media variant" };
  }
  const emptyText = boundText(raw["emptyText"] ?? "", 200);
  return {
    ok: true,
    config: {
      dataSourceId: source,
      titleField,
      subtitleField,
      bodyField,
      badgeField,
      metadataField,
      assetId,
      variantId,
      emptyText,
      // Author colors are optional; an invalid one is ignored, not fatal.
      background: parseHexColor(raw["background"]),
      foreground: parseHexColor(raw["foreground"]),
    },
  };
}

/** Whether a raw value can render as a non-blank title. */
function hasDisplayValue(value: WidgetValue | null | undefined): boolean {
  if (!value) return false;
  if (typeof value.text === "string") return value.text.trim() !== "";
  if (typeof value.url === "string") return value.url.trim() !== "";
  return (
    typeof value.number === "number" ||
    typeof value.integer === "number" ||
    typeof value.boolean === "boolean" ||
    typeof value.date === "string" ||
    typeof value.datetime === "string" ||
    typeof value.durationSeconds === "number" ||
    typeof value.assetId === "string"
  );
}

export function resolveSpotlightData(
  config: SpotlightConfig,
  resources: WidgetResources,
): WidgetResolution<SpotlightData> {
  if (config.dataSourceId === "") return empty("no_source");
  const document = resources.dataDocument(config.dataSourceId);
  if (!document) return empty("no_source");
  const dataset = firstRecordsDataset(document);
  if (!dataset) return failure("incompatible_source");
  const records = dataset.records ?? [];
  if (records.length === 0) return empty("no_records");
  // The first record with a usable title: a leading record without one
  // must not blank the Widget when a later record has one. Spotlight is
  // still not a query engine: no sorting or filtering beyond this.
  const featured =
    config.titleField !== ""
      ? (records.find((record) =>
          hasDisplayValue(record.values[config.titleField]),
        ) ?? records[0]!)
      : records[0]!;
  const values = featured.values;
  const fields: Record<string, WidgetField> = {};
  for (const field of dataset.fields ?? []) fields[field.key] = field;
  if (config.assetId === "") return ready({ values, fields, src: null });
  // Managed artwork arrives only through the media grant; without one the
  // Widget waits instead of fetching a record URL or showing a broken frame.
  const src = resources.media(config.assetId, config.variantId);
  return src ? ready({ values, fields, src }) : empty("image_unavailable");
}

export class TilecastSpotlightWidget extends TilecastWidgetElement<
  SpotlightConfig,
  SpotlightData
> {
  static override styles = [
    ...(TilecastWidgetElement.styles as never[]),
    css`
      .spotlight {
        position: absolute;
        inset: 0;
        display: flex;
        min-height: 0;
        min-width: 0;
      }
      .spotlight-art {
        flex: none;
        width: 46cqw;
        height: 100%;
        object-fit: cover;
        background: var(--tc-color-surface);
      }
      .spotlight-copy {
        flex: 1 1 0;
        min-width: 0;
        min-height: 0;
        display: flex;
        margin: calc(var(--tc-gutter) * 1.25);
        font-size: max(
          11px,
          calc(var(--tc-fit, 1) * clamp(14px, min(7.4cqh, 4.3cqw), 150px))
        );
      }
      .spotlight-text {
        width: 100%;
        margin: auto 0;
        display: flex;
        flex-direction: column;
        gap: 0.55em;
      }
      .spotlight-art + .spotlight-copy {
        font-size: max(
          11px,
          calc(var(--tc-fit, 1) * clamp(14px, min(5.6cqh, 3cqw), 120px))
        );
      }
      .spotlight-badge-row {
        display: flex;
        flex-wrap: wrap;
        gap: 0.4em 0.9em;
        align-items: center;
        min-width: 0;
      }
      .spotlight-badge-row .tc-badge {
        padding: 0.42em 0.8em;
        border-radius: 0.4em;
        background: var(--tc-color-accent);
        color: var(--tc-color-on-accent);
        font-size: 0.72em;
        letter-spacing: 0;
      }
      .spotlight-meta {
        font-size: 0.86em;
        font-weight: 550;
        color: var(--tc-color-fg-muted);
      }
      .spotlight-title {
        font-size: 2.9em;
        font-weight: 700;
        letter-spacing: -0.035em;
        line-height: 1.02;
        overflow-wrap: anywhere;
        text-wrap: balance;
      }
      .spotlight-subtitle {
        font-size: 1.24em;
        font-weight: 600;
        letter-spacing: -0.012em;
        line-height: 1.22;
      }
      .spotlight-body {
        max-width: 34em;
        line-height: 1.42;
        color: var(--tc-color-fg-muted);
      }

      /* Tall: the picture on top. */
      @container tc-widget (max-aspect-ratio: 1/1) {
        .spotlight {
          flex-direction: column;
        }
        .spotlight-art {
          width: 100%;
          height: 50cqh;
        }
        .spotlight-copy,
        .spotlight-art + .spotlight-copy {
          font-size: max(
            11px,
            calc(var(--tc-fit, 1) * clamp(14px, min(4.4cqh, 5.6cqw), 130px))
          );
        }
        .spotlight-art + .spotlight-copy > .spotlight-text {
          margin: 0;
        }
      }
      /* Wide strip: a line of copy, with a small picture. */
      @container tc-widget (min-aspect-ratio: 3/1) {
        .spotlight-art {
          width: min(150cqh, 30cqw);
        }
        .spotlight-copy,
        .spotlight-art + .spotlight-copy {
          margin-block: calc(var(--tc-gutter) * 0.8);
          font-size: max(
            10px,
            calc(var(--tc-fit, 1) * clamp(12px, 15cqh, 90px))
          );
        }
        .spotlight-title {
          font-size: 2.2em;
        }
        .spotlight-text {
          gap: 0.35em;
        }
      }
      @container tc-widget (max-height: 170px) {
        .spotlight-body {
          display: none;
        }
      }
      @container tc-widget (max-width: 240px) {
        .spotlight-art,
        .spotlight-body,
        .spotlight-meta {
          display: none;
        }
      }
    `,
  ];

  private readonly fit = new FitController(this, {
    target: () => this.renderRoot.querySelector<HTMLElement>(".spotlight-copy"),
    minimum: 0.35,
  });
  private decoding = 0;

  protected override themeOverrides(config: SpotlightConfig) {
    return authorColors(config);
  }

  protected override renderEmpty(reason: string): TemplateResult {
    if (this.config?.emptyText) {
      return emptyState({ title: this.config.emptyText });
    }
    return super.renderEmpty(reason);
  }

  protected override renderContent(data: SpotlightData | null): TemplateResult {
    if (!data || !this.config) return html``;
    const locale = this.context.locale;
    const timeZone = this.context.timeZone;
    const slot = (key: string) =>
      key
        ? formatWidgetValue(data.values[key], data.fields[key], {
            locale,
            timeZone,
          }).trim()
        : "";
    const title = slot(this.config.titleField);
    const subtitle = slot(this.config.subtitleField);
    const body = slot(this.config.bodyField);
    const badgeText = slot(this.config.badgeField);
    const metadata = slot(this.config.metadataField);
    return html`<div class="spotlight">
      ${
        data.src
          ? html`<img class="spotlight-art" src=${data.src} alt="" />`
          : nothing
      }
      <div class="spotlight-copy">
        <div class="spotlight-text">
          ${
            badgeText || metadata
              ? html`<div class="spotlight-badge-row">
                  ${badgeText ? badge(badgeText) : nothing}
                  ${
                    metadata
                      ? html`<span class="spotlight-meta">${metadata}</span>`
                      : nothing
                  }
                </div>`
              : nothing
          }
          <div class="spotlight-title">${title}</div>
          ${
            subtitle
              ? html`<div class="spotlight-subtitle">${subtitle}</div>`
              : nothing
          }
          ${body ? html`<div class="spotlight-body">${body}</div>` : nothing}
        </div>
      </div>
    </div>`;
  }

  protected override updated(changed: PropertyValues): void {
    // Like Image Notice, ready waits for artwork to decode: the base
    // class would announce on first render, before the image exists.
    if (!["config", "data", "empty", "context"].some((key) => changed.has(key)))
      return;
    if (this.empty !== null) {
      announceEmpty(this, this.empty);
      return;
    }
    const image =
      this.renderRoot.querySelector<HTMLImageElement>(".spotlight-art");
    // Without artwork the copy is complete as rendered.
    if (!image || typeof image.decode !== "function") {
      announceReady(this);
      return;
    }
    const attempt = ++this.decoding;
    const revision = widgetInputRevision(this);
    image.decode().then(
      () => {
        if (attempt === this.decoding) announceReady(this, revision);
      },
      () => {
        if (attempt === this.decoding)
          announceError(this, "image_unavailable", revision);
      },
    );
  }
}
