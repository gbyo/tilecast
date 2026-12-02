// D1 access with row accounting. Every query the collector runs goes through
// these helpers, which add D1's own rows_read and rows_written figures to a
// per-isolate meter. The synthetic workload test reads the meter to measure
// what reports, aggregation and cleanup really cost against the Free plan.
export const meter = { queries: 0, rowsRead: 0, rowsWritten: 0 };

export function resetMeter(): void {
  meter.queries = 0;
  meter.rowsRead = 0;
  meter.rowsWritten = 0;
}

function count(
  meta: { rows_read?: number; rows_written?: number } | undefined,
): void {
  meter.queries += 1;
  meter.rowsRead += meta?.rows_read ?? 0;
  meter.rowsWritten += meta?.rows_written ?? 0;
}

export async function all<T>(statement: D1PreparedStatement): Promise<T[]> {
  const result = await statement.all<T>();
  count(result.meta);
  return result.results;
}

export async function first<T>(
  statement: D1PreparedStatement,
): Promise<T | null> {
  return (await all<T>(statement))[0] ?? null;
}

export async function run(statement: D1PreparedStatement): Promise<void> {
  count((await statement.run()).meta);
}

export async function batch<T = unknown>(
  db: D1Database,
  statements: D1PreparedStatement[],
): Promise<D1Result<T>[]> {
  const results = await db.batch<T>(statements);
  for (const result of results) count(result.meta);
  return results;
}
