import {
  resolveBoundText,
  resolveRegionalFormatting,
  selectRecord,
  type ManifestDataSource,
} from "@tilecast/player-runtime/projection";
import type { LayoutBinding } from "../../api/types";

/** One value of a source, as a text on a screen can show it. */
export type LiveValue = {
  field: string;
  label: string;
  type: string;
  /** The value now, or an empty string. */
  value: string;
  /** The unit, with the space that it needs after the value. */
  unit: string;
};

/** Dates and words come from the source ready to read. Numbers do not. */
const defaultFormat = (type?: string) =>
  type === "number" || type === "percent" ? "auto" : "text";

type Regional = Parameters<typeof resolveRegionalFormatting>[0];

/** The Server refuses a binding to any other name. */
const FIELD = /^[A-Za-z0-9_]{1,80}$/;

const datasetsOf = (source: ManifestDataSource | undefined) =>
  source?.dataDocument?.datasets ?? [];

/** The records that a text reads the first one of. */
export const sourceRecordsOf = (source: ManifestDataSource | undefined) =>
  datasetsOf(source).find((dataset) => dataset.kind === "records")?.records ??
  [];

/** The source with the item that a details page shows as its sample. */
export const sampleItemOf = (source: ManifestDataSource) =>
  selectRecord(source, sourceRecordsOf(source)[0]?.id);

/** Some sources name a unit in a field: `windUnit` belongs to `windSpeed`. */
function unitField(field: string, names: ReadonlySet<string>) {
  return [field, field.replace(/[A-Z][a-z0-9]*$/, "")]
    .map((name) => `${name}Unit`)
    .find((name) => names.has(name));
}

/** An air quality index has no unit, only the name of its scale. */
const spacedUnit = (unit: string) =>
  /AQI$/.test(unit) ? "" : !unit || /^[°%]/.test(unit) ? unit : ` ${unit}`;

/** The values of a source that a text or a group can use. */
export function liveValues(
  source: ManifestDataSource | undefined,
  regional: Regional,
  at = new Date(),
): LiveValue[] {
  const datasets = datasetsOf(source);
  const dataset =
    datasets.find(({ kind }) => kind === "records") ??
    datasets.find(({ kind }) => kind === "object");
  if (!source || !dataset) return [];
  const first = dataset.records?.[0];
  const values = first?.values ?? dataset.value?.object ?? {};
  const fields = dataset.fields?.length
    ? dataset.fields
    : Object.keys(values).map((key) => ({ key, label: key, type: "text" }));
  const names = new Set(fields.map(({ key }) => key));
  const units = new Set(
    fields.flatMap(({ key }) => unitField(key, names) ?? []),
  );
  const context = { at, regionalFormat: resolveRegionalFormatting(regional) };
  const show = (field: string, type?: string) =>
    resolveBoundText(
      { dataSourceId: source.id, field, format: defaultFormat(type) },
      source,
      context,
    ) ?? "";
  return fields
    .filter(
      ({ key, type }) =>
        FIELD.test(key) &&
        type !== "asset" &&
        !units.has(key) &&
        // Weather marks its first record with this. It is not a value to show.
        !(key === "kind" && first && values[key]?.text === first.id),
    )
    .map(({ key, label, type }) => {
      const named = unitField(key, names);
      return {
        field: key,
        label: label || key,
        type,
        value: show(key, type),
        unit:
          type === "percent"
            ? ""
            : spacedUnit(dataset.units?.[key] ?? (named ? show(named) : "")),
      };
    });
}

/**
 * The binding for a value that the author chose. It keeps the words around the
 * value, but replaces the unit of the value it had before. When that unit is
 * not known, the words after stay only if the value stays the same.
 */
export function bindingFor(
  chosen: { dataSourceId: string; selected: boolean; value: LiveValue },
  current?: LayoutBinding,
  currentValue?: LiveValue,
): LayoutBinding {
  const { dataSourceId, selected, value } = chosen;
  const suffix = current?.suffix ?? "";
  const sameValue =
    current?.dataSourceId === dataSourceId &&
    current.field === value.field &&
    (current.record === "selected") === selected;
  const ownSuffix =
    suffix !== "" && (currentValue ? suffix !== currentValue.unit : sameValue);
  const nextSuffix = ownSuffix ? suffix : value.unit;
  return {
    dataSourceId,
    field: value.field,
    ...(selected ? { record: "selected" } : null),
    ...(current?.prefix ? { prefix: current.prefix } : null),
    ...(nextSuffix ? { suffix: nextSuffix } : null),
    ...(current?.fallbackText ? { fallbackText: current.fallbackText } : null),
    ...(current?.hideWhenEmpty ? { hideWhenEmpty: true } : null),
    format:
      (currentValue?.type === value.type ? current?.format : undefined) ??
      defaultFormat(value.type),
  };
}

type Format = NonNullable<LayoutBinding["format"]>;
type FormatLabel =
  | "formatText"
  | "formatDateShort"
  | "formatDateLong"
  | "formatNumber"
  | "formatInteger"
  | "formatTwoDecimals"
  | "formatCurrency"
  | "formatPercentRatio"
  | "formatPercentWhole";

const DATES: [Format, FormatLabel][] = [
  ["date-short", "formatDateShort"],
  ["date-long", "formatDateLong"],
];

/** The formats that make sense for a value, and the one in use. */
export function formatsFor(
  type: string | undefined,
  current: Format,
): { value: Format; label: FormatLabel }[] {
  let formats: [Format, FormatLabel][];
  switch (type) {
    case "number":
      formats = [
        ["auto", "formatText"],
        ["integer", "formatInteger"],
        ["text", "formatTwoDecimals"],
        ["currency", "formatCurrency"],
      ];
      break;
    case "percent":
      formats = [
        ["auto", "formatPercentRatio"],
        ["text", "formatPercentWhole"],
      ];
      break;
    case "date":
    case "datetime":
      formats = [["text", "formatText"], ...DATES];
      break;
    // A plain text can hold a date or a number.
    case "text":
    case undefined:
      formats = [
        ["text", "formatText"],
        ...DATES,
        ["integer", "formatInteger"],
        ["currency", "formatCurrency"],
      ];
      break;
    default:
      formats = [["text", "formatText"]];
  }
  if (!formats.some(([value]) => value === current)) {
    const saved: Record<Format, FormatLabel> = {
      text: "formatText",
      auto: "formatText",
      "date-short": "formatDateShort",
      "date-long": "formatDateLong",
      number: "formatNumber",
      integer: "formatInteger",
      currency: "formatCurrency",
    };
    formats.push([current, saved[current]]);
  }
  return formats.map(([value, label]) => ({ value, label }));
}
