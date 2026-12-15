import type {
  PluginFrameBindingV1,
  PresentationMessage,
  PluginsMessage,
} from "@tilecast/player-runtime/host-contract";
import type { OfflineAgenda } from "../agenda";
import type { SelectionFacts } from "@tilecast/player-runtime/projection";
import { completed, read, result } from "./database";
import type { ResourceClaim, VerifiedObject } from "./verified-store";

export interface ActivationResource extends ResourceClaim {
  assetId: string;
  variantId: string;
}

export interface ActivationFrameResource extends ResourceClaim {
  packageId: string;
  packageDigest: string;
  frameDigest: string;
}

/**
 * What a restarted browser needs to behave correctly without the server: the
 * server's own selection facts for the content, and the few accepted
 * configuration values the rest policy reads. It commits and is discarded
 * with its activation, so it can never describe different content.
 */
export interface ActivationPolicy {
  configRevision: number;
  manifestVersion: number | undefined;
  /** The server's selection facts. Null when nothing is selected. */
  selection: SelectionFacts | null;
  /** Only the `power` values the active-hours policy reads. */
  power: Record<string, unknown>;
  /** Only the `branding` values the rest surface uses. */
  branding: Record<string, unknown>;
  /** Corrected-minus-device wall offset when the policy was accepted. */
  clockOffsetMs: number;
}

export interface PreparedActivation {
  slotId: string;
  bindingId: string;
  serverInstallationId: string;
  generation: number;
  activationId: string;
  resources: ActivationResource[];
  /**
   * Exactly the sandbox frames the activation's Widgets requested.
   * Absent only on an activation committed before frames existed.
   */
  frames?: ActivationFrameResource[];
  /**
   * The verified external Plugin surface frames of the plugin snapshot.
   * Their grants are independent of media and Widget frame grants, and a
   * plugin-only refresh replaces them without a new activation.
   */
  pluginFrames?: ActivationFrameResource[];
  presentation: PresentationMessage;
  plugins: PluginsMessage;
  /** Absent only on an activation committed before the policy existed. */
  policy?: ActivationPolicy;
  /** Pinned for future selections, without a live grant. */
  agenda?: OfflineAgenda;
}

/**
 * `trustedAt` records that this page load verified the object behind the
 * grant. Restoration clears it before it rehashes and sets it afterward; a
 * grant without it authorizes nothing.
 */
export interface MediaGrant {
  slotId: string;
  bindingId: string;
  activationId: string;
  generation: number;
  digest: string;
  size: number;
  mimeType: string;
  trustedAt?: number;
  /**
   * Which route may serve this grant. Absent only on a grant minted
   * before frames existed, which is always media. A media grant never
   * serves the frame route and a frame grant never serves media: the
   * usage is pinned at mint time, not negotiated per request.
   */
  kind?: "media" | "frame" | "plugin-frame";
}

/**
 * An activation before its media grants exist. Presentation and plugin
 * messages are produced inside the commit, once every grant has a URI.
 */
export type PendingActivation = Omit<
  PreparedActivation,
  "presentation" | "plugins"
> &
  Partial<Pick<PreparedActivation, "presentation" | "plugins">>;

/** What a commit publishes to the Runtime once every media grant exists. */
export interface PublishedMessages {
  presentation: PresentationMessage;
  plugins: PluginsMessage;
}

/**
 * Runs under the profile CAS Web Lock after all files are reverified.
 * Required-object pins, media and frame grants, and active metadata
 * commit together.
 */
