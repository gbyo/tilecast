import {
  planPresentation,
  realizePresentation,
  type Manifest,
  type PlayerConfig,
  type PresentationPlan,
  type PresentationSelection,
} from "@tilecast/player-runtime/projection";
import type {
  PluginsMessage,
  PresentationMessage,
  RuntimeSupportV1,
} from "@tilecast/player-runtime/host-contract";
import type { PlayerAPI } from "./api";
import type { OfflineAgenda, Upcoming } from "./agenda";
import { policyFromConfig } from "./policy";
import {
  commitActivation,
  commitPluginRefresh,
  loadActivation,
  saveAgenda,
  type ActivationFrameResource,
  type PreparedActivation,
} from "./storage/activation";
import { prepareResources } from "./storage/preparation";
import {
  VerifiedStore,
  type ObjectFiles,
  type ObjectIndex,
  type StoreOptions,
} from "./storage/verified-store";

/** The server's answer to what this Screen shows now. It is never evaluated here. */
export interface ServerSelection {
  at: string;
  screenId?: string;
  current?: {
    selected?: PresentationSelection;
    candidates?: { id?: string; schedule?: { start?: string } }[];
    nextEvaluationAt?: string;
    upcoming?: Upcoming[];
    synchronization?: { manifestVersion: number };
  };
}

export interface ReconcileMemory {
  /** The last accepted inputs; an unchanged key needs no new activation. */
  key: string;
  generation: number;
  validUntilMs: number | null;
  clockOffsetMs: number;
  manifestVersion?: number;
  configRevision?: number;
  plan?: PresentationPlan;
}

export interface ReconcileDependencies {
  api: PlayerAPI;
  database: IDBDatabase;
  files: ObjectFiles;
  index: ObjectIndex;
  binding: { slotId: string; bindingId: string; serverInstallationId: string };
  support(): RuntimeSupportV1 | undefined;
  signal: AbortSignal;
  storeOptions: StoreOptions;
  /** A clock step or resume invalidated the last accepted offset. */
  reanchor?: boolean;
  /**
   * Whether a change of content waits for the visitor on the screen. It is
   * asked only about a change that nothing else makes urgent.
   */
  holdsChange?(next: PresentationPlan): boolean;
  /** The profile-wide lock that serializes preparation and restoration. */
  exclusively<T>(run: () => Promise<T>): Promise<T>;
  now?(): number;
}

export type ReconcileResult = {
  upcoming?: Upcoming[];
  config: PlayerConfig;
} & (
  | { changed: false; plan: PresentationPlan; held?: true }
  | {
      changed: true;
      plan: PresentationPlan;
      activation: PreparedActivation;
      /**
       * Only the plugin snapshot changed: the activation ID, generation,
       * presentation, and media and Widget frame grants are the active ones.
       * The host sends only the plugins message.
       */
      pluginOnly?: true;
    }
);

/**
 * Fetches the server's current manifest, configuration and selection, plans
 * the presentation, downloads exactly the resources the plan requires, and
 * commits the activation atomically. Failure at any step leaves the previous
 * activation, its grants and its pins untouched.
 */
