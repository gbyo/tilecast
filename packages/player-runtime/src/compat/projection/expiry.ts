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

export interface ExpiredSources {
  dataSources: Map<string, ManifestDataSource>;
  /** The next corrected time at which another dataset expires. */
  next: number | null;
}

/** The Data Sources as they may be shown at a corrected time. */
export function expireDataSources(
  sources: Map<string, ManifestDataSource>,
  at: number,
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
      if (when > at) {
        next = next === null ? when : Math.min(next, when);
        return dataset;
      }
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