export async function commitActivation(
  database: IDBDatabase,
  activation: PendingActivation,
  publish?: (
    media: NonNullable<PresentationMessage["projection"]>["media"],
    frames: Exclude<
      NonNullable<PresentationMessage["projection"]>["widgetFrames"],
      undefined
    >,
    pluginFrames: PluginFrameBindingV1[],
  ) => PublishedMessages,
): Promise<PreparedActivation> {
  const transaction = database.transaction(
    ["objects", "activations", "grants"],
    "readwrite",
    { durability: "strict" },
  );
  const done = completed(transaction);
  try {
    const objects = transaction.objectStore("objects");
    const stored: VerifiedObject[] = await result(objects.getAll());
    const byDigest = new Map(stored.map((object) => [object.digest, object]));
    for (const claim of activation.resources) {
      const object = byDigest.get(claim.digest);
      if (
        !object ||
        object.size !== claim.size ||
        object.mimeType !== claim.mimeType
      ) {
        throw new Error("Activation requires unprepared media");
      }
    }
    const frames = activation.frames ?? [];
    const pluginFrames = activation.pluginFrames ?? [];
    requireFrames(byDigest, [...frames, ...pluginFrames]);
    const pin = `active:${activation.slotId}`;
    const required = new Set(
      [
        ...activation.resources,
        ...frames,
        ...pluginFrames,
        ...(activation.agenda?.claims ?? []),
      ].map((resource) => resource.digest),
    );
    for (const object of stored) {
      const pins = object.pins.filter((owner) => owner !== pin);
      if (required.has(object.digest)) pins.push(pin);
      objects.put({ ...object, pins }, object.digest);
    }
    const grants = transaction.objectStore("grants");
    const oldGrants: IDBValidKey[] = await result(grants.getAllKeys());
    for (const key of oldGrants) {
      const grant: MediaGrant = await result(grants.get(key));
      if (grant.slotId === activation.slotId) grants.delete(key);
    }
    // Every resource was downloaded and hashed, or rehashed, under the CAS
    // lock immediately before this transaction.
    const mint = (
      route: GrantRoute,
      digest: string,
      size: number,
      mimeType: string,
    ): string =>
      mintGrant(grants, activation, route, { digest, size, mimeType });
    const media = activation.resources.map((resource) => ({
      assetId: resource.assetId,
      variantId: resource.variantId,
      uri: mint("media", resource.digest, resource.size, resource.mimeType),
    }));
    const widgetFrames = frames.map((resource) => ({
      packageId: resource.packageId,
      packageDigest: resource.packageDigest,
      frameDigest: resource.frameDigest,
      uri: mint(
        "widget-frame",
        resource.digest,
        resource.size,
        resource.mimeType,
      ),
    }));
    const pluginFrameBindings = pluginFrames.map((resource) => ({
      packageId: resource.packageId,
      packageDigest: resource.packageDigest,
      frameDigest: resource.frameDigest,
      uri: mint(
        "plugin-frame",
        resource.digest,
        resource.size,
        resource.mimeType,
      ),
    }));
    // Projection and plugins receive the same authorized table. Top-level
    // media item sources are mapped by the shared projection adapter at boot.
    const { presentation, plugins } = activation;
    if (!publish && (!presentation || !plugins))
      throw new Error("Activation has nothing to publish");
    const messages: PublishedMessages = publish
      ? publish(media, widgetFrames, pluginFrameBindings)
      : {
          presentation: {
            ...presentation!,
            ...(presentation!.projection
              ? {
                  projection: {
                    ...presentation!.projection,
                    media,
                    ...(widgetFrames.length ? { widgetFrames } : {}),
                  },
                }
              : {}),
          },
          plugins: {
            ...plugins!,
            media,
            ...(pluginFrameBindings.length
              ? { pluginFrames: pluginFrameBindings }
              : {}),
          },
        };
    const published: PreparedActivation = {
      ...activation,
      ...messages,
    };
    transaction.objectStore("activations").put(published, activation.slotId);
    await done;
    return published;
  } catch (error) {
    try {
      transaction.abort();
    } catch {
      /* Already aborted by IndexedDB. */
    }
    await done.catch(() => undefined);
    throw error;
  }
}

type GrantRoute = "media" | "widget-frame" | "plugin-frame";

const GRANT_KIND: Record<GrantRoute, NonNullable<MediaGrant["kind"]>> = {
  media: "media",
  "widget-frame": "frame",
  "plugin-frame": "plugin-frame",
};

function requireFrames(
  byDigest: Map<string, VerifiedObject>,
  frames: readonly ResourceClaim[],
): void {
  for (const claim of frames) {
    const object = byDigest.get(claim.digest);
    if (
      !object ||
      object.size !== claim.size ||
      object.mimeType !== claim.mimeType
    ) {
      throw new Error("Activation requires an unprepared frame");
    }
  }
}

function mintGrant(
  grants: IDBObjectStore,
  activation: Pick<
    PreparedActivation,
    "slotId" | "bindingId" | "activationId" | "generation"
  >,
  route: GrantRoute,
  object: ResourceClaim,
): string {
  const uri = `/player/${route}/${activation.generation}/${crypto.randomUUID()}`;
  const grant: MediaGrant = {
    slotId: activation.slotId,
    bindingId: activation.bindingId,
    activationId: activation.activationId,
    generation: activation.generation,
    digest: object.digest,
    size: object.size,
    mimeType: object.mimeType,
    kind: GRANT_KIND[route],
    trustedAt: Date.now(),
  };
  grants.put(grant, uri);
  return uri;
}

