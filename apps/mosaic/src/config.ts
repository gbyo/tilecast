// Collector controls, read at most once a minute per isolate.
import { first } from "./db";

export type Config = {
  ingestionEnabled: boolean;
  intervalHours: number;
  maxDailyReports: number;
};
let cachedConfig: { value: Config; at: number } | null = null;
const CONFIG_CACHE_MS = 60_000;

export function resetConfigCache(): void {
  cachedConfig = null;
}

export async function readConfig(db: D1Database, now: number): Promise<Config> {
  if (cachedConfig && now - cachedConfig.at < CONFIG_CACHE_MS)
    return cachedConfig.value;
  const row = await first<{
    ingestion_enabled: number;
    interval_hours: number;
    max_daily_reports: number;
  }>(
    db.prepare(
      "SELECT ingestion_enabled, interval_hours, max_daily_reports FROM config WHERE id = 1",
    ),
  );
  const value: Config = {
    ingestionEnabled: (row?.ingestion_enabled ?? 1) === 1,
    intervalHours: row?.interval_hours ?? 24,
    maxDailyReports: row?.max_daily_reports ?? 20000,
  };
  cachedConfig = { value, at: now };
  return value;
}
