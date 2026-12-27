/**
 * Weather V2: current conditions plus a multi-day forecast, provider-neutral.
 *
 * The Widget consumes the normalized Weather source contract (records with
 * a `kind` of `current` or `forecast` plus location, date, condition,
 * temperature, high, low, humidity, wind and precipitation fields) and
 * never knows which provider fetched them. Condition icons are
 * Tilecast-owned shapes mapped from normalized condition labels; no
 * provider icon asset is ever downloaded on the Player.
 *
 * Layout is container queries only: fullscreen landscape pairs current
 * conditions with the forecast strip, portrait stacks them, a wide strip
 * collapses to one compact line, and a small zone keeps temperature,
 * condition and high/low. An hourly forecast adds a row of hours under
 * both; on a strip it takes the space beside the current conditions.
 */
import {
  css,
  html,
  nothing,
  svg,
  type PropertyValues,
  type SVGTemplateResult,
  type TemplateResult,
} from "lit";
import {
  empty,
  failure,
  firstRecordsDataset,
  parseHexColor,
  ready,
  type ConfigResult,
  type WidgetDataDocument,
  type WidgetField,
  type WidgetRecord,
  type WidgetResources,
  type WidgetResolution,
  type WidgetValue,
} from "@tilecast/widget-sdk";
import {
  boundText,
  formatDate,
  formatNumber,
  formatTime,
  formatWidgetValue,
  TilecastWidgetElement,
  emptyState,
  toFiniteNumber,
  optionalBoolean,
  ClockController,
  FitController,
  cssProps,
  formatHour,
  parseFontId,
} from "@tilecast/widget-kit";

export interface WeatherConfig {
  readonly dataSourceId: string;
  readonly showLocation: boolean;
  readonly showCurrent: boolean;
  readonly showCondition: boolean;
  readonly showIcons: boolean;
  readonly showTemperatureDecimals: boolean;
  readonly showTemperatureUnit: boolean;
  readonly forecastDays: number;
  /** Hours in the hourly forecast; 0 leaves it out. */
  readonly hourlyCount: number;
  readonly showForecastDay: boolean;
  readonly showForecastCondition: boolean;
  readonly showForecastHighLow: boolean;
  readonly showHumidity: boolean;
  readonly showWind: boolean;
  readonly showPrecipitation: boolean;
  readonly showDetailLabels: boolean;
  /** Colored icons, or line drawings in the text color. */
  readonly iconStyle: IconStyle;
  readonly showSunTimes: boolean;
  readonly showForecastRain: boolean;
  readonly emptyText: string;
  readonly background: string | null;
  readonly foreground: string | null;
  readonly fontId: string | null;
}

export interface WeatherData {
  readonly current: Readonly<Record<string, WidgetValue>> | null;
  readonly forecast: readonly Readonly<Record<string, WidgetValue>>[];
  readonly fields: Readonly<Record<string, WidgetField>>;
  readonly total: number;
  readonly hours: readonly WeatherHour[];
  /** The time zone of the forecast location, when the source names it. */
  readonly timeZone: string | null;
}

export interface WeatherHour {
  readonly startMs: number;
  readonly condition: string;
  readonly daylight: boolean;
  readonly temperature: number;
}

export const ICON_STYLES = ["color", "line"] as const;
export type IconStyle = (typeof ICON_STYLES)[number];

