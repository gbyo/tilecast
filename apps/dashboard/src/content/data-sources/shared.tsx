// Providers handled by a dedicated legacy editor below. Anything not listed here is a
// release-defined Source that routes to the generic, definition-driven editor.
export const legacyDataSourceProviders = new Set<string>([
  "manual",
  "weather",
  "calendar",
  "transit",
  "cap_alerts",
  "air_quality",
  "rss",
  "atom",
  "json",
  "csv",
]);

export function optionLabel(
  options: readonly { value: string | number; label: string }[],
  value: string | number,
): string {
  return (
    options.find((option) => option.value === value)?.label ?? String(value)
  );
}
