import type { PluginsT } from "./plugin-model";

export function unitLabel(
  locale: string,
  unit: "second" | "minute" | "hour" | "day",
  count: number,
) {
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit,
    unitDisplay: "long",
  }).format(count);
}

export function formatSecondsCadence(
  seconds: number,
  locale: string,
  t: PluginsT,
) {
  return t("storeDetail.cadence.every", {
    interval: unitLabel(locale, "second", seconds),
  });
}