const frameKey = (frame: {
  packageId: string;
  packageDigest: string;
  frameDigest: string;
}) => JSON.stringify([frame.packageId, frame.packageDigest, frame.frameDigest]);

/**
 * Replaces only the plugin snapshot of the slot's active activation: the
 * plugin message, the plugin frames, and their grants. The activation ID,
 * generation, presentation, media grants, and Widget frame grants stay. A
 * plugin frame whose package and frame digests did not change keeps its
 * grant URI, so the Runtime keeps the mounted frame and only sends it the
 * new state. Runs under the profile CAS Web Lock after every plugin frame
 * was reverified. Throws, and changes nothing, when the active activation
 * is not `expected`.
 */
export async function commitPluginRefresh(
  database: IDBDatabase,
  expected: Pick<
    PreparedActivation,
    "slotId" | "bindingId" | "activationId" | "generation"
  >,
  pluginFrames: ActivationFrameResource[],
  plugins: (frames: PluginFrameBindingV1[]) => PluginsMessage,
  policy?: ActivationPolicy,
): Promise<PreparedActivation> {
  const transaction = database.transaction(
    ["objects", "activations", "grants"],
    "readwrite",
    { durability: "strict" },
  );
  const done = completed(transaction);
  try {
    const activations = transaction.objectStore("activations");
    const active: PreparedActivation | undefined = await result(
      activations.get(expected.slotId),
    );
    if (
      !active ||
      active.activationId !== expected.activationId ||
      active.generation !== expected.generation ||
      active.bindingId !== expected.bindingId
    )
      throw new Error("Active activation changed during plugin refresh");
    const objects = transaction.objectStore("objects");
    const stored: VerifiedObject[] = await result(objects.getAll());
    const byDigest = new Map(stored.map((object) => [object.digest, object]));
    requireFrames(byDigest, pluginFrames);

    const grants = transaction.objectStore("grants");
    const keys: IDBValidKey[] = await result(grants.getAllKeys());
    const kept = new Map<string, string>();
    const previous = new Map(
      (active.plugins.pluginFrames ?? []).map((binding) => [
        binding.uri,
        frameKey(binding),
      ]),
    );
    const wanted = new Set(pluginFrames.map(frameKey));
    for (const key of keys) {
      const grant: MediaGrant = await result(grants.get(key));
      if (
        grant.slotId !== active.slotId ||
        grant.activationId !== active.activationId ||
        grant.kind !== "plugin-frame"
      )
        continue;
      const identity = previous.get(String(key));
      if (identity && wanted.has(identity) && !kept.has(identity))
        kept.set(identity, String(key));
      else grants.delete(key);
    }
    const bindings = pluginFrames.map((resource) => ({
      packageId: resource.packageId,
      packageDigest: resource.packageDigest,
      frameDigest: resource.frameDigest,
      uri:
        kept.get(frameKey(resource)) ??
        mintGrant(grants, active, "plugin-frame", resource),
    }));

    const pin = `active:${active.slotId}`;
    const required = new Set(
      [...active.resources, ...(active.frames ?? []), ...pluginFrames].map(
        (resource) => resource.digest,
      ),
    );
    for (const object of stored) {
      const pins = object.pins.filter((owner) => owner !== pin);
      if (required.has(object.digest)) pins.push(pin);
      objects.put({ ...object, pins }, object.digest);
    }
    const published: PreparedActivation = {
      ...active,
      agenda: undefined,
      ...(policy && active.presentation.timing
        ? {
            presentation: {
              ...active.presentation,
              timing: {
                ...active.presentation.timing,
                clockOffsetMs: policy.clockOffsetMs,
              },
            },
          }
        : {}),
      ...(policy ? { policy } : {}),
      pluginFrames,
      plugins: plugins(bindings),
    };
    activations.put(published, active.slotId);
    await done;
    return published;
  } catch (error) {
    try {
      transaction.abort();
    } catch {
      /* Already aborted by IndexedDB. */
    }
    await done.catch(() => undefined);
    throw error;
  }
}

