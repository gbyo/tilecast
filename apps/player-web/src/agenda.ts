import {
  planPresentation,
  type Manifest,
  type PlayerConfig,
  type PresentationPlan,
  type PresentationSelection,
} from "@tilecast/player-runtime/projection";
import type { RuntimeSupportV1 } from "@tilecast/player-runtime/host-contract";
import { policyFromConfig } from "./policy";
import { commitPlan, type ReconcileResult } from "./reconcile";
import {
  loadActivation,
  saveAgenda,
  type PreparedActivation,
} from "./storage/activation";
import { prepareResources } from "./storage/preparation";
import type {
  ObjectIndex,
  ResourceClaim,
  VerifiedStore,
} from "./storage/verified-store";

export interface Upcoming {
  start: string;
  end: string;
  selected?: PresentationSelection;
}

type SavedConfig = Pick<
  PlayerConfig,
  "configRevision" | "branding" | "power" | "playback" | "website"
>;
export interface OfflineAgenda {
  manifest: Manifest;
  config: SavedConfig;
  intervals: Upcoming[];
  claims: ResourceClaim[];
}

/** The Server forecasts at most this far ahead of its evaluation. */
export const FORECAST_HORIZON_MS = 24 * 60 * 60_000;
/** The Server's evaluation budget bounds the intervals it sends. */
export const MAX_FORECAST_INTERVALS = 64;
/** Availability windows split Server intervals; this bounds the result. */
export const MAX_PREPARED_INTERVALS = 128;

/** Validate the interval chain before any speculative resource fetch. */
export function validateIntervals(
  intervals: Upcoming[],
  next: number,
  evaluated: number,
) {
  if (
    !Array.isArray(intervals) ||
    intervals.length === 0 ||
    intervals.length > MAX_FORECAST_INTERVALS ||
    !Number.isFinite(evaluated) ||
    next <= evaluated
  )
    return false;
  for (const { start, end, selected } of intervals) {
    const until = Date.parse(end);
    if (
      Date.parse(start) !== next ||
      !Number.isFinite(until) ||
      until <= next ||
      until > evaluated + FORECAST_HORIZON_MS
    )
      return false;
    if (
      selected &&
      (!(
        ["playlist", "layout"].includes(selected.contentType) ||
        (selected.source === "quick_present" &&
          selected.contentType === "asset")
      ) ||
        !["takeover", "quick_present", "schedule", "assignment"].includes(
          selected.source,
        ) ||
        !selected.contentId)
    )
      return false;
    next = until;
  }
  return true;
}

type Resource = ReturnType<typeof resources>[number];

function resources(plan: PresentationPlan) {
  return [
    ...plan.requirements,
    ...[...plan.frameRequirements, ...plan.pluginFrameRequirements].map(
      (r) => ({
        digest: r.frameDigest,
        size: r.size,
        mimeType: "text/html",
        downloadPath: r.downloadPath,
      }),
    ),
  ];
}