export function parseWeatherConfig(
  value: unknown,
): ConfigResult<WeatherConfig> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, problem: "configuration must be an object" };
  }
  const raw = value as Record<string, unknown>;
  const source = raw["dataSourceId"];
  if (
    (source !== undefined && source !== null && typeof source !== "string") ||
    (typeof source === "string" && source.length > 200)
  ) {
    return { ok: false, problem: "dataSourceId must be a Data Source id" };
  }
  const showLocation = optionalBoolean(raw["showLocation"], true);
  const showCurrent = optionalBoolean(raw["showCurrent"], true);
  const showCondition = optionalBoolean(raw["showCondition"], true);
  const showIcons = optionalBoolean(raw["showIcons"], true);
  const showTemperatureDecimals = optionalBoolean(
    raw["showTemperatureDecimals"],
    true,
  );
  const showTemperatureUnit = optionalBoolean(raw["showTemperatureUnit"], true);
  const showForecastDay = optionalBoolean(raw["showForecastDay"], true);
  const showForecastCondition = optionalBoolean(
    raw["showForecastCondition"],
    false,
  );
  const showForecastHighLow = optionalBoolean(raw["showForecastHighLow"], true);
  const showHumidity = optionalBoolean(raw["showHumidity"], true);
  const showWind = optionalBoolean(raw["showWind"], true);
  const showPrecipitation = optionalBoolean(raw["showPrecipitation"], true);
  const showDetailLabels = optionalBoolean(raw["showDetailLabels"], false);
  // Weather saved before these options existed keeps its look.
  const showSunTimes = optionalBoolean(raw["showSunTimes"], false);
  const showForecastRain = optionalBoolean(raw["showForecastRain"], false);
  const iconStyle = raw["iconStyle"] ?? "line";
  if (!ICON_STYLES.includes(iconStyle as never)) {
    return { ok: false, problem: "iconStyle must be color or line" };
  }
  if (
    showLocation === null ||
    showCurrent === null ||
    showCondition === null ||
    showIcons === null ||
    showTemperatureDecimals === null ||
    showTemperatureUnit === null ||
    showForecastDay === null ||
    showForecastCondition === null ||
    showForecastHighLow === null ||
    showHumidity === null ||
    showWind === null ||
    showPrecipitation === null ||
    showDetailLabels === null ||
    showSunTimes === null ||
    showForecastRain === null
  ) {
    return { ok: false, problem: "display toggles must be booleans" };
  }
  const forecastDays = raw["forecastDays"] ?? 5;
  if (
    typeof forecastDays !== "number" ||
    !Number.isInteger(forecastDays) ||
    forecastDays < 0 ||
    forecastDays > 7
  ) {
    return {
      ok: false,
      problem: "forecastDays must be an integer from 0 to 7",
    };
  }
  const hourlyCount = raw["hourlyCount"] ?? 0;
  if (
    typeof hourlyCount !== "number" ||
    !Number.isInteger(hourlyCount) ||
    hourlyCount < 0 ||
    hourlyCount > 12
  ) {
    return {
      ok: false,
      problem: "hourlyCount must be an integer from 0 to 12",
    };
  }
  return {
    ok: true,
    config: {
      dataSourceId: typeof source === "string" ? source : "",
      showLocation,
      showCurrent,
      showCondition,
      showIcons,
      showTemperatureDecimals,
      showTemperatureUnit,
      forecastDays,
      hourlyCount,
      showForecastDay,
      showForecastCondition,
      showForecastHighLow,
      showHumidity,
      showWind,
      showPrecipitation,
      showDetailLabels,
      iconStyle: iconStyle as IconStyle,
      showSunTimes,
      showForecastRain,
      emptyText: boundText(raw["emptyText"] ?? "", 200),
      // Author colors are optional; an invalid one is ignored, not fatal.
      background: parseHexColor(raw["background"]),
      foreground: parseHexColor(raw["foreground"]),
      fontId: parseFontId(raw["fontId"]),
    },
  };
}

function recordText(
  values: Readonly<Record<string, WidgetValue>>,
  key: string,
): string {
  const value = values[key];
  return typeof value?.text === "string" ? value.text : "";
}

/** Read a calendar day from a date, datetime or text value. */
function recordDay(
  values: Readonly<Record<string, WidgetValue>>,
  key: string,
): string {
  const value = values[key];
  if (typeof value?.date === "string") return value.date;
  if (typeof value?.datetime === "string") return value.datetime;
  return recordText(values, key);
}

/** The source's hourly dataset, or nothing from a source without one. */
function resolveHours(document: WidgetDataDocument): WeatherHour[] {
  const dataset = document.datasets.find(
    ({ id, kind }) => id === "hourly" && kind === "time_series",
  );
  const hours: WeatherHour[] = [];
  for (const point of dataset?.points ?? []) {
    const startMs = Date.parse(point.at);
    const temperature = toFiniteNumber(point.values?.["temperature"]);
    if (Number.isNaN(startMs) || temperature === null) continue;
    hours.push({
      startMs,
      temperature,
      condition: recordText(point.values ?? {}, "condition"),
      daylight: point.values?.["daylight"]?.boolean !== false,
    });
  }
  return hours;
}

/**
 * The zone the source chose. A source saved without one reports nothing, or
 * "UTC" if it was saved before Tilecast kept the two apart. A chosen UTC is
 * "Etc/UTC".
 */
function forecastZone(document: WidgetDataDocument): string | null {
  const zone = document.datasets.find(({ id }) => id === "hourly")?.timezone;
  return zone && zone !== "UTC" ? zone : null;
}

const HOUR_MS = 3_600_000;

/** The next `count` hours, starting with the one in progress. */
export function upcomingHours(
  hours: readonly WeatherHour[],
  nowMs: number,
  count: number,
): readonly WeatherHour[] {
  return hours.filter((hour) => hour.startMs > nowMs - HOUR_MS).slice(0, count);
}

export function resolveWeatherData(
  config: WeatherConfig,
  resources: WidgetResources,
): WidgetResolution<WeatherData> {
  if (config.dataSourceId === "") return empty("no_source");
  const document = resources.dataDocument(config.dataSourceId);
  if (!document) return empty("no_source");
  const dataset = firstRecordsDataset(document);
  if (!dataset) return failure("incompatible_source");
  const records: readonly WidgetRecord[] = dataset.records ?? [];
  const current =
    records.find((record) => recordText(record.values, "kind") === "current") ??
    null;
  const forecast = records
    .filter((record) => recordText(record.values, "kind") === "forecast")
    .slice(0, config.forecastDays);
  if (!current && forecast.length === 0) return empty("no_records");
  const fields: Record<string, WidgetField> = {};
  for (const field of dataset.fields ?? []) fields[field.key] = field;
  return ready({
    current: current?.values ?? null,
    forecast: forecast.map((record) => record.values),
    fields,
    total: records.length,
    hours: config.hourlyCount > 0 ? resolveHours(document) : [],
    timeZone: forecastZone(document),
  });
}

