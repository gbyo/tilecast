/**
 * Now Serving: the number called now, the counter to go to, and the calls
 * before it.
 *
 * The Now Serving plugin publishes the calls of a queue as an ordinary feed
 * Data Source. A call fills the screen with the accent color for a moment,
 * decided only from its time and the corrected Widget clock, so a Widget
 * that mounts again shows the same thing.
 */
import { css, html, nothing, type TemplateResult } from "lit";
import {
  empty,
  failure,
  firstRecordsDataset,
  parseHexColor,
  ready,
  type ConfigResult,
  type WidgetResolution,
  type WidgetResources,
} from "@tilecast/widget-sdk";
import {
  boundText,
  ClockController,
  cssProps,
  emptyState,
  MotionController,
  optionalBoolean,
  TilecastWidgetElement,
} from "@tilecast/widget-kit";

/** How long a call stands out. It includes the seconds a Player needs. */
export const FRESH_MS = 15_000;
/** The most rows of earlier calls. */
export const MAX_RECENT = 6;
/** The most counters one screen shows. The latest calls win. */
export const MAX_COUNTERS = 12;

export const VIEWS = ["latest", "counters"] as const;
export type NowServingView = (typeof VIEWS)[number];

export interface NowServingConfig {
  readonly dataSourceId: string;
  readonly ticketField: string;
  readonly counterField: string;
  readonly timeField: string;
  readonly view: NowServingView;
  readonly heading: string;
  readonly showRecent: boolean;
  readonly recentLabel: string;
  readonly waitingText: string;
  readonly background: string | null;
  readonly foreground: string | null;
  readonly accent: string | null;
}

export interface CalledNumber {
  readonly id: string;
  readonly ticket: string;
  readonly counter: string;
  readonly atMs: number;
}

export interface NowServingData {
  /** The newest call first. */
  readonly calls: readonly CalledNumber[];
}

const text = (value: unknown, fallback: string, maximum: number): string =>
  typeof value === "string" ? boundText(value, maximum) : fallback;

export function parseNowServingConfig(
  value: unknown,
): ConfigResult<NowServingConfig> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, problem: "configuration must be an object" };
  }
  const raw = value as Record<string, unknown>;
  const view = raw["view"] ?? "latest";
  if (!VIEWS.includes(view as never)) {
    return { ok: false, problem: "view is not a known view" };
  }
  const showRecent = optionalBoolean(raw["showRecent"], true);
  if (showRecent === null) {
    return { ok: false, problem: "showRecent must be a boolean" };
  }
  return {
    ok: true,
    config: {
      dataSourceId: text(raw["dataSourceId"], "", 80),
      ticketField: text(raw["ticketField"], "", 80) || "ticket",
      counterField: text(raw["counterField"], "", 80),
      timeField: text(raw["timeField"], "", 80) || "calledAt",
      view: view as NowServingView,
      heading: text(raw["heading"], "Now serving", 60),
      showRecent,
      recentLabel: text(raw["recentLabel"], "Called before", 40),
      waitingText: text(raw["waitingText"], "Please take a number", 80),
      background: parseHexColor(raw["background"]),
      foreground: parseHexColor(raw["foreground"]),
      accent: parseHexColor(raw["accent"]),
    },
  };
}

export function resolveNowServingData(
  config: NowServingConfig,
  resources: WidgetResources,
): WidgetResolution<NowServingData> {
  if (config.dataSourceId === "") return empty("no_source");
  const document = resources.dataDocument(config.dataSourceId);
  if (!document) return empty("no_source");
  const dataset = firstRecordsDataset(document);
  if (!dataset) return failure("incompatible_source");
  const calls: CalledNumber[] = [];
  for (const record of dataset.records ?? []) {
    const ticket = boundText(record.values[config.ticketField]?.text ?? "", 20);
    const at = record.values[config.timeField]?.datetime;
    const atMs = typeof at === "string" ? Date.parse(at) : Number.NaN;
    if (!ticket || !Number.isFinite(atMs)) continue;
    calls.push({
      id: record.id,
      ticket,
      counter: boundText(record.values[config.counterField]?.text ?? "", 40),
      atMs,
    });
  }
  // The sort is stable, so two calls in one second keep the feed's order.
  calls.sort((a, b) => b.atMs - a.atMs);
  return ready({ calls });
}

/** The latest call of each counter, in the order people read the names. */
export function byCounter(
  calls: readonly CalledNumber[],
  locale: string,
): readonly CalledNumber[] {
  const latest = new Map<string, CalledNumber>();
  for (const call of calls)
    if (!latest.has(call.counter)) latest.set(call.counter, call);
  return [...latest.values()]
    .slice(0, MAX_COUNTERS)
    .sort((a, b) =>
      a.counter.localeCompare(b.counter, locale, { numeric: true }),
    );
}