export async function reconcileSelection(
  dependencies: ReconcileDependencies,
  memory: ReconcileMemory,
): Promise<ReconcileResult> {
  const { api, binding } = dependencies;
  const now = dependencies.now ?? Date.now;
  const readInputs = async () => {
    const before = now();
    // The manifest request establishes the Screen's manifest state, which the
    // selection read depends on, so it cannot run in parallel with it.
    const manifest = await api.request<Manifest>("/api/v1/player/manifest");
    // Only the manifest round trip brackets its server timestamp.
    const clockOffsetMs =
      Date.parse(manifest.serverTime) - (before + now()) / 2;
    if (!Number.isFinite(clockOffsetMs)) throw new Error("Invalid Server time");
    const [config, selection] = await Promise.all([
      api.request<PlayerConfig>("/api/v1/player/config"),
      api.request<ServerSelection>("/api/v1/player/browser/selection"),
    ]);
    return { manifest, config, selection, clockOffsetMs };
  };
  const isConsistent = ({
    manifest,
    selection,
  }: Awaited<ReturnType<typeof readInputs>>) => {
    const version = selection.current?.synchronization?.manifestVersion;
    return version === undefined || version === manifest.manifestVersion;
  };
  let inputs = await readInputs();
  if (!isConsistent(inputs)) {
    // A change (such as a takeover) between the two requests can name
    // content the older manifest cannot render. Retry before publishing an
    // idle/unavailable surface or ending the playing presentation.
    inputs = await readInputs();
    if (!isConsistent(inputs))
      throw new Error("Manifest changed during selection");
  }
  const { manifest, config, selection, clockOffsetMs } = inputs;
  const upcoming =
    selection.screenId === manifest.screenId &&
    selection.current?.synchronization?.manifestVersion ===
      manifest.manifestVersion
      ? selection.current?.upcoming
      : undefined;
  const winner = selection.current?.selected ?? null;
  // Older Servers include the start in the selected schedule's explanation.
  const selected =
    winner?.source === "schedule" &&
    !winner.playbackAnchor &&
    manifest.syncGroup
      ? {
          ...winner,
          playbackAnchor: selection.current?.candidates?.find(
            (candidate) =>
              candidate.id === winner.selectionId && candidate.schedule,
          )?.schedule?.start,
        }
      : winner;
  const next = selection.current?.nextEvaluationAt;
  const plan = planPresentation({
    manifest,
    config,
    selection: selected,
    at: new Date(selection.at),
    clockOffsetMs,
    nextEvaluationAt: next ? new Date(next) : null,
    support: dependencies.support(),
  });
  const key = JSON.stringify([
    manifest.manifestVersion,
    config.configRevision,
    manifest.syncGroup,
    manifest.viewport,
    manifest.canvas,
    selected,
    plan.requirements.map((requirement) => requirement.digest),
    plan.frameRequirements.map((requirement) => requirement.frameDigest),
    plan.pluginFrameRequirements.map((requirement) => requirement.frameDigest),
  ]);
  const correctedNow = now() + clockOffsetMs;
  if (
    !dependencies.reanchor &&
    key === memory.key &&
    (memory.validUntilMs === null || correctedNow < memory.validUntilMs)
  ) {
    return { changed: false, plan, upcoming, config };
  }
  const limit = Number(config.cache?.["maximumBytes"] ?? 2 * 1024 ** 3);
  const paths = new Map([
    ...plan.requirements.map(
      (requirement) => [requirement.digest, requirement.downloadPath] as const,
    ),
    ...[...plan.frameRequirements, ...plan.pluginFrameRequirements].map(
      (requirement) =>
        [requirement.frameDigest, requirement.downloadPath] as const,
    ),
  ]);
  const pluginFrames = frameResources(plan.pluginFrameRequirements);
  const pluginFrameClaims = pluginFrames.map(({ digest, size, mimeType }) => ({
    digest,
    size,
    mimeType,
  }));
  const remember = () => {
    memory.key = key;
    memory.validUntilMs = plan.validUntil ? plan.validUntil.getTime() : null;
    memory.clockOffsetMs = clockOffsetMs;
    memory.manifestVersion = manifest.manifestVersion;
    memory.configRevision = config.configRevision;
    memory.plan = plan;
  };
  const prepare = (store: VerifiedStore, wanted: typeof pluginFrameClaims) =>
    prepareResources(store, dependencies.index, wanted, (claim) =>
      api.media(paths.get(claim.digest)!, dependencies.signal),
    );
  const openStore = async () => {
    // An obsolete forecast must never crowd out current playback. Drop
    // only its future pins, retaining the active grants through replacement.
    const saved = await loadActivation(dependencies.database, binding.slotId);
    if (
      saved?.agenda &&
      saved.bindingId === binding.bindingId &&
      saved.serverInstallationId === binding.serverInstallationId
    ) {
      await saveAgenda(dependencies.database, saved, undefined);
    }
    const store = new VerifiedStore(
      dependencies.index,
      dependencies.files,
      limit,
      now,
      dependencies.storeOptions,
    );
    await store.reconcile();
    return store;
  };

  const claims = [
    ...plan.requirements.map((requirement) => ({
      digest: requirement.digest,
      size: requirement.size,
      mimeType: requirement.mimeType,
    })),
    ...plan.frameRequirements.map((requirement) => ({
      digest: requirement.frameDigest,
      size: requirement.size,
      mimeType: "text/html",
    })),
    ...pluginFrameClaims,
  ];
  const policy = policyFromConfig(
    config,
    plan.selection,
    manifest.manifestVersion,
    clockOffsetMs,
  );

  // A revision that changed only the plugin snapshot keeps the presentation
  // activation (docs/player-core.md, plugin-only refresh): the video and
  // the synchronized timeline do not restart, and mounted plugin frames
  // receive the new state without a new fetch.
  // An empty key requires full activation after eviction or loss of authority.
  const loaded =
    memory.key && memory.plan
      ? await loadActivation(dependencies.database, binding.slotId)
      : undefined;
  const active =
    loaded?.bindingId === binding.bindingId &&
    loaded.serverInstallationId === binding.serverInstallationId
      ? loaded
      : undefined;
  const plugins =
    active &&
    memory.plan &&
    !(dependencies.reanchor && active.presentation.timing)
      ? pluginOnlyMessage(
          memory.plan,
          memory.configRevision,
          plan,
          config,
          active,
        )
      : null;
  if (active && plugins) {
    const refreshed = await dependencies.exclusively(async () => {
      // Recheck retained objects under the same lock. Storage can be evicted
      // between the periodic integrity check and this revision.
      const release = await prepare(await openStore(), claims);
      try {
        return await commitPluginRefresh(
          dependencies.database,
          active,
          pluginFrames,
          (bindings) => ({
            ...plugins,
            ...(bindings.length ? { pluginFrames: bindings } : {}),
          }),
          policy,
        );
      } finally {
        await release();
      }
    });
    remember();
    return {
      changed: true,
      plan,
      upcoming,
      config,
      activation: refreshed,
      pluginOnly: true,
    };
  }
  // Without an accepted key, with a new clock anchor or configuration, or
  // with expired content, the active activation is not a valid one to stay on.
  if (
    memory.key &&
    !dependencies.reanchor &&
    memory.configRevision === config.configRevision &&
    !(memory.plan && contentExpired(memory.plan, correctedNow)) &&
    dependencies.holdsChange?.(plan)
  )
    return { changed: false, held: true, plan, config };
  const result = await dependencies.exclusively(async () => {
    const release = await prepare(await openStore(), claims);
    try {
      const generation = memory.generation + 1;
      const activation = await commitPlan(
        dependencies.database,
        binding,
        plan,
        policy,
        generation,
      );
      memory.generation = generation;
      return { activation };
    } finally {
      await release();
    }
  });
  remember();
  return { changed: true, plan, upcoming, config, ...result };
}