export type ConditionKind =
  "clear" | "partly" | "cloud" | "rain" | "storm" | "snow" | "fog";

/**
 * Map a normalized condition label onto one owned icon kind. Matching is
 * by keyword because providers word the same sky differently
 * ("Partly cloudy", "Scattered clouds"); anything unrecognized falls back
 * to cloud rather than rendering a blank frame.
 */
export function conditionKind(condition: string): ConditionKind {
  const label = condition.toLowerCase();
  if (
    label.includes("thunder") ||
    label.includes("lightning") ||
    label.includes("storm")
  )
    return "storm";
  if (
    label.includes("snow") ||
    label.includes("sleet") ||
    label.includes("hail") ||
    label.includes("blizzard")
  )
    return "snow";
  if (
    label.includes("rain") ||
    label.includes("drizzle") ||
    label.includes("shower")
  )
    return "rain";
  if (
    label.includes("fog") ||
    label.includes("mist") ||
    label.includes("haze") ||
    label.includes("smoke")
  )
    return "fog";
  if (
    label.includes("clear") ||
    label.includes("fair") ||
    label.includes("sunny")
  )
    return "clear";
  if (
    label.includes("partly") ||
    label.includes("few") ||
    label.includes("scattered")
  )
    return "partly";
  return "cloud";
}

const MOON = "M19.5 14.6A7.8 7.8 0 1 1 9.4 4.5a6.2 6.2 0 0 0 10.1 10.1Z";

/** A clear or partly cloudy hour after dark shows a moon, not a sun. */
function nightIcon(kind: "clear" | "partly"): SVGTemplateResult {
  return kind === "clear"
    ? svg`<svg viewBox="0 0 24 24" aria-hidden="true"><path class="moon" d=${MOON} /></svg>`
    : svg`<svg viewBox="0 0 24 24" aria-hidden="true">
        <path class="moon" d=${MOON} transform="translate(1.2 0.4) scale(0.56)" />
        <path
          class="cloud"
          d="M7 19a4.5 4.5 0 1 1 .7-8.94A6 6 0 0 1 19.3 12.5H20a3.5 3.5 0 0 1 0 7H7Z"
          transform="translate(2.5 2.5) scale(0.86)"
        />
      </svg>`;
}

function conditionIcon(kind: ConditionKind): SVGTemplateResult {
  const cloudPath =
    "M7 19a4.5 4.5 0 1 1 .7-8.94A6 6 0 0 1 19.3 12.5H20a3.5 3.5 0 0 1 0 7H7Z";
  switch (kind) {
    case "clear":
      return svg`<svg viewBox="0 0 24 24" aria-hidden="true">
        <circle class="sun" cx="12" cy="12" r="4.4" />
        <path
          class="ray"
          d="M12 2.5v2.6M12 18.9v2.6M2.5 12h2.6M18.9 12h2.6M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M18.7 5.3l-1.8 1.8M7.1 16.9l-1.8 1.8"
         
        />
      </svg>`;
    case "partly":
      return svg`<svg viewBox="0 0 24 24" aria-hidden="true">
        <circle class="sun" cx="8.5" cy="8.5" r="3.4" />
        <path class="ray" d="M8.5 1.8v1.8M2 8.5h1.8M4 4l1.2 1.2M13 4l-1.2 1.2" />
        <path class="cloud" d=${cloudPath} transform="translate(2.5 2.5) scale(0.86)" />
      </svg>`;
    case "rain":
      return svg`<svg viewBox="0 0 24 24" aria-hidden="true">
        <path class="cloud" d=${cloudPath} transform="translate(0 -2)" />
        <path class="drop" d="M8 17.5 7 20M12.5 17.5l-1 2.5M17 17.5l-1 2.5" />
      </svg>`;
    case "storm":
      return svg`<svg viewBox="0 0 24 24" aria-hidden="true">
        <path class="cloud" d=${cloudPath} transform="translate(0 -2)" />
        <path class="bolt" d="M12.8 15.5 9.5 20.5h2.6l-1 3 4.6-6.5h-2.9l1-2.5" />
      </svg>`;
    case "snow":
      return svg`<svg viewBox="0 0 24 24" aria-hidden="true">
        <path class="cloud" d=${cloudPath} transform="translate(0 -2.5)" />
        <path
          class="flake"
          d="M8 18h.01M12 19.5h.01M16 18h.01M10 21h.01M14 21h.01"
         
          stroke-width="2.4"
        />
      </svg>`;
    case "fog":
      return svg`<svg viewBox="0 0 24 24" aria-hidden="true">
        <path class="cloud" d=${cloudPath} transform="translate(0 -4) scale(0.9)" />
        <path class="mist" d="M5 18h14M7 21h10" />
      </svg>`;
    case "cloud":
      return svg`<svg viewBox="0 0 24 24" aria-hidden="true">
        <path class="cloud" d=${cloudPath} />
      </svg>`;
  }
}