export const isFresh = (call: CalledNumber | undefined, nowMs: number) =>
  call !== undefined && nowMs < call.atMs + FRESH_MS;

export class TilecastNowServingWidget extends TilecastWidgetElement<
  NowServingConfig,
  NowServingData
> {
  static override styles = [
    ...(TilecastWidgetElement.styles as never[]),
    css`
      .serving {
        position: absolute;
        inset: 0;
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        grid-template-rows: minmax(0, 1fr);
      }
      .now {
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        min-width: 0;
        min-height: 0;
        padding: var(--tc-gutter);
        /* The size of the box the number is fitted to. */
        --box-w: 88cqw;
        --box-h: 46cqh;
      }
      .heading {
        font-size: clamp(14px, min(8.5cqmin, 6cqw), 180px);
        font-weight: var(--tc-weight-strong);
        line-height: var(--tc-leading-snug);
      }
      .ticket {
        font-size: clamp(
          28px,
          min(var(--box-h), calc(var(--box-w) / (var(--chars, 3) * 0.64))),
          900px
        );
        font-weight: 700;
        letter-spacing: -0.045em;
        line-height: 0.92;
        white-space: nowrap;
      }
      .counter {
        font-size: clamp(16px, min(12cqmin, 7cqw), 260px);
        font-weight: var(--tc-weight-strong);
        letter-spacing: -0.02em;
        line-height: 1.1;
        color: var(--tc-color-accent);
      }
      .waiting {
        font-size: clamp(20px, min(14cqmin, 9cqw), 300px);
        font-weight: var(--tc-weight-strong);
        letter-spacing: -0.03em;
        line-height: 1.05;
        text-wrap: balance;
      }
      [data-fresh] {
        background: var(--tc-color-accent);
        color: var(--tc-color-on-accent);
      }
      [data-fresh] .counter {
        color: inherit;
      }

      .recent {
        display: none;
        flex-direction: column;
        min-width: 0;
        min-height: 0;
        padding: var(--tc-gutter);
        background: var(--tc-color-surface);
        --row: calc((100cqh - 2 * var(--tc-gutter)) / 7);
      }
      .recent h3 {
        margin: 0;
        height: var(--row);
        font-size: clamp(11px, min(calc(var(--row) * 0.36), 4.4cqmin), 72px);
        font-weight: var(--tc-weight-strong);
        color: var(--tc-color-fg-muted);
      }
      .recent ol {
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .recent li {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--tc-space-3);
        height: var(--row);
        border-top: var(--tc-stroke) solid var(--tc-color-separator);
        font-size: clamp(12px, min(calc(var(--row) * 0.46), 6.4cqmin), 120px);
        line-height: 1.1;
      }
      .recent .number {
        font-weight: var(--tc-weight-strong);
        letter-spacing: -0.02em;
      }
      .recent .where {
        min-width: 0;
        font-size: 0.8em;
        color: var(--tc-color-fg-muted);
      }

      @container tc-widget (min-aspect-ratio: 5 / 4) and (min-width: 560px) and (min-height: 260px) {
        .serving[data-recent] {
          grid-template-columns: minmax(0, 1.75fr) minmax(0, 1fr);
        }
        .serving[data-recent] .recent {
          display: flex;
        }
        .serving[data-recent] .now {
          --box-w: 54cqw;
        }
      }
      @container tc-widget (max-aspect-ratio: 4 / 5) and (min-height: 480px) {
        .now {
          --box-h: 32cqh;
        }
        .serving[data-recent] {
          grid-template-rows: minmax(0, 1.2fr) minmax(0, 1fr);
        }
        .serving[data-recent] .now {
          --box-h: 24cqh;
        }
        .serving[data-recent] .recent {
          display: flex;
          --row: calc((45cqh - 2 * var(--tc-gutter)) / 7);
        }
      }
      /* A strip: heading, number, and counter on one line. */
      @container tc-widget (min-aspect-ratio: 3 / 1) and (max-height: 299px) {
        .now {
          flex-direction: row;
          align-items: center;
          justify-content: start;
          gap: 3cqw;
          padding: 0 2.4cqw;
          --box-w: 34cqw;
          --box-h: 74cqh;
        }
        .heading,
        .counter,
        .waiting {
          font-size: clamp(14px, min(30cqh, 4cqw), 120px);
        }
        .counter {
          margin-inline-start: auto;
        }
      }

      .board {
        position: absolute;
        inset: 0;
        display: flex;
        flex-direction: column;
        padding: var(--tc-gutter);
        gap: var(--tc-space-3);
        --row: calc(
          (100cqh - 2 * var(--tc-gutter) - var(--head, 14cqmin)) /
            max(var(--rows, 3), 3)
        );
      }
      .board ol {
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .board li {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--tc-space-4);
        height: min(var(--row), 26cqmin);
        padding-inline: var(--tc-space-4);
        margin-inline: calc(var(--tc-space-4) * -1);
        border-top: var(--tc-stroke) solid var(--tc-color-separator);
        font-size: clamp(
          14px,
          min(calc(var(--row) * 0.44), 13cqmin, 8cqw),
          220px
        );
        line-height: 1.05;
      }
      .board li[data-fresh] {
        border-color: transparent;
        border-radius: var(--tc-radius-l);
      }
      .board .where {
        min-width: 0;
        font-weight: var(--tc-weight-strong);
      }
      .board .number {
        font-size: 1.35em;
        font-weight: 700;
        letter-spacing: -0.035em;
      }
      @container tc-widget (max-height: 220px) {
        .board {
          --head: 0px;
        }
        .board .heading {
          display: none;
        }
      }
    `,
  ];

  private readonly motion = new MotionController(this);
  private shown: string | null = null;

  private readonly ticks = new ClockController(this, {
    granularity: () => "minute",
    key: (now) =>
      (this.data?.calls ?? [])
        .filter((call) => isFresh(call, now))
        .map((call) => call.id)
        .join(),
    // Wake when the next highlighted call stops standing out.
    nextBoundary: (now) => {
      const ends = (this.data?.calls ?? [])
        .map((call) => call.atMs + FRESH_MS)
        .filter((end) => end > now);
      return ends.length > 0 ? Math.min(...ends) : null;
    },
  });

  protected override themeOverrides(config: NowServingConfig) {
    return {
      background: config.background,
      foreground: config.foreground,
      accent: config.accent,
    };
  }

  protected override renderEmpty(reason: string): TemplateResult {
    return emptyState({
      title: "Now Serving",
      ...(reason === "no_source" ? {} : { detail: "There is no queue." }),
    });
  }

  protected override updated(changed: Map<PropertyKey, unknown>): void {
    super.updated(changed as never);
    const latest = this.data?.calls[0];
    const key = latest ? `${latest.id}@${latest.atMs}` : "";
    // A number that arrives while the Widget is on screen comes in with a
    // short rise. The first one it draws does not.
    if (this.shown !== null && key !== "" && key !== this.shown) {
      const ticket = this.renderRoot.querySelector(".ticket");
      if (ticket) this.motion.enter(ticket);
    }
    if (this.data) this.shown = key;
  }

  private renderBoard(
    calls: readonly CalledNumber[],
    nowMs: number,
  ): TemplateResult {
    const rows = byCounter(calls, this.context.locale);
    return html`<div
      class="board"
      style=${cssProps({
        "--rows": String(rows.length),
        ...(this.config.heading ? {} : { "--head": "0px" }),
      })}
    >
      ${
        this.config.heading
          ? html`<div class="heading tc-truncate">${this.config.heading}</div>`
          : nothing
      }
      <ol>
        ${rows.map(
          (call) =>
            html`<li ?data-fresh=${isFresh(call, nowMs)}>
              <span class="where tc-truncate">${call.counter}</span>
              <span class="number tc-numeric">${call.ticket}</span>
            </li>`,
        )}
      </ol>
    </div>`;
  }

  protected override renderContent(
    data: NowServingData | null,
  ): TemplateResult {
    if (!data) return html``;
    void this.ticks;
    const nowMs = this.context.clock.now();
    const { config } = this;
    const [latest, ...before] = data.calls;
    if (latest && config.view === "counters" && latest.counter)
      return this.renderBoard(data.calls, nowMs);
    const recent = config.showRecent ? before.slice(0, MAX_RECENT) : [];
    return html`<div class="serving" ?data-recent=${recent.length > 0}>
      <section class="now" role="status" ?data-fresh=${isFresh(latest, nowMs)}>
        <div class="heading tc-truncate">${config.heading}</div>
        ${
          latest
            ? html`<div
                  class="ticket tc-numeric"
                  style=${cssProps({
                    "--chars": String(Math.max(2, latest.ticket.length)),
                  })}
                >
                  ${latest.ticket}
                </div>
                <div class="counter tc-truncate">${latest.counter}</div>`
            : html`<div class="waiting">${config.waitingText}</div>
                <div></div>`
        }
      </section>
      ${
        recent.length > 0
          ? html`<section class="recent">
              <h3 class="tc-truncate">${config.recentLabel}</h3>
              <ol>
                ${recent.map(
                  (call) =>
                    html`<li>
                      <span class="number tc-numeric">${call.ticket}</span>
                      <span class="where tc-truncate">${call.counter}</span>
                    </li>`,
                )}
              </ol>
            </section>`
          : nothing
      }
    </div>`;
  }
}
