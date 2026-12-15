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

const windowMs = 30 * 60_000;

/** Validate the interval chain before any speculative resource fetch. */
export function validateIntervals(
  intervals: Upcoming[],
  next: number,
  evaluated: number,
) {
  if (
    !Array.isArray(intervals) ||
    intervals.length === 0 ||
    intervals.length > 16 ||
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
      until > evaluated + windowMs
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
  const future: ReturnType<typeof resources> = [];
  const intervals: Upcoming[] = [];
  for (const interval of upcoming) {
    let start = Date.parse(interval.start);
    const end = Date.parse(interval.end);
    while (start < end) {
      // Availability windows can split a single Server selection.
      if (intervals.length === 32) return;
      const next = planPresentation({
        ...input,
        selection: interval.selected ?? null,
        at: new Date(start),
        nextEvaluationAt: new Date(end),
      });
      if (next.compatibility.failures.length) return;
      const until = Math.min(end, next.validUntil?.getTime() ?? end);
      if (!(until > start)) return;
      intervals.push({
        ...interval,
        start: new Date(start).toISOString(),
        end: new Date(until).toISOString(),
      });
      future.push(...resources(next));
      start = until;
    }
  }
  const paths = new Map(future.map((r) => [r.digest, r.downloadPath]));
  const claims = future.map(({ digest, size, mimeType }) => ({
    digest,
    size,
    mimeType,
  }));
  const release = await prepareResources(
    store,
    index,
    [...resources(plan), ...claims],
    (claim) => {
      const path = paths.get(claim.digest);
      if (!path) throw new Error("Current playback object missing");
      return download(path);
    },
  );
  try {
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
    await release();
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
