import { describe, expect, it } from "vitest";
import type { WeatherSourceConfig } from "../../api/types";
import { savedWeatherConfiguration } from "./weatherTimezone";

const saved = (timezone: string) =>
  ({ locationLabel: "Oslo", timezone }) as WeatherSourceConfig;

describe("savedWeatherConfiguration", () => {
  it("shows a zone saved as plain UTC as not set", () => {
    expect(savedWeatherConfiguration(saved("UTC"))?.timezone).toBe("");
  });

  it.each(["Etc/UTC", "Europe/Oslo", ""])("keeps %j", (zone) => {
    expect(savedWeatherConfiguration(saved(zone))?.timezone).toBe(zone);
  });

  it("leaves a new source to its defaults", () => {
    expect(savedWeatherConfiguration(undefined)).toBeUndefined();
  });
});