/**
 * Whether the availability of any media the plan shows, or of an item in a
 * Playlist that a visitor can open, has ended.
 */
function contentExpired(plan: PresentationPlan, at: number): boolean {
  const required = new Set(
    plan.requirements.map(({ assetId, variantId }) => assetId + variantId),
  );
  const ended = ({ expiresAt }: { expiresAt?: string | null }) =>
    Boolean(expiresAt) && Date.parse(expiresAt!) <= at;
  return (
    plan.linkedWindows.some(ended) ||
    plan.input.manifest.assets.some(
      (asset) => ended(asset) && required.has(asset.assetId + asset.variantId),
    )
  );
}

/** The manifest fields a plugin-only revision may change. */
function withoutPluginFields(manifest: Manifest): Record<string, unknown> {
  const {
    plugins: _plugins,
    manifestVersion: _version,
    generatedAt: _generated,
    serverTime: _server,
    ...rest
  } = manifest as unknown as Record<string, unknown>;
  void [_plugins, _version, _generated, _server];
  return rest;
}

const same = (left: unknown, right: unknown) =>
  JSON.stringify(left) === JSON.stringify(right);

/**
 * The new plugins message when `next` changes only the plugin snapshot of
 * the active activation, otherwise null. Follows the Player Core rule: the
 * full manifest is equal apart from `plugins`, `manifestVersion`,
 * `generatedAt`, and `serverTime`; configuration, selection, and the media
 * and Widget frame requirements are equal; and the complete presentation,
 * realized with the active grants, equals the active presentation.
 */
