/**
 * Status V2: one visual purpose for any prepared object Data Document.
 *
 * Field mapping is explicit and source-neutral. Effective and expiry times
 * are evaluated against WidgetContext.clock; the component never fetches,
 * polls, or branches on a Data Source provider.
 */
import { css, html, nothing, type TemplateResult } from "lit";
import {
  empty,
  failure,
  parseHexColor,
  ready,
  type ConfigResult,
  type WidgetField,
  type WidgetResources,
  type WidgetResolution,
  type WidgetValue,
} from "@tilecast/widget-sdk";
import {
  badge,
  boundText,
  cssProps,
  emptyState,
  firstObjectValues,
  formatWidgetValue,
  localDayKey,
  TilecastWidgetElement,
  ClockController,
  fieldRef,
  FitController,
  optionalBoolean,
  type Tone,
} from "@tilecast/widget-kit";

/**
 * Status is authored as a panel only (the manifest and the Server accept
 * nothing else); a horizontal strip is the Alert Banner Widget. "banner" stays
 * here for playback only: a Player may still hold a cached manifest whose
 * component configuration was compiled before banner-mode Status Widgets
 * moved to Alert Banner, and it must keep rendering. It is not an authoring
 * path.
 */
export const STATUS_STYLES = ["panel", "banner"] as const;
export type StatusStyle = (typeof STATUS_STYLES)[number];
export const STATUS_SPEEDS = ["slow", "normal", "fast"] as const;
export type StatusSpeed = (typeof STATUS_SPEEDS)[number];

export interface StatusConfig {
  readonly dataSourceId: string;
  readonly style: StatusStyle;
  readonly heading: string;
  readonly statusField: string;
  readonly messageField: string;
  readonly severityField: string;
  readonly updatedAtField: string;
  readonly effectiveAtField: string;
  readonly expiresAtField: string;
  readonly showSeverity: boolean;
  readonly showUpdatedTime: boolean;
  readonly speed: StatusSpeed;
  readonly emptyText: string;
  readonly background: string | null;
  readonly foreground: string | null;
  readonly accent: string | null;
}

export interface StatusData {
  readonly values: Readonly<Record<string, WidgetValue>>;
  readonly fields: Readonly<Record<string, WidgetField>>;
}

export function parseStatusConfig(value: unknown): ConfigResult<StatusConfig> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, problem: "configuration must be an object" };
  }
  const raw = value as Record<string, unknown>;
  const dataSourceId = fieldRef(raw["dataSourceId"]);
  if (dataSourceId === null || dataSourceId.length > 200) {
    return { ok: false, problem: "dataSourceId must be a Data Source id" };
  }
  const fields = {
    statusField: fieldRef(raw["statusField"]),
    messageField: fieldRef(raw["messageField"]),
    severityField: fieldRef(raw["severityField"]),
    updatedAtField: fieldRef(raw["updatedAtField"]),
    effectiveAtField: fieldRef(raw["effectiveAtField"]),
    expiresAtField: fieldRef(raw["expiresAtField"]),
  };
  if (Object.values(fields).some((field) => field === null)) {
    return { ok: false, problem: "mapped fields must be field names" };
  }
  const style = raw["style"] ?? "panel";
  if (!STATUS_STYLES.includes(style as StatusStyle)) {
    return { ok: false, problem: "style must be panel or banner" };
  }
  const speed = raw["speed"] ?? "normal";
  if (!STATUS_SPEEDS.includes(speed as StatusSpeed)) {
    return { ok: false, problem: "speed must be slow, normal, or fast" };
  }
  const showSeverity = optionalBoolean(raw["showSeverity"], true);
  const showUpdatedTime = optionalBoolean(raw["showUpdatedTime"], false);
  if (showSeverity === null || showUpdatedTime === null) {
    return { ok: false, problem: "visibility options must be booleans" };
  }
  return {
    ok: true,
    config: {
      dataSourceId,
      style: style as StatusStyle,
      heading: boundText(raw["heading"] ?? "", 120),
      statusField: fields.statusField as string,
      messageField: fields.messageField as string,
      severityField: fields.severityField as string,
      updatedAtField: fields.updatedAtField as string,
      effectiveAtField: fields.effectiveAtField as string,
      expiresAtField: fields.expiresAtField as string,
      showSeverity,
      showUpdatedTime,
      speed: speed as StatusSpeed,
      emptyText: boundText(raw["emptyText"] ?? "Status is unavailable", 200),
      background: parseHexColor(raw["background"]),
      foreground: parseHexColor(raw["foreground"]),
      accent: parseHexColor(raw["accent"]),
    },
  };
}