/** Runs under the same CAS lock as activation. Future objects have pins but no URLs. */
export async function prepareAgenda(
  database: IDBDatabase,
  index: ObjectIndex,
  store: VerifiedStore,
  active: PreparedActivation,
  result: ReconcileResult,
  download: (path: string) => Promise<Response>,
): Promise<OfflineAgenda | undefined> {
  const { upcoming, plan, config } = result;
  const input = plan.input;
  if (
    !upcoming ||
    !validateIntervals(
      upcoming,
      input.nextEvaluationAt?.getTime() ?? NaN,
      input.at.getTime(),
    )
  )
    return;
  // The trailing horizon advances on every poll. Refresh it at most once a
  // minute unless the Server changes an interval or accepts a new revision.
  const prior = active.agenda;
  if (
    prior &&
    prior.intervals.length === upcoming.length &&
    prior.intervals.every(
      (entry, i) =>
        Date.parse(entry.start) === Date.parse(upcoming[i]!.start) &&
        JSON.stringify(entry.selected) ===
          JSON.stringify(upcoming[i]?.selected),
    ) &&
    Date.parse(upcoming.at(-1)!.end) - Date.parse(prior.intervals.at(-1)!.end) <
      60_000
  )
    return prior;
  // Plan every interval first, as far as the forecast stays usable. An
  // interval that cannot be planned ends the agenda there: past it the Host
  // keeps the last verified activation, as with no forecast at all.
  const planned: { interval: Upcoming; resources: Resource[] }[] = [];
  plan: for (const interval of upcoming) {
    let start = Date.parse(interval.start);
    const end = Date.parse(interval.end);
    while (start < end) {
      // Availability windows can split a single Server selection.
      if (planned.length === MAX_PREPARED_INTERVALS) break plan;
      const next = planPresentation({
        ...input,
        selection: interval.selected ?? null,
        at: new Date(start),
        nextEvaluationAt: new Date(end),
      });
      if (next.compatibility.failures.length) break plan;
      // Content validity is never extended to reach the horizon.
      const until = Math.min(end, next.validUntil?.getTime() ?? end);
      if (!(until > start)) break plan;
      planned.push({
        interval: {
          ...interval,
          start: new Date(start).toISOString(),
          end: new Date(until).toISOString(),
        },
        resources: resources(next),
      });
      start = until;
    }
  }
  // The active and future objects must fit in the cache together. Keep the
  // longest prefix that does; a later interval never displaces an earlier one.
  const current = resources(plan);
  const sizes = new Map(current.map((r) => [r.digest, r.size]));
  let total = [...sizes.values()].reduce((sum, size) => sum + size, 0);
  let fits = 0;
  for (const { resources: needed } of planned) {
    let added = 0;
    for (const r of needed) if (!sizes.has(r.digest)) added += r.size;
    if (total + added > store.limitBytes) break;
    for (const r of needed) sizes.set(r.digest, r.size);
    total += added;
    fits += 1;
  }
  if (!planned.length) return;
  if (fits === 0)
    throw new Error("Presentation exceeds the Browser Player cache limit");
  // Prepare interval by interval. A download that fails keeps what is already
  // prepared: the next poll, after the connection returns, resumes from there.
  const releases: (() => Promise<void>)[] = [];
  const intervals: Upcoming[] = [];
  const claims: ResourceClaim[] = [];
  try {
    const paths = new Map(
      planned
        .slice(0, fits)
        .flatMap((p) => p.resources.map((r) => [r.digest, r.downloadPath])),
    );
    const fetchClaim = (claim: ResourceClaim) => {
      const path = paths.get(claim.digest);
      if (!path) throw new Error("Current playback object missing");
      return download(path);
    };
    releases.push(await prepareResources(store, index, current, fetchClaim));
    for (const { interval, resources: needed } of planned.slice(0, fits)) {
      const wanted = needed.map(({ digest, size, mimeType }) => ({
        digest,
        size,
        mimeType,
      }));
      try {
        releases.push(await prepareResources(store, index, wanted, fetchClaim));
      } catch (error) {
        if (!intervals.length) throw error;
        break;
      }
      intervals.push(interval);
      claims.push(...wanted);
    }
    const { configRevision, branding, power, playback, website } = config;
    const agenda = {
      manifest: input.manifest,
      config: { configRevision, branding, power, playback, website },
      intervals,
      claims,
    };
    await saveAgenda(database, active, agenda);
    return agenda;
  } finally {
    for (const release of releases.reverse()) await release();
  }
}

/** Select only from a verified Server decision. No network or local precedence rules. */
export async function advanceAgenda(
  database: IDBDatabase,
  store: VerifiedStore,
  active: PreparedActivation,
  now: number,
  support?: RuntimeSupportV1,
): Promise<PreparedActivation | undefined> {
  const { policy, slotId, bindingId, serverInstallationId } = active;
  const saved = await loadActivation(database, slotId);
  if (
    !saved ||
    saved.activationId !== active.activationId ||
    saved.bindingId !== bindingId ||
    saved.serverInstallationId !== serverInstallationId
  )
    return;
  const { agenda } = saved;
  if (
    !agenda ||
    !policy ||
    agenda.manifest.manifestVersion !== policy.manifestVersion ||
    agenda.config.configRevision !== policy.configRevision
  )
    return;
  const index = agenda.intervals.findIndex(
    (i) => Date.parse(i.start) <= now && now < Date.parse(i.end),
  );
  if (index < 0) return;
  const interval = agenda.intervals[index]!;
  const { manifest, config } = agenda;
  const plan = planPresentation({
    manifest,
    config,
    selection: interval.selected ?? null,
    at: new Date(now),
    clockOffsetMs: policy.clockOffsetMs,
    nextEvaluationAt: new Date(interval.end),
    support,
  });
  if (plan.compatibility.failures.length)
    throw new Error("Scheduled content is incompatible");
  const prepared = new Map(agenda.claims.map((c) => [c.digest, c]));
  for (const resource of resources(plan)) {
    const claim = prepared.get(resource.digest);
    if (
      !claim ||
      claim.size !== resource.size ||
      claim.mimeType !== resource.mimeType ||
      !(await store.verified(claim))
    )
      throw new Error("Scheduled content is unavailable");
  }
  return commitPlan(
    database,
    { slotId, bindingId, serverInstallationId },
    plan,
    policyFromConfig(
      config,
      plan.selection,
      manifest.manifestVersion,
      policy.clockOffsetMs,
    ),
    active.generation + 1,
    index + 1 < agenda.intervals.length
      ? { ...agenda, intervals: agenda.intervals.slice(index + 1) }
      : undefined,
  );
}
