import { describe, expect, it } from "vitest";
import type { DocumentCache, ManifestDataSource } from "./content-types";
import { ExpiredPublications, expireDataSources } from "./expiry";

const T0 = Date.UTC(2026, 8, 1, 12);
const iso = (ms: number) => new Date(ms).toISOString();

function source(cache: DocumentCache): ManifestDataSource {
  return {
    id: "feed",
    name: "Feed",
    provider: "example.plugin.status",
    configVersion: 1,
    configuration: {},
    dataDocument: {
      schemaVersion: 1,
      datasets: [
        {
          id: "status",
          kind: "records",
          fields: [{ key: "name", label: "Name", type: "text" }],
          records: [
            { id: "a", values: { name: { kind: "text", text: "Secret" } } },
          ],
          points: [],
          value: { kind: "text", text: "Secret" },
          scalar: { kind: "text", text: "Secret" },
          cache,
        },
      ],
    },
  };
}

function expire(cache: DocumentCache, at: number) {
  const result = expireDataSources(new Map([["feed", source(cache)]]), at);
  return {
    next: result.next,
    dataset: result.dataSources.get("feed")!.dataDocument!.datasets[0]!,
  };
}

describe("data expiry", () => {
  const cache = { cachedAt: iso(T0), upstreamExpiry: iso(T0 + 60_000) };

  it("keeps values until the expiry and reports when it is", () => {
    const { dataset, next } = expire(cache, T0 + 59_999);
    expect(dataset.records).toHaveLength(1);
    expect(next).toBe(T0 + 60_000);
  });

  it("removes every value at the expiry and keeps the fields", () => {
    const { dataset, next } = expire(cache, T0 + 60_000);
    expect(JSON.stringify(dataset)).not.toContain("Secret");
    expect(dataset.fields).toHaveLength(1);
    expect(dataset.cache).toMatchObject({ unavailable: true });
    expect(next).toBeNull();
  });

  it("does not treat staleAt as an expiry", () => {
    const { dataset, next } = expire(
      { cachedAt: iso(T0), staleAt: iso(T0 + 1) },
      T0 + 86_400_000,
    );
    expect(dataset.records).toHaveLength(1);
    expect(dataset.cache?.unavailable).toBeUndefined();
    expect(next).toBeNull();
  });

  it("treats an expiry it cannot read as expired", () => {
    const { dataset } = expire({ upstreamExpiry: "soon" }, T0);
    expect(dataset.records).toBeUndefined();
  });

  it("does not trust a clock that reset to before the publication", () => {
    expect(expire(cache, 0).dataset.records).toBeUndefined();
    // Ordinary clock skew is not a reset.
    expect(expire(cache, T0 - 3_600_000).dataset.records).toHaveLength(1);
  });

  it("keeps an expired publication expired when the clock goes back", () => {
    const expired = new ExpiredPublications();
    const sources = new Map([["feed", source(cache)]]);
    const records = (at: number) =>
      expireDataSources(sources, at, expired).dataSources.get("feed")!
        .dataDocument!.datasets[0]!.records;
    expect(records(T0 + 60_000)).toBeUndefined();
    expect(records(T0 + 58_000)).toBeUndefined();
    expect(expireDataSources(sources, T0 + 58_000, expired).next).toBeNull();
    const newer = new Map([
      [
        "feed",
        source({
          cachedAt: iso(T0 + 1_000),
          upstreamExpiry: iso(T0 + 120_000),
        }),
      ],
    ]);
    expect(
      expireDataSources(newer, T0 + 58_000, expired).dataSources.get("feed")!
        .dataDocument!.datasets[0]!.records,
    ).toHaveLength(1);
  });

  it("forgets the oldest publications past its limit", () => {
    const expired = new ExpiredPublications(2);
    expired.add("a");
    expired.add("b");
    expired.add("c");
    expect([expired.has("a"), expired.has("b"), expired.has("c")]).toEqual([
      false,
      true,
      true,
    ]);
  });
});