export function pluginOnlyMessage(
  previous: PresentationPlan,
  previousConfigRevision: number | undefined,
  next: PresentationPlan,
  config: PlayerConfig,
  active: PreparedActivation,
): PluginsMessage | null {
  const activation = active.presentation.activation;
  if (
    !activation ||
    previousConfigRevision === undefined ||
    previousConfigRevision !== config.configRevision ||
    !same(
      withoutPluginFields(previous.input.manifest),
      withoutPluginFields(next.input.manifest),
    ) ||
    !same(previous.input.selection ?? null, next.input.selection ?? null) ||
    !same(previous.requirements, next.requirements) ||
    !same(previous.frameRequirements, next.frameRequirements)
  )
    return null;
  const projection = active.presentation.projection;
  const media = projection?.media ?? active.plugins.media ?? [];
  let realized: ReturnType<typeof realizePresentation>;
  try {
    realized = realizePresentation(
      next,
      media,
      projection?.widgetFrames ?? [],
      activation,
    );
  } catch {
    return null;
  }
  const comparable = (message: PresentationMessage) => {
    const {
      manifest: _manifest,
      clockOffsetMs: _offset,
      ...rest
    } = message.projection ??
    ({} as NonNullable<PresentationMessage["projection"]>);
    void [_manifest, _offset];
    // The timeline advances monotonically after activation. A new network
    // sample alone must not restart it on a plugin-only revision.
    const timing = message.timing && { ...message.timing, clockOffsetMs: 0 };
    return [message.presentation, message.activation, timing, rest];
  };
  if (!same(comparable(realized.presentation), comparable(active.presentation)))
    return null;
  return realized.plugins;
}

function frameResources(
  requirements: PresentationPlan["frameRequirements"],
): ActivationFrameResource[] {
  return requirements.map(
    ({ packageId, packageDigest, frameDigest, size }) => ({
      packageId,
      packageDigest,
      frameDigest,
      digest: frameDigest,
      size,
      mimeType: "text/html",
    }),
  );
}

/** Online and prepared offline selections use identical grants and Runtime projection. */
export async function commitPlan(
  database: IDBDatabase,
  binding: ReconcileDependencies["binding"],
  plan: PresentationPlan,
  policy: ReturnType<typeof policyFromConfig>,
  generation: number,
  agenda?: OfflineAgenda,
) {
  const activationId = crypto.randomUUID();
  return commitActivation(
    database,
    {
      ...binding,
      activationId,
      generation,
      // The accepted rest policy and the server's selection commit with
      // the activation, so a restart without the server reads both.
      policy,
      resources: plan.requirements.map((requirement) => ({
        assetId: requirement.assetId,
        variantId: requirement.variantId,
        digest: requirement.digest,
        size: requirement.size,
        mimeType: requirement.mimeType,
      })),
      frames: frameResources(plan.frameRequirements),
      pluginFrames: frameResources(plan.pluginFrameRequirements),
      agenda,
    },
    (media, frames, bindings) => {
      const realized = realizePresentation(plan, media, frames, {
        activationId,
        generation,
      });
      return {
        presentation: realized.presentation,
        plugins: {
          ...realized.plugins,
          ...(bindings.length ? { pluginFrames: bindings } : {}),
        },
      };
    },
  );
}