/** A half sun over the horizon, with the way it moves. */
function sunIcon(rising: boolean): SVGTemplateResult {
  return svg`<svg class="sun-mark" viewBox="0 0 24 24" aria-hidden="true">
    <path class="sun" d="M7 17.5a5 5 0 0 1 10 0" />
    <path class="ray" d="M4.6 10.1 6 11.5M19.4 10.1 18 11.5M1.8 17.5h1.6M20.6 17.5h1.6" />
    <path class="way" d=${rising ? "M12 9V3M9.4 5.6 12 3l2.6 2.6" : "M12 3v6M9.4 6.4 12 9l2.6-2.6"} />
    <path class="way" d="M5 21.5h14" />
  </svg>`;
}

const DROP_MARK = svg`<svg class="drop-mark" viewBox="0 0 24 24" aria-hidden="true">
  <path d="M12 2.8c3.6 4.3 6.2 7.7 6.2 11.2a6.2 6.2 0 0 1-12.4 0c0-3.5 2.6-6.9 6.2-11.2Z" />
</svg>`;

export class TilecastWeatherWidget extends TilecastWidgetElement<
  WeatherConfig,
  WeatherData
> {
  static override styles = [
    ...(TilecastWidgetElement.styles as never[]),
    css`
      .weather {
        /* The margin is outside this box, so the fit counts text that runs
           into the margin as too wide. */
        position: absolute;
        inset: var(--tc-gutter);
        display: flex;
        align-items: stretch;
        justify-content: center;
        gap: min(5cqw, 9cqh);
        min-height: 0;
        overflow: hidden;
      }
      .current {
        display: flex;
        align-items: center;
        gap: min(3cqw, 3cqh);
        min-width: 0;
      }
      .icon {
        flex: none;
        width: clamp(48px, min(22cqh, 16cqw), 260px);
        aspect-ratio: 1;
        color: var(--tc-color-fg-subtle);
      }
      .icon svg {
        width: 100%;
        height: 100%;
        display: block;
      }
      /* Icons are line drawings in the current color. The shapes carry
         no paint of their own, so one rule owns the stroke and a widget
         can never render a solid blob by missing an attribute. */
      .icon svg :is(circle, path) {
        fill: none;
        stroke: currentColor;
        stroke-width: 1.8;
        stroke-linecap: round;
        stroke-linejoin: round;
      }
      /* Colored icons: filled shapes from one palette for each scheme. */
      .color {
        --sun: #ffc233;
        --moon: #d3d9f5;
        --cloud: #c4ceda;
        --rain: #5aaeff;
        --snow: #ffffff;
      }
      :host([data-scheme="light"]) .color {
        --sun: #f2a413;
        --moon: #7d88c9;
        --cloud: #93a2b4;
        --rain: #1f7ae0;
        --snow: #5b9bd8;
      }
      .color svg .sun {
        fill: var(--sun);
        stroke: var(--sun);
      }
      .color svg .ray {
        stroke: var(--sun);
      }
      .color svg .moon {
        fill: var(--moon);
        stroke: var(--moon);
      }
      .color svg .cloud {
        fill: var(--cloud);
        stroke: var(--cloud);
      }
      .color svg .bolt {
        fill: var(--sun);
        stroke: var(--sun);
        stroke-width: 0.8;
      }
      .color svg .drop {
        stroke: var(--rain);
        stroke-width: 2.1;
      }
      .color svg .flake {
        stroke: var(--snow);
      }
      .color svg .mist {
        stroke: var(--cloud);
      }
      .sun-times,
      .rain {
        display: flex;
        align-items: center;
        gap: 0.3em;
      }
      .sun-times {
        gap: 1em;
        margin-top: min(1.2cqh, 1.2cqw);
      }
      .sun-times span {
        display: flex;
        align-items: center;
        gap: 0.35em;
      }
      .sun-mark {
        width: 1.35em;
        height: 1.35em;
      }
      .sun-mark :is(path) {
        fill: none;
        stroke: currentColor;
        stroke-width: 1.9;
        stroke-linecap: round;
        stroke-linejoin: round;
      }
      .rain {
        font-size: calc(
          var(--tc-fit, 1) * clamp(10px, min(3.6cqh, 2.4cqw), 58px)
        );
        font-weight: 500;
        font-variant-numeric: tabular-nums;
        color: var(--tc-color-fg-muted);
        white-space: nowrap;
      }
      .rain.none {
        visibility: hidden;
      }
      .drop-mark {
        width: 0.8em;
        height: 0.8em;
        fill: currentColor;
      }
      .color .drop-mark {
        fill: var(--rain);
      }
      .temp {
        font-size: calc(
          var(--tc-fit, 1) * clamp(28px, min(16cqh, 11cqw), 240px)
        );
        font-weight: 650;
        letter-spacing: calc(-0.02em * var(--tc-tracking-scale));
        line-height: 1;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      .condition {
        font-size: calc(
          var(--tc-fit, 1) * clamp(12px, min(5.4cqh, 3.6cqw), 92px)
        );
        font-weight: 600;
        line-height: 1.25;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .place {
        font-size: calc(
          var(--tc-fit, 1) * clamp(10px, min(4.2cqh, 2.9cqw), 68px)
        );
        font-weight: 500;
        color: var(--tc-color-fg-muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .details {
        display: flex;
        gap: min(3cqw, 3cqh);
        margin-top: min(1.6cqh, 1.6cqw);
      }
      .detail {
        font-size: calc(
          var(--tc-fit, 1) * clamp(10px, min(4.2cqh, 2.9cqw), 68px)
        );
        font-weight: 500;
        color: var(--tc-color-fg-muted);
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }
      .forecast {
        display: flex;
        align-items: stretch;
        gap: min(3cqw, 3cqh);
        min-width: 0;
      }
      .day {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: min(1.2cqh, 1.2cqw);
        min-width: 0;
        padding: 0 min(1.6cqw, 1.6cqh);
      }
      .forecast .day + .day {
        border-left: var(--tc-stroke) solid var(--tc-color-separator);
      }
      .day-name {
        font-size: calc(
          var(--tc-fit, 1) * clamp(10px, min(4.2cqh, 2.9cqw), 68px)
        );
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: calc(0.08em * var(--tc-tracking-scale));
        color: var(--tc-color-fg-subtle);
        white-space: nowrap;
      }
      .day .icon {
        width: clamp(28px, min(11cqh, 8cqw), 120px);
      }
      .day-condition {
        max-width: 100%;
        font-size: calc(
          var(--tc-fit, 1) * clamp(10px, min(3.8cqh, 2.6cqw), 60px)
        );
        font-weight: 500;
        color: var(--tc-color-fg-muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .high-low {
        font-size: calc(
          var(--tc-fit, 1) * clamp(11px, min(4.6cqh, 3.2cqw), 76px)
        );
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      .high-low .low {
        color: var(--tc-color-fg-muted);
        font-weight: 500;
      }

      /* An hourly forecast sits under everything else, full width. */
      .weather.with-hours {
        flex-direction: column;
        justify-content: space-evenly;
        gap: min(3cqh, 3cqw);
      }
      .main {
        display: flex;
        align-items: stretch;
        justify-content: center;
        gap: min(5cqw, 9cqh);
        min-width: 0;
      }
      .hours {
        display: flex;
        justify-content: space-between;
        min-width: 0;
        padding-top: min(3cqh, 3cqw);
        border-top: var(--tc-stroke) solid var(--tc-color-separator);
      }
      .hour {
        flex: 1 1 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: min(1.2cqh, 1.2cqw);
        min-width: 0;
      }
      .hour-name,
      .hour-temp {
        font-size: calc(
          var(--tc-fit, 1) * clamp(10px, min(3.8cqh, 2cqw), 60px)
        );
        font-weight: 600;
        line-height: 1.2;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      .hour-name {
        color: var(--tc-color-fg-muted);
        font-weight: 500;
      }
      .hour:first-child .hour-name {
        color: var(--tc-color-accent);
        font-weight: 600;
      }
      .hour .icon {
        width: clamp(20px, min(8cqh, 4.6cqw), 96px);
      }

      /* The days share a row with the current conditions, so widths bound
         their type as well as heights. */
      @container tc-widget (orientation: landscape) {
        .weather .forecast {
          flex: 0 1 auto;
          gap: 0;
          min-width: min-content;
        }
        /* Centered content that is too wide also runs over the left edge,
           which scrollWidth does not report. Auto margins center it too, and
           keep all of the excess on the right, where the fit measures it. */
        .weather:not(.with-hours),
        .main {
          justify-content: flex-start;
        }
        .weather:not(.with-hours) > :first-child,
        .main > :first-child {
          margin-left: auto;
        }
        .weather:not(.with-hours) > :last-child,
        .main > :last-child {
          margin-right: auto;
        }
        /* A day is at least as wide as its numbers, so a wide font makes the
           type smaller and never runs two days together. */
        .weather .day {
          flex: 1 1 0;
          min-width: min-content;
          padding: 0 min(1.5cqw, 2.4cqh);
        }
        /* The same for the current conditions: long text wraps or is cut
           off, and the temperature keeps its width. */
        .weather .current {
          min-width: min-content;
        }
        .weather .place {
          width: 0;
          min-width: 100%;
        }
        .weather .condition {
          display: -webkit-box;
          -webkit-box-orient: vertical;
          -webkit-line-clamp: 2;
          white-space: normal;
        }
        .weather :is(.details, .sun-times) {
          flex-wrap: wrap;
          row-gap: 0.2em;
        }
        .weather .day-condition {
          width: 0;
          min-width: 100%;
          text-align: center;
        }
        .weather .temp {
          font-size: calc(
            var(--tc-fit, 1) * clamp(24px, min(16cqh, 8cqw), 240px)
          );
        }
        .weather .condition {
          font-size: calc(
            var(--tc-fit, 1) * clamp(12px, min(5.4cqh, 2.8cqw), 92px)
          );
        }
        .weather :is(.place, .detail, .day-name) {
          font-size: calc(
            var(--tc-fit, 1) * clamp(10px, min(4.2cqh, 2cqw), 68px)
          );
        }
        .weather .day-name {
          letter-spacing: calc(0.04em * var(--tc-tracking-scale));
        }
        .weather .high-low {
          font-size: calc(
            var(--tc-fit, 1) * clamp(11px, min(4.6cqh, 2.2cqw), 76px)
          );
        }
        .weather .current .icon {
          width: clamp(40px, min(22cqh, 11cqw), 260px);
        }
        .weather .rain {
          font-size: calc(
            var(--tc-fit, 1) * clamp(10px, min(3.6cqh, 1.8cqw), 58px)
          );
        }
      }

      /* Portrait: strong current conditions over a stacked forecast. */
      @container tc-widget (orientation: portrait) {
        .weather {
          flex-direction: column;
          align-items: center;
          justify-content: space-evenly;
          gap: min(3cqh, 3cqw);
        }
        .temp {
          font-size: calc(
            var(--tc-fit, 1) * clamp(28px, min(11cqh, 17cqw), 260px)
          );
        }
        .current .icon {
          width: clamp(48px, min(17cqh, 27cqw), 420px);
        }
        .condition {
          font-size: calc(
            var(--tc-fit, 1) * clamp(12px, min(3.4cqh, 5.4cqw), 92px)
          );
        }
        :is(.place, .detail) {
          font-size: calc(
            var(--tc-fit, 1) * clamp(10px, min(2.6cqh, 4cqw), 68px)
          );
        }
        /* One row for each day. */
        .forecast {
          width: 100%;
          flex-direction: column;
          gap: 0;
        }
        .day {
          flex-direction: row;
          gap: 2cqw;
          height: clamp(28px, min(7cqh, 13cqw), 160px);
          padding: 0;
        }
        .forecast .day + .day {
          border-top: var(--tc-stroke) solid var(--tc-color-separator);
          border-left: 0;
        }
        .day-name {
          flex: 1 1 0;
          overflow: hidden;
          font-size: calc(
            var(--tc-fit, 1) * clamp(11px, min(2.7cqh, 4.3cqw), 72px)
          );
          font-weight: 600;
          letter-spacing: 0;
          text-overflow: ellipsis;
          text-transform: none;
          color: var(--tc-color-fg);
        }
        .day .icon {
          width: clamp(24px, min(5cqh, 9cqw), 110px);
        }
        .day-condition {
          flex: 1 1 0;
          font-size: calc(
            var(--tc-fit, 1) * clamp(10px, min(2.3cqh, 3.6cqw), 60px)
          );
        }
        .high-low,
        .rain {
          font-size: calc(
            var(--tc-fit, 1) * clamp(11px, min(2.7cqh, 4.3cqw), 72px)
          );
        }
        .high-low {
          order: 1;
          min-width: 5.9em;
          text-align: right;
        }
        .rain {
          min-width: 3.7em;
        }
        .with-hours .day {
          height: clamp(24px, min(5.4cqh, 11cqw), 130px);
        }
        .main {
          width: 100%;
          flex-direction: column;
          align-items: center;
          gap: min(6cqh, 6cqw);
        }
        .with-hours .hours {
          width: 100%;
          flex-wrap: wrap;
          row-gap: min(4cqh, 4cqw);
          padding-top: min(6cqh, 6cqw);
        }
        .hour {
          flex: 0 0 calc(100% / var(--hour-cols));
        }
        .hour-name,
        .hour-temp {
          font-size: calc(
            var(--tc-fit, 1) * clamp(10px, min(2.6cqh, 3.4cqw), 60px)
          );
        }
        .hour .icon {
          width: clamp(20px, min(6cqh, 8cqw), 96px);
        }
      }

      /* Wide strip: one compact line of conditions. */
      @container tc-widget (aspect-ratio > 2.4) {
        .details,
        .sun-times,
        .place,
        .forecast {
          display: none;
        }
        .weather {
          align-items: center;
        }
        .weather:not(.with-hours) > .current {
          margin: 0 auto;
        }
        .weather.with-hours {
          flex-direction: row;
          justify-content: space-between;
          gap: 4cqw;
        }
        .with-hours .hours {
          flex: 1;
          padding: 0 0 0 4cqw;
          border-top: 0;
          border-left: var(--tc-stroke) solid var(--tc-color-separator);
        }
        .weather .current .icon {
          width: clamp(28px, 50cqh, 160px);
        }
        .weather .temp {
          font-size: calc(var(--tc-fit, 1) * clamp(20px, 36cqh, 160px));
        }
        .weather .condition {
          font-size: calc(var(--tc-fit, 1) * clamp(11px, 15cqh, 64px));
        }
        .hour {
          gap: 3cqh;
        }
        .hour-name,
        .hour-temp {
          font-size: calc(
            var(--tc-fit, 1) * clamp(10px, min(13cqh, 1.7cqw), 60px)
          );
        }
        .hour .icon {
          width: clamp(18px, 24cqh, 96px);
        }
      }

      /* Small zone: temperature, condition and high/low. */
      @container tc-widget (max-height: 150px) or (max-width: 200px) {
        .details,
        .sun-times,
        .place,
        .forecast,
        .hours {
          display: none;
        }
        .weather.with-hours {
          justify-content: center;
        }
      }
    `,
  ];

  private readonly fitter = new FitController(this, {
    target: () => this.renderRoot.querySelector<HTMLElement>(".weather"),
    minimum: 0.5,
  });

  /** Created with the first hourly forecast, so others stay timer-free. */
  private clock: ClockController | null = null;

  protected override willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    if (this.config.hourlyCount > 0 && !this.clock) {
      this.clock = new ClockController(this, {
        granularity: () => "minute",
        key: (now) => String(Math.floor(now / HOUR_MS)),
      });
    }
  }

  protected override themeOverrides(config: WeatherConfig) {
    return { background: config.background, foreground: config.foreground };
  }

  protected override renderEmpty(reason: string): TemplateResult {
    if (this.config?.emptyText) {
      return emptyState({ title: this.config.emptyText });
    }
    return super.renderEmpty(reason);
  }

  protected override renderContent(data: WeatherData | null): TemplateResult {
    if (!data) return html``;
    const locale = this.context.locale;
    const timeZone = this.context.timeZone;
    const sun =
      data.current && this.config.showSunTimes
        ? this.renderSunTimes(data.current, data.timeZone ?? timeZone)
        : nothing;
    const number = (
      values: Readonly<Record<string, WidgetValue>>,
      key: string,
    ): string => formatWidgetValue(values[key], data.fields[key], { locale });
    const unit = (
      values: Readonly<Record<string, WidgetValue>>,
      key: string,
    ): string => {
      const value = values[key];
      return typeof value?.text === "string" ? value.text : "";
    };
    const withUnit = (
      values: Readonly<Record<string, WidgetValue>>,
      key: string,
      unitKey: string,
    ): string => {
      const amount = number(values, key);
      if (amount === "") return "";
      const suffix = unit(values, unitKey);
      return suffix === "" ? amount : `${amount} ${suffix}`;
    };
    const temperature = (
      values: Readonly<Record<string, WidgetValue>>,
      key: string,
    ): string => {
      if (this.config.showTemperatureDecimals) return number(values, key);
      const numeric = toFiniteNumber(values[key]);
      return numeric === null
        ? number(values, key)
        : formatNumber(numeric, { locale, maximumFractionDigits: 0 });
    };
    const temperatureWithUnit = (
      values: Readonly<Record<string, WidgetValue>>,
      key: string,
    ): string => {
      const amount = temperature(values, key);
      if (amount === "" || !this.config.showTemperatureUnit) return amount;
      const suffix = unit(values, "temperatureUnit");
      return suffix === "" ? amount : `${amount} ${suffix}`;
    };
    const detailText = (fieldKey: string, value: string): string => {
      if (!this.config.showDetailLabels || value === "") return value;
      const label = boundText(data.fields[fieldKey]?.label ?? "", 80);
      return label === "" ? value : `${label}: ${value}`;
    };
    const details = data.current
      ? [
          {
            key: "humidity",
            value: this.config.showHumidity
              ? number(data.current, "humidity")
              : "",
          },
          {
            key: "windSpeed",
            value: this.config.showWind
              ? withUnit(data.current, "windSpeed", "windUnit")
              : "",
          },
          {
            key: "precipitation",
            value: this.config.showPrecipitation
              ? withUnit(data.current, "precipitation", "precipitationUnit")
              : "",
          },
        ].filter((detail) => detail.value !== "")
      : [];
    const showForecast =
      data.forecast.length > 0 &&
      (this.config.showForecastDay ||
        this.config.showIcons ||
        this.config.showForecastCondition ||
        this.config.showForecastHighLow);
    const currentBlock =
      data.current && this.config.showCurrent
        ? html`<div class="current">
            ${
              this.config.showIcons
                ? html`<div class="icon">
                    ${conditionIcon(
                      conditionKind(recordText(data.current, "condition")),
                    )}
                  </div>`
                : nothing
            }
            <div>
              <div class="temp">
                ${temperatureWithUnit(data.current, "temperature")}
              </div>
              ${
                this.config.showCondition &&
                recordText(data.current, "condition") !== ""
                  ? html`<div class="condition">
                      ${recordText(data.current, "condition")}
                    </div>`
                  : nothing
              }
              ${
                this.config.showLocation &&
                recordText(data.current, "location") !== ""
                  ? html`<div class="place">
                      ${recordText(data.current, "location")}
                    </div>`
                  : nothing
              }
              ${
                details.length > 0
                  ? html`<div class="details">
                      ${details.map(
                        (detail) =>
                          html`<div class="detail">
                            ${detailText(detail.key, detail.value)}
                          </div>`,
                      )}
                    </div>`
                  : nothing
              }
              ${sun}
            </div>
          </div>`
        : nothing;
    const forecastBlock = showForecast
      ? html`<div class="forecast">
          ${data.forecast.map((day) => {
            const dayText = recordDay(day, "date");
            const dayMs = Date.parse(dayText);
            // A bare calendar date parses as UTC midnight; name it in UTC
            // so zones west of UTC do not show the previous day.
            const dayZone = /^\d{4}-\d{2}-\d{2}$/u.test(dayText)
              ? "UTC"
              : timeZone;
            return html`<div class="day">
              ${
                this.config.showForecastDay
                  ? html`<div class="day-name">
                      ${
                        Number.isNaN(dayMs)
                          ? ""
                          : formatDate(dayMs, {
                              locale,
                              timeZone: dayZone,
                              style: "weekday",
                            })
                      }
                    </div>`
                  : nothing
              }
              ${
                this.config.showIcons
                  ? html`<div class="icon">
                      ${conditionIcon(
                        conditionKind(recordText(day, "condition")),
                      )}
                    </div>`
                  : nothing
              }
              ${
                this.config.showForecastCondition &&
                recordText(day, "condition") !== ""
                  ? html`<div class="day-condition">
                      ${recordText(day, "condition")}
                    </div>`
                  : nothing
              }
              ${
                this.config.showForecastHighLow
                  ? html`<div class="high-low">
                      ${temperatureWithUnit(day, "high")}
                      <span class="low">
                        ${temperatureWithUnit(day, "low")}
                      </span>
                    </div>`
                  : nothing
              }
              ${this.config.showForecastRain ? this.renderRain(day, data) : nothing}
            </div>`;
          })}
        </div>`
      : nothing;
    const hours = this.clock
      ? upcomingHours(data.hours, this.clock.now, this.config.hourlyCount)
      : [];
    if (hours.length === 0) {
      return html`<div class="weather ${this.config.iconStyle}">
        ${currentBlock} ${forecastBlock}
      </div>`;
    }
    return html`<div class="weather with-hours ${this.config.iconStyle}">
      ${
        currentBlock === nothing && forecastBlock === nothing
          ? nothing
          : html`<div class="main">${currentBlock} ${forecastBlock}</div>`
      }
      <div
        class="hours"
        style=${cssProps({
          "--hour-cols": String(
            hours.length > 6 ? Math.ceil(hours.length / 2) : hours.length,
          ),
        })}
      >
        ${hours.map((hour) => this.renderHour(hour))}
      </div>
    </div>`;
  }

  private renderSunTimes(
    current: Readonly<Record<string, WidgetValue>>,
    timeZone: string,
  ): TemplateResult | typeof nothing {
    const { locale, hourCycle } = this.context;
    const [rise, set] = ["sunrise", "sunset"].map((key) =>
      Date.parse(current[key]?.datetime ?? ""),
    ) as [number, number];
    if (Number.isNaN(rise) || Number.isNaN(set)) return nothing;
    const time = (at: number) =>
      formatTime(at, { locale, timeZone, hourCycle });
    return html`<div class="detail sun-times">
      <span>${sunIcon(true)}${time(rise)}</span>
      <span>${sunIcon(false)}${time(set)}</span>
    </div>`;
  }

  /** The chance of rain where the source knows it, or else the amount. */
  private renderRain(
    day: Readonly<Record<string, WidgetValue>>,
    data: WeatherData,
  ): TemplateResult {
    const { locale } = this.context;
    const text = (key: string) =>
      formatWidgetValue(day[key], data.fields[key], { locale });
    const amount = text("precipitation");
    const value =
      text("precipitationChance") ||
      (amount === ""
        ? ""
        : `${amount} ${recordText(day, "precipitationUnit")}`.trim());
    // A dry day keeps the row, so the days stay level.
    return html`<div class="rain ${value === "" ? "none" : ""}">
      ${DROP_MARK}${value || "–"}
    </div>`;
  }

  private renderHour(hour: WeatherHour): TemplateResult {
    const { locale, hourCycle } = this.context;
    const timeZone = this.data?.timeZone ?? this.context.timeZone;
    const kind = conditionKind(hour.condition);
    return html`<div class="hour">
      <div class="hour-name">
        ${formatHour(hour.startMs, { locale, timeZone, hourCycle })}
      </div>
      ${
        this.config.showIcons
          ? html`<div class="icon">
              ${
                !hour.daylight && (kind === "clear" || kind === "partly")
                  ? nightIcon(kind)
                  : conditionIcon(kind)
              }
            </div>`
          : nothing
      }
      <div class="hour-temp">
        ${formatNumber(hour.temperature, { locale, maximumFractionDigits: 0 })}°
      </div>
    </div>`;
  }
}