/** Binding validity is also checked by the request's live Browser Host. */
export async function activeGrant(
  database: IDBDatabase,
  uri: string,
): Promise<MediaGrant | undefined> {
  const transaction = database.transaction(["grants", "activations"]);
  const grant: MediaGrant | undefined = await result(
    transaction.objectStore("grants").get(uri),
  );
  if (!grant) return undefined;
  const active: PreparedActivation | undefined = await result(
    transaction.objectStore("activations").get(grant.slotId),
  );
  if (
    !grant.trustedAt ||
    active?.activationId !== grant.activationId ||
    active.generation !== grant.generation ||
    active.bindingId !== grant.bindingId
  )
    return undefined;
  return grant;
}

/**
 * Marks every grant of the slot's active activation trusted or untrusted. A
 * new page load untrusts first, rehashes each object, then trusts again.
 */
export async function setActivationTrust(
  database: IDBDatabase,
  slotId: string,
  activationId: string,
  trusted: boolean,
): Promise<void> {
  const transaction = database.transaction(["grants"], "readwrite", {
    durability: "strict",
  });
  const done = completed(transaction);
  const grants = transaction.objectStore("grants");
  const keys: IDBValidKey[] = await result(grants.getAllKeys());
  for (const key of keys) {
    const grant: MediaGrant = await result(grants.get(key));
    if (grant.slotId !== slotId || grant.activationId !== activationId)
      continue;
    const { trustedAt: _previous, ...rest } = grant;
    void _previous;
    grants.put(trusted ? { ...rest, trustedAt: Date.now() } : rest, key);
  }
  await done;
}

/**
 * Forgets a slot's active activation: the activation record, its grants and
 * its pins. Used when the server says the binding is no longer valid, so a
 * later offline start cannot show content the server withdrew.
 */
export async function discardActivation(
  database: IDBDatabase,
  slotId: string,
): Promise<void> {
  const transaction = database.transaction(
    ["objects", "activations", "grants"],
    "readwrite",
    { durability: "strict" },
  );
  const done = completed(transaction);
  const grants = transaction.objectStore("grants");
  const keys: IDBValidKey[] = await result(grants.getAllKeys());
  for (const key of keys) {
    const grant: MediaGrant = await result(grants.get(key));
    if (grant.slotId === slotId) grants.delete(key);
  }
  const objects = transaction.objectStore("objects");
  const stored: VerifiedObject[] = await result(objects.getAll());
  const pin = `active:${slotId}`;
  for (const object of stored)
    if (object.pins.includes(pin))
      objects.put(
        { ...object, pins: object.pins.filter((owner) => owner !== pin) },
        object.digest,
      );
  transaction.objectStore("activations").delete(slotId);
  await done;
}

export function loadActivation(
  database: IDBDatabase,
  slotId: string,
): Promise<PreparedActivation | undefined> {
  return read(database, "activations", slotId);
}

/** Attach verified future objects without granting them to the current presentation. */
export async function saveAgenda(
  database: IDBDatabase,
  expected: PreparedActivation,
  agenda: OfflineAgenda | undefined,
) {
  const transaction = database.transaction(
    ["objects", "activations"],
    "readwrite",
    { durability: "strict" },
  );
  const done = completed(transaction);
  try {
    const activations = transaction.objectStore("activations");
    const active: PreparedActivation | undefined = await result(
      activations.get(expected.slotId),
    );
    if (
      !active ||
      active.activationId !== expected.activationId ||
      active.bindingId !== expected.bindingId ||
      active.serverInstallationId !== expected.serverInstallationId ||
      active.policy?.manifestVersion !== expected.policy?.manifestVersion ||
      active.policy?.configRevision !== expected.policy?.configRevision ||
      (agenda &&
        (active.policy?.manifestVersion !== agenda.manifest.manifestVersion ||
          active.policy?.configRevision !== agenda.config.configRevision))
    )
      throw new Error("Playback changed during schedule preparation");
    const objects = transaction.objectStore("objects");
    const pin = `active:${active.slotId}`;
    const required = new Set(
      [
        ...active.resources,
        ...(active.frames ?? []),
        ...(active.pluginFrames ?? []),
        ...(agenda?.claims ?? []),
      ].map((item) => item.digest),
    );
    const stored: VerifiedObject[] = await result(objects.getAll());
    for (const object of stored) {
      const pins = object.pins.filter((owner) => owner !== pin);
      if (required.delete(object.digest)) pins.push(pin);
      objects.put({ ...object, pins }, object.digest);
    }
    if (agenda && required.size) throw new Error("Missing scheduled content");
    activations.put({ ...active, agenda }, active.slotId);
    await done;
  } catch (error) {
    try {
      transaction.abort();
    } catch {
      /* already aborted */
    }
    await done.catch(() => undefined);
    throw error;
  }
}
