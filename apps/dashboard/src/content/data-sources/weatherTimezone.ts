import type { WeatherSourceConfig } from "../../api/types";

/**
 * A source saved before Tilecast kept an empty zone apart from UTC stored
 * "UTC" for both. It shows as not set, so saving it again keeps the screen's
 * own hours. A zone chosen as UTC comes back as "Etc/UTC".
 */
export function savedWeatherConfiguration(
  configuration: WeatherSourceConfig | undefined,
): WeatherSourceConfig | undefined {
  if (configuration?.timezone !== "UTC") return configuration;
  return { ...configuration, timezone: "" };
}