export function resolveStatusData(
  config: StatusConfig,
  resources: WidgetResources,
): WidgetResolution<StatusData> {
  if (config.dataSourceId === "") return empty("no_source");
  const document = resources.dataDocument(config.dataSourceId);
  if (!document) return empty("no_source");
  const object = firstObjectValues(document);
  if (!object) return failure("incompatible_source");
  if (Object.keys(object.values).length === 0) return empty("no_values");
  return ready(object);
}

/** Return the first instant in a local calendar date, even if midnight shifts. */
function localDateBoundary(value: string, timeZone: string): number | null {
  const utcMidnight = Date.parse(`${value}T00:00:00Z`);
  if (
    !Number.isFinite(utcMidnight) ||
    new Date(utcMidnight).toISOString().slice(0, 10) !== value
  ) {
    return null;
  }
  let before = utcMidnight - 36 * 60 * 60 * 1000;
  let after = utcMidnight + 36 * 60 * 60 * 1000;
  if (
    localDayKey(before, timeZone) >= value ||
    localDayKey(after, timeZone) < value
  ) {
    return null;
  }
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (localDayKey(middle, timeZone) >= value) after = middle;
    else before = middle;
  }
  return after;
}

function dateInstant(
  value: string,
  timeZone: string,
  throughEndOfDay: boolean,
): number | null {
  const start = Date.parse(`${value}T00:00:00Z`);
  if (
    !Number.isFinite(start) ||
    new Date(start).toISOString().slice(0, 10) !== value
  ) {
    return null;
  }
  const boundary = throughEndOfDay
    ? new Date(start + 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
    : value;
  return localDateBoundary(boundary, timeZone);
}

/** Read a datetime instant or a date at midnight in the screen time zone. */
export function statusInstant(
  value: WidgetValue | null | undefined,
  timeZone: string = "UTC",
): number | null {
  if (!value) return null;
  const raw =
    typeof value.datetime === "string"
      ? value.datetime
      : typeof value.date === "string"
        ? value.date
        : null;
  if (raw === null) return null;
  if (typeof value.datetime === "string") {
    const instant = Date.parse(value.datetime);
    return Number.isFinite(instant) ? instant : null;
  }
  return dateInstant(raw, timeZone, false);
}

/** A date-only expiration remains active through that local calendar day. */
function statusExpiryInstant(
  value: WidgetValue | null | undefined,
  timeZone: string,
): number | null {
  if (typeof value?.date === "string") {
    return dateInstant(value.date, timeZone, true);
  }
  return statusInstant(value, timeZone);
}

export function statusActive(
  config: StatusConfig,
  data: StatusData,
  nowMs: number,
  timeZone: string = "UTC",
): { active: true } | { active: false; reason: "not_yet_active" | "expired" } {
  const effectiveAt =
    config.effectiveAtField === ""
      ? null
      : statusInstant(data.values[config.effectiveAtField], timeZone);
  const expiresAt =
    config.expiresAtField === ""
      ? null
      : statusExpiryInstant(data.values[config.expiresAtField], timeZone);
  if (effectiveAt !== null && nowMs < effectiveAt) {
    return { active: false, reason: "not_yet_active" };
  }
  if (expiresAt !== null && nowMs >= expiresAt) {
    return { active: false, reason: "expired" };
  }
  return { active: true };
}

/** Bounded semantic normalization; unfamiliar values stay neutral. */
export function severityTone(value: string): Tone {
  switch (value.trim().toLowerCase()) {
    case "normal":
      return "positive";
    case "minor":
    case "notice":
    case "informational":
      return "accent";
    case "moderate":
    case "warning":
      return "warning";
    case "severe":
    case "extreme":
    case "critical":
      return "critical";
    default:
      return "neutral";
  }
}

export class TilecastStatusWidget extends TilecastWidgetElement<
  StatusConfig,
  StatusData
> {
  static override styles = [
    ...(TilecastWidgetElement.styles as never[]),
    css`
      .status-panel,
      .status-banner {
        position: absolute;
        inset: 0;
        overflow: hidden;
      }
      .status-panel {
        inset: var(--tc-gutter);
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: 0.8em;
        font-size: max(
          11px,
          calc(var(--tc-fit, 1) * clamp(13px, min(6.6cqh, 4.6cqw), 130px))
        );
      }
      .panel-top {
        flex: none;
        display: flex;
        align-items: center;
        gap: 1em;
        min-width: 0;
      }
      .heading {
        min-width: 0;
        overflow: hidden;
        color: var(--tc-color-fg-muted);
        font-weight: 650;
        letter-spacing: -0.012em;
        line-height: 1.25;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .panel-top .tc-badge {
        flex: none;
        margin-left: auto;
        padding: 0.4em 0.85em;
        font-size: 0.8em;
        letter-spacing: 0;
      }
      .panel-top .tc-badge:first-child {
        margin-left: 0;
      }
      .panel-main {
        margin-block: auto;
        min-width: 0;
      }
      .banner-meta {
        display: flex;
        align-items: center;
        gap: min(2cqw, 2cqh);
        min-width: 0;
      }
      .banner-meta {
        flex: 0 0 auto;
      }
      .status-value {
        min-width: 0;
        color: var(--tc-color-fg);
        /* A short status is as large as the width allows. */
        font-size: clamp(3em, calc(84cqw / (var(--glyphs) * 0.6)), 6.6em);
        font-weight: 750;
        letter-spacing: -0.045em;
        line-height: 1.02;
        overflow-wrap: anywhere;
      }
      .message {
        max-width: 32em;
        color: var(--tc-color-fg-muted);
        font-size: 1.3em;
        font-weight: 450;
        line-height: 1.35;
        overflow: hidden;
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 5;
        overflow-wrap: anywhere;
      }
      .status-value + .message {
        margin-top: 0.42em;
      }
      .updated {
        flex: none;
        color: var(--tc-color-fg-subtle);
        font-size: 0.72em;
        font-weight: 500;
        font-variant-numeric: tabular-nums;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .status-banner {
        display: flex;
        align-items: center;
        gap: clamp(8px, 1.2cqw, 24px);
        padding: min(2cqh, 2cqw) var(--tc-gutter);
      }
      .banner-status {
        flex: 0 1 auto;
        min-width: 0;
        max-width: 28cqw;
        color: var(--tc-color-fg);
        font-size: clamp(13px, min(8cqh, 5cqw), 76px);
        font-weight: 700;
        line-height: 1.1;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .message-viewport {
        flex: 1 1 0;
        min-width: 0;
        overflow: hidden;
      }
      .message-track {
        display: flex;
        width: max-content;
        animation: status-marquee 30s linear infinite;
      }
      .message-track[data-speed="slow"] {
        animation-duration: 45s;
      }
      .message-track[data-speed="fast"] {
        animation-duration: 18s;
      }
      .message-copy {
        display: block;
        flex: none;
        min-width: 100cqw;
        padding-right: 5cqw;
        color: var(--tc-color-fg);
        font-size: clamp(14px, min(9cqh, 6cqw), 86px);
        font-weight: 550;
        line-height: 1.15;
        white-space: nowrap;
      }
      @keyframes status-marquee {
        to {
          transform: translateX(-50%);
        }
      }
      :host([data-reduced-motion]) .message-track {
        width: 100%;
        animation: none;
      }
      :host([data-reduced-motion]) .message-copy {
        min-width: 0;
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      :host([data-reduced-motion]) .message-copy[aria-hidden="true"] {
        display: none;
      }
      @container tc-widget (aspect-ratio < 0.75) {
        .status-panel {
          font-size: max(
            11px,
            calc(var(--tc-fit, 1) * clamp(13px, min(5cqh, 6.4cqw), 130px))
          );
        }
        .message {
          -webkit-line-clamp: 6;
        }
        .status-banner {
          flex-wrap: wrap;
          align-content: center;
          gap: 1cqh 2cqw;
        }
        .banner-status {
          max-width: 100%;
        }
        .message-viewport {
          flex-basis: 100%;
        }
      }
      @container tc-widget (max-height: 150px) or (max-width: 200px) {
        .heading,
        .updated,
        .panel-top {
          display: none;
        }
        .message {
          -webkit-line-clamp: 2;
        }
        .status-banner {
          gap: 1.5cqw;
        }
        .banner-status {
          max-width: 30cqw;
          font-size: clamp(11px, 7cqh, 28px);
        }
        .message-copy {
          font-size: clamp(11px, 7cqh, 28px);
        }
      }
    `,
  ];

  private readonly ticks = new ClockController(this, {
    granularity: () => "minute",
    nextBoundary: (now) => this.nextStatusBoundary(now),
  });

  private readonly fit = new FitController(this, {
    target: () => this.renderRoot.querySelector<HTMLElement>(".status-panel"),
    minimum: 0.35,
    text: ".status-value, .message",
    textMinimum: 0.6,
  });

  protected override themeOverrides(config: StatusConfig) {
    return {
      background: config.background,
      foreground: config.foreground,
      accent: config.accent,
    };
  }

  protected override presentationState() {
    if (this.empty !== null || !this.config || !this.data) {
      return super.presentationState();
    }
    const state = statusActive(
      this.config,
      this.data,
      this.context.clock.now(),
      this.context.timeZone,
    );
    return state.active
      ? { state: "ready" as const }
      : { state: "empty" as const, reason: state.reason };
  }

  protected override renderEmpty(reason: string): TemplateResult {
    const title = this.config?.emptyText || "Status is unavailable";
    return this.config ? emptyState({ title }) : super.renderEmpty(reason);
  }

  protected override renderContent(data: StatusData | null): TemplateResult {
    if (!data) return html``;
    const state = statusActive(
      this.config,
      data,
      this.context.clock.now(),
      this.context.timeZone,
    );
    if (!state.active)
      return emptyState({
        title: this.config.emptyText || "Status is unavailable",
      });
    const status = this.text(data, this.config.statusField, 240);
    const message = this.text(data, this.config.messageField, 1600);
    const severity = this.text(data, this.config.severityField, 80);
    const updated = this.config.showUpdatedTime
      ? this.text(data, this.config.updatedAtField, 120)
      : "";
    if (this.config.style === "banner") {
      const bannerText = message || status;
      const bannerStatus =
        message &&
        status &&
        (!severity ||
          status.toLocaleLowerCase() !== severity.toLocaleLowerCase())
          ? status
          : "";
      return html`<div class="status-banner" data-style="banner">
        ${
          this.config.showSeverity && severity
            ? html`<span class="banner-meta"
                >${badge(severity, severityTone(severity))}</span
              >`
            : nothing
        }
        ${
          bannerStatus
            ? html`<span class="banner-status">${bannerStatus}</span>`
            : nothing
        }
        <div class="message-viewport">
          ${
            bannerText
              ? html`<div class="message-track" data-speed=${this.config.speed}>
                  <span class="message-copy">${bannerText}</span>
                  <span class="message-copy" aria-hidden="true"
                    >${bannerText}</span
                  >
                </div>`
              : nothing
          }
        </div>
      </div>`;
    }
    return html`<div class="status-panel" data-style="panel">
      ${
        this.config.heading || (this.config.showSeverity && severity)
          ? html`<div class="panel-top">
              ${
                this.config.heading
                  ? html`<div class="heading">${this.config.heading}</div>`
                  : nothing
              }
              ${
                this.config.showSeverity && severity
                  ? badge(severity, severityTone(severity))
                  : nothing
              }
            </div>`
          : nothing
      }
      <div class="panel-main">
        ${status ? html`<div class="status-value" style=${cssProps({ "--glyphs": `${Math.max(3, [...status].length)}` })}>${status}</div>` : nothing}
        ${message ? html`<div class="message">${message}</div>` : nothing}
      </div>
      ${updated ? html`<div class="updated">${updated}</div>` : nothing}
    </div>`;
  }

  private text(data: StatusData, key: string, maximum: number): string {
    if (key === "") return "";
    return boundText(
      formatWidgetValue(data.values[key], data.fields[key], {
        locale: this.context.locale,
        timeZone: this.context.timeZone,
      }),
      maximum,
    );
  }

  private nextStatusBoundary(now: number): number | null {
    if (!this.config || !this.data) return null;
    const times = [
      this.config.effectiveAtField === ""
        ? null
        : statusInstant(
            this.data.values[this.config.effectiveAtField],
            this.context.timeZone,
          ),
      this.config.expiresAtField === ""
        ? null
        : statusExpiryInstant(
            this.data.values[this.config.expiresAtField],
            this.context.timeZone,
          ),
    ].filter((value): value is number => value !== null && value > now);
    return times.length ? Math.min(...times) : null;
  }
}
