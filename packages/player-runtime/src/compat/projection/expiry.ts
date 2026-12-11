/**
 * Hard expiration of Data Source values (`data.expiry@1`).
 *
 * A dataset whose cache carries `upstreamExpiry` is not shown after that time,
 * also when the Player is offline. This runs before a document reaches any
 * Widget, so a Widget never sees a value it must hide.
 */
import type { DocumentDataset, ManifestDataSource } from "./content-types";

/**
 * A clock this far behind the time the Server published the data is wrong,
 * for example after a power loss on a device with no real-time clock. An
 * expiry cannot be judged on it, so the values count as expired.
 */
const CLOCK_TOLERANCE_MS = 24 * 60 * 60 * 1_000;

/** When a dataset expires: never (null), or at an instant; 0 means already. */
function expiresAt(dataset: DocumentDataset, at: number): number | null {
  const expiry = dataset.cache?.upstreamExpiry;
  if (!expiry) return null;
  const when = Date.parse(expiry);
  if (!Number.isFinite(when)) return 0;
  const cachedAt = Date.parse(dataset.cache?.cachedAt ?? "");
  if (Number.isFinite(cachedAt) && at < cachedAt - CLOCK_TOLERANCE_MS) return 0;
  return when;
}

/**
 * The publications that expired. A wall clock corrected backward after an
 * expiry does not show their values again; only a newer publication does.
 */
export class ExpiredPublications {
  private readonly keys = new Set<string>();

  constructor(private readonly limit = 4_096) {}

  has(key: string): boolean {
    return this.keys.has(key);
  }

  add(key: string): void {
    if (this.keys.has(key)) return;
    this.keys.add(key);
    // The oldest publications are the first to go; they were replaced long ago.
    if (this.keys.size > this.limit) {
      const oldest = this.keys.values().next().value;
      if (oldest !== undefined) this.keys.delete(oldest);
    }
  }
}

/** One publication of a dataset: its source, dataset, and cache times. */
function publicationKey(sourceId: string, dataset: DocumentDataset): string {
  return JSON.stringify([
    sourceId,
    dataset.id,
    dataset.cache?.cachedAt ?? null,
    dataset.cache?.upstreamExpiry ?? null,
  ]);
}

export interface ExpiredSources {
  dataSources: Map<string, ManifestDataSource>;
  /** The next corrected time at which another dataset expires. */
  next: number | null;
}

/** The Data Sources as they may be shown at a corrected time. */
export function expireDataSources(
  sources: Map<string, ManifestDataSource>,
  at: number,
  expired?: ExpiredPublications,
): ExpiredSources {
  let next: number | null = null;
  const dataSources = new Map<string, ManifestDataSource>();
  for (const [id, source] of sources) {
    const datasets = source.dataDocument?.datasets;
    if (!Array.isArray(datasets)) {
      dataSources.set(id, source);
      continue;
    }
    const kept = datasets.map((dataset) => {
      const when = expiresAt(dataset, at);
      if (when === null) return dataset;
      const key = publicationKey(id, dataset);
      if (when > at && !expired?.has(key)) {
        next = next === null ? when : Math.min(next, when);
        return dataset;
      }
      expired?.add(key);
      const {
        scalar: _scalar,
        records: _records,
        points: _points,
        value: _value,
        ...rest
      } = dataset;
      void [_scalar, _records, _points, _value];
      return { ...rest, cache: { ...dataset.cache, unavailable: true } };
    });
    dataSources.set(id, {
      ...source,
      dataDocument: { ...source.dataDocument!, datasets: kept },
    });
  }
  return { dataSources, next };
}
