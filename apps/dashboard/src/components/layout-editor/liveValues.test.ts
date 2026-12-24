import { describe, expect, it } from "vitest";
import type { TypedDatasetPayload, TypedRecordData } from "../../api/types";
import { previewSource } from "./layoutPreviewData";
import { bindingFor, liveValues, type LiveValue } from "./liveValues";

const regional = {
  locale: "en-US",
  timezone: "UTC",
  dateFormat: "locale",
  timeFormat: "locale",
  firstDayOfWeek: "sunday",
} as const;

const text = (key: string, type = "text") => ({ key, label: key, type });
const weather = {
  fields: [
    text("kind"),
    text("condition"),
    text("temperature", "number"),
    text("temperatureUnit"),
    text("humidity", "percent"),
    text("windSpeed", "number"),
    text("windUnit"),
    text("high", "number"),
    text("photo", "asset"),
  ],
  records: [
    {
      id: "current",
      values: {
        kind: "current",
        condition: "Cloudy",
        temperature: "72",
        temperatureUnit: "°F",
        humidity: "0.62",
        windSpeed: "5",
        windUnit: "mph",
      },
    },
    { id: "day-1", values: { high: "80" } },
  ],
} as unknown as TypedRecordData;

const summary = (values: LiveValue[]) =>
  values.map(({ field, value, unit }) => [field, value + unit]);

describe("live values", () => {
  it("lists the values of the first record with their units", () => {
    expect(summary(liveValues(previewSource("s", weather), regional))).toEqual([
      ["condition", "Cloudy"],
      ["temperature", "72°F"],
      ["humidity", "62%"],
      ["windSpeed", "5 mph"],
      ["high", ""],
    ]);
  });

  it("lists the values of a source without records", () => {
    const air = {
      datasets: [
        {
          id: "current",
          kind: "object",
          fields: [text("us_aqi", "number"), text("pm2_5", "number")],
          values: { us_aqi: "42", pm2_5: "2.6" },
          units: { us_aqi: "USAQI", pm2_5: "μg/m³" },
        },
        { id: "hourly", kind: "time_series", fields: [], points: [] },
      ],
    } as unknown as TypedDatasetPayload;
    expect(summary(liveValues(previewSource("s", air), regional))).toEqual([
      ["us_aqi", "42"],
      ["pm2_5", "2.6 μg/m³"],
    ]);
  });

  it("has none before the source is loaded", () => {
    expect(liveValues(undefined, regional)).toEqual([]);
  });

  it("replaces the unit of the value before, but not the author's words", () => {
    const values = liveValues(previewSource("s", weather), regional);
    const [condition, temperature, , wind] = values;
    const choose = (value: LiveValue) => ({
      dataSourceId: "s",
      selected: false,
      value,
    });
    const first = bindingFor(choose(temperature!));
    expect(first).toEqual({
      dataSourceId: "s",
      field: "temperature",
      suffix: "°F",
      format: "auto",
    });
    const next = { ...first, prefix: "Now ", format: "integer" as const };
    expect(bindingFor(choose(wind!), next, temperature)).toEqual({
      dataSourceId: "s",
      field: "windSpeed",
      prefix: "Now ",
      suffix: " mph",
      format: "integer",
    });
    expect(bindingFor(choose(condition!), next, temperature)).toEqual({
      dataSourceId: "s",
      field: "condition",
      prefix: "Now ",
      format: "text",
    });
    expect(
      bindingFor(choose(wind!), { ...next, suffix: " outside" }, temperature)
        .suffix,
    ).toBe(" outside");
  });

  it("keeps words whose unit is unknown only for the same value", () => {
    const [, temperature, , wind] = liveValues(
      previewSource("s", weather),
      regional,
    );
    // The source of the text failed to load, so its unit cannot be told.
    const current = {
      dataSourceId: "s",
      field: "temperature",
      suffix: "°F",
    };
    const choose = (value: LiveValue) => ({
      dataSourceId: "s",
      selected: false,
      value,
    });
    expect(bindingFor(choose(temperature!), current).suffix).toBe("°F");
    expect(bindingFor(choose(wind!), current).suffix).toBe(" mph");
  });
});
