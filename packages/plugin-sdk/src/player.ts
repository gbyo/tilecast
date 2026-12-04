/**
 * The Shared Runtime half of Plugin API v2: Player plugins.
 *
 * A v2 plugin's `runtime/index.ts` default-exports `definePlayerPlugin(...)`.
 * The Player Plugin Host in the Shared Runtime discovers it when the Runtime
 * is built. Nothing is loaded at run time.
 *
 * A Player plugin is not a renderer. It is activated while the Server sends
 * state for it, it reacts to events, and it asks for the narrow services it
 * needs. Drawing is one service (`player.surface@1`) among others. The host
 * owns lifecycle, state routing, service binding, failure isolation, and
 * disposal. Every service binding belongs to one plugin and is released with
 * it, so a plugin never reads host globals, never touches the content stage,
 * and never outlives its state.
 */
import type {
  RuntimePluginClock,
  SurfaceClaim,
  SurfaceGrant,
  SurfaceSlot,
  TimerHandle,
} from "./runtime.ts";

export type { SurfaceClaim, SurfaceGrant, SurfaceSlot, TimerHandle };

/** A verified media variant a state entry declares. */
export interface PlayerMediaRef {
  readonly assetId: string;
  readonly variantId: string;
}

/** One verified font file of an organization library family. */
export interface PlayerFontFace extends PlayerMediaRef {
  readonly style: "normal" | "italic";
  readonly weightMin: number;
  readonly weightMax: number;
  /** CSS `unicode-range` of a character subset; absent for a whole file. */
  readonly unicodeRange?: string;
}

/** An organization font library family a state entry declares. */
export interface PlayerFontRef {
  readonly id: string;
  readonly family: string;
  readonly faces: readonly PlayerFontFace[];
}

/**
 * One current `plugin_state` entry for the plugin, already validated and
 * filtered to the state types and versions its manifest declares.
 */
export interface PlayerStateEntry<State = Record<string, unknown>> {
  /** Stable identity of the plugin's instance, chosen by the Server plugin. */
  readonly id: string;
  /** A `player.state` type the manifest declares. */
  readonly type: string;
  readonly version: number;
  readonly state: State;
  readonly media: readonly PlayerMediaRef[];
  /** Library font families the Server resolved for this state. */
  readonly fonts: readonly PlayerFontRef[];
  /** Corrected-clock expiry; the host removes the entry when it passes. */
  readonly validUntil: string | null;
}

// ------------------------------------------------------------ services

/** `player.clock@1`. Timers belong to the plugin and end with it. */
export type PlayerClockService = RuntimePluginClock;

/** `player.media@1`. */
export interface PlayerMediaService {
  /**
   * The Player address of a variant that one of the plugin's current state
   * entries declares, or null. Anything else is refused, so a plugin can
   * only show media that the Server delivered and the Player verified.
   */
  url(ref: PlayerMediaRef): string | null;
}

/** A library family the Player registered for CSS. */
export interface PlayerFont {
  /**
   * A generated CSS `font-family` name, safe to use unquoted. Put your own
   * fallback after it: `${font.family}, sans-serif`.
   */
  readonly family: string;
  /**
   * Settles when every face has loaded or failed; it never rejects. Text
   * drawn before then uses the fallback family, so measure again after it.
   */
  readonly ready: Promise<void>;
}

/** `player.fonts@1`. */
export interface PlayerFontsService {
  /**
   * Register an organization library family that one of the plugin's
   * current state entries declares. Returns null for any other family, and
   * for a declared family whose files the Server could not deliver, so the
   * plugin keeps its own fallback face.
   */
  use(fontId: string): PlayerFont | null;
}

/** What owns the screen, as `player.presentation.observe@1` reports it. */
export interface PresentationObservation {
  /**
   * `playing`: presentation content; `sleep`: outside active hours;
   * `status`: a Tilecast status surface (setup, pairing, offline...);
   * `waiting`: nothing has been presented yet.
   */
  readonly mode: "playing" | "sleep" | "status" | "waiting";
  /** The item on screen while playing, or null. */
  readonly item: {
    readonly id: string;
    /** The item kind, for example `image`, `video`, `widget`, or `layout`. */
    readonly kind: string;
    /** Increases for every new occurrence, including a repeat of one item. */
    readonly occurrence: number;
    /** True when the foreground item may play sound. */
    readonly audible: boolean;
  } | null;
}

/** `player.presentation.observe@1`: read-only, never a control channel. */
export interface PresentationObserveService {
  current(): PresentationObservation;
  /**
   * Called after each change. The listener is not called for the current
   * value; read `current()` first. Returns an unsubscribe function.
   */
  subscribe(
    listener: (observation: PresentationObservation) => void,
  ): () => void;
}

/** Host decision for one surface contribution. */
export type PlayerSurfaceGrant = SurfaceGrant;

/**
 * One claim of a surface contribution. Priority orders claims within the
 * contribution's declared tier; the claim cannot name a tier.
 */
export type PlayerSurfaceClaim = SurfaceClaim;

export interface PlayerSurfaceHandle {
  /** The host-owned container of a declared slot. It persists until close. */
  container(slot: SurfaceSlot): HTMLElement;
  /**
   * Replace this contribution's claims: at most one per declared slot.
   * Malformed claims are refused with a diagnostic and lose.
   */
  claim(claims: readonly PlayerSurfaceClaim[]): void;
  /** Release every claim. The containers stay mounted. */
  release(): void;
  /**
   * Leave arbitration and remove the containers after a short exit, so a
   * strip that loses its slot can still slide away. The host also closes
   * handles at disposal.
   */
  close(): void;
}

/** `player.surface@1`. */
export interface PlayerSurfaceService {
  /**
   * Open a visual contribution declared in the manifest's
   * `player.runtime.surfaces`. `render` receives every grant decision.
   * `describe`, when given, is the text a diagnostics or conformance probe
   * reports for a slot the contribution holds. Returns null for an
   * undeclared or already open contribution.
   */
  open(
    contributionId: string,
    render: (grant: PlayerSurfaceGrant) => void,
    describe?: (slot: SurfaceSlot) => string,
  ): PlayerSurfaceHandle | null;
  /** True when motion should be avoided. */
  reducedMotion(): boolean;
  /** 0 freezes motion at a deterministic frame (conformance snapshots). */
  readonly animationScale: number;
}

/**
 * The payload of one event: a small JSON object. The host refuses a payload
 * above {@link PLAYER_EVENT_LIMITS}; it never truncates one.
 */
export type PlayerEventPayload = Readonly<Record<string, unknown>>;

/**
 * Event bounds. Player Core and the Shared Runtime enforce the same values;
 * `packages/player-contracts/fixtures/plugin-events.json` pins them.
 */
export const PLAYER_EVENT_LIMITS = {
  maxPayloadBytes: 2048,
  maxPayloadDepth: 4,
  maxPayloadValues: 64,
} as const;

/**
 * `player.events@1`: ephemeral, typed events between this plugin's native
 * and Shared Runtime parts. Every event is declared in the manifest's
 * `player.events` with a name, a version, and the part that raises it.
 * Delivery is at most once and ends with the plugin. Events never carry
 * configuration or state: that is `plugin_state`.
 */
export interface PlayerEventsService {
  /**
   * Raise an event the manifest declares with `source: "runtime"`. Returns
   * false when the host refuses it: undeclared, outside its bounds, or too
   * many undelivered events.
   */
  emit(name: string, version: number, payload: PlayerEventPayload): boolean;
  /**
   * Receive an event the manifest declares with `source: "native"`.
   * Returns an unsubscribe function, or null for an undeclared event.
   */
  on(
    name: string,
    version: number,
    listener: (payload: PlayerEventPayload) => void,
  ): (() => void) | null;
}

/** The largest encoded report `player.report@1` sends. */
export const PLAYER_REPORT_MAX_BYTES = 2 * 1024;

/**
 * `player.report@1`: one bounded report from this plugin's Player part to
 * its Server part, which receives it in `HandlePlayerReport`. Player Core
 * sends it on the device credential. Delivery is at most once on the
 * Player: a report that cannot be sent is lost, so a report is a fact the
 * Server part can lose, never the only copy of state.
 */
export interface PlayerReportService {
  /**
   * Queue one report: a JSON object of at most `PLAYER_REPORT_MAX_BYTES`
   * once encoded. Returns false when the host refuses it: outside its
   * bounds, or too many unsent reports.
   */
  send(report: Record<string, unknown>): boolean;
}

/** The most items one `player.audio.cue@1` sequence holds. */
export const PLAYER_AUDIO_CUE_MAX_ITEMS = 16;
/** Sequences that wait for each plugin while one plays. */
export const PLAYER_AUDIO_CUE_MAX_WAITING = 4;

/** One sequence for `player.audio.cue@1`. */
export interface PlayerAudioCue {
  /**
   * 1 to 16 audio variants, played one after the other without a gap.
   * Each must be media that one of the plugin's current state entries
   * declares: a plugin asset or the value of a `media_asset` setting.
   */
  readonly items: readonly PlayerMediaRef[];
  /** From 0 to 1. */
  readonly volume: number;
}

/** Why `player.audio.cue@1` refused a sequence. */
export type PlayerAudioCueRefusal =
  /** An item is not media of a current state entry the Player holds. */
  | "audio_item_missing"
  /** The screen is asleep. */
  | "asleep"
  /** The sequence is outside its bounds. */
  | "invalid";

/** How a sequence ended. `dropped` means a newer sequence replaced it while it waited. */
export type PlayerAudioCueEnd = "played" | "failed" | "dropped" | "stopped";

export type PlayerAudioCueResult =
  | { readonly accepted: true; readonly ended: Promise<PlayerAudioCueEnd> }
  | { readonly accepted: false; readonly code: PlayerAudioCueRefusal };

/**
 * `player.audio.cue@1`: a chime, or a spoken call made of recorded phrase
 * and number items. One sequence plays at a time on a screen. A surface of
 * the plugin must show the same information as text while it plays: audio
 * is never the only signal.
 */
export interface PlayerAudioCueService {
  /**
   * Play the sequence once, after the sequences that wait before it. When
   * `PLAYER_AUDIO_CUE_MAX_WAITING` sequences of this plugin already wait,
   * the oldest of them ends as `dropped`.
   */
  cue(sequence: PlayerAudioCue): PlayerAudioCueResult;
}

/**
 * One external presentation the host gave to a provider. The host owns the
 * container, its geometry, its visibility, and its removal.
 */
export interface PresentationProviderSession {
  /** Host-owned element inside the content stage. */
  readonly container: HTMLElement;
  /** The external presentation's session identifier, when it has one. */
  readonly sessionId: string | null;
  /** Bounded parameters the external presentation carries for the provider. */
  readonly parameters: Readonly<Record<string, string | number | boolean>>;
  /**
   * The provider shows its first meaningful frame. The host reports the
   * presentation's evidence only after this call.
   */
  presenting(): void;
  /**
   * The provider cannot continue this session. The host stops it, shows its
   * own fallback, and reports the error.
   */
  fail(reason: string): void;
}

export interface PresentationProviderInstance {
  /** The host ends the session. Release everything the session created. */
  stop?(): void;
  /** Short text a diagnostics or conformance probe reports. */
  describe?(): string;
}

/** One declared presentation provider. */
export interface PresentationProvider {
  /** The host activates the provider for one external presentation. */
  start(
    session: PresentationProviderSession,
  ): PresentationProviderInstance | void;
}

/**
 * `player.presentation.provide@1`. A plugin offers presentation behavior
 * for an external presentation that names it. The host decides when the
 * provider runs, where, and for how long, and falls back when it fails.
 */
export interface PresentationProvideService {
  /**
   * Offer a provider that the manifest declares in
   * `player.runtime.providers`. Returns a function that withdraws it, or
   * null for an undeclared or already offered provider.
   */
  provide(
    providerId: string,
    provider: PresentationProvider,
  ): (() => void) | null;
}

/** Every service this SDK version knows, by `name@version` reference. */
export interface PlayerServiceMap {
  "player.audio.cue@1": PlayerAudioCueService;
  "player.clock@1": PlayerClockService;
  "player.events@1": PlayerEventsService;
  "player.fonts@1": PlayerFontsService;
  "player.media@1": PlayerMediaService;
  "player.presentation.observe@1": PresentationObserveService;
  "player.presentation.provide@1": PresentationProvideService;
  "player.report@1": PlayerReportService;
  "player.surface@1": PlayerSurfaceService;
}

export type PlayerServiceId = keyof PlayerServiceMap;

// ------------------------------------------------------------ lifecycle

/**
 * Required services are always present. Optional services are null when the
 * Player does not offer them; `servicesChanged` reports a change.
 */
export type PlayerServices<
  Required extends PlayerServiceId,
  Optional extends PlayerServiceId,
> = { readonly [K in Required]: PlayerServiceMap[K] } & {
  readonly [K in Optional]: PlayerServiceMap[K] | null;
};

export interface PlayerPluginContext<
  Required extends PlayerServiceId = never,
  Optional extends PlayerServiceId = never,
> {
  readonly pluginId: string;
  readonly services: PlayerServices<Required, Optional>;
  /** False while the Player is outside its active hours. */
  awake(): boolean;
}

/**
 * Event hooks. Every hook is optional: a plugin implements only what it
 * uses. The host calls them one at a time and never from inside another.
 */
export interface PlayerPluginInstance {
  /**
   * The plugin's current state entries changed. Called right after
   * activation and then only when the plugin's own entries change, so a
   * change to another plugin never reaches this one.
   */
  stateChanged?(entries: readonly PlayerStateEntry[]): void;
  /** The Player went to sleep or woke up. */
  awakeChanged?(awake: boolean): void;
  /** An optional service appeared or disappeared. Read context.services. */
  servicesChanged?(): void;
  /** Short text a diagnostics or conformance probe reports. */
  describe?(): string;
  /** Release everything. The host already releases service bindings. */
  dispose?(): void;
}

export interface PlayerPluginDefinition<
  Required extends PlayerServiceId = never,
  Optional extends PlayerServiceId = never,
> {
  /** Must equal the manifest's id. */
  readonly id: string;
  /** Must equal the manifest's player.runtime.services. */
  readonly services: {
    readonly required: readonly Required[];
    readonly optional: readonly Optional[];
  };
  /**
   * Called when the first state entry for the plugin arrives and every
   * required service is available. The instance lives until the plugin has
   * no state, a required service goes away, or it fails.
   */
  activate(
    context: PlayerPluginContext<Required, Optional>,
  ): PlayerPluginInstance | void;
}

/** Identity helper that type-checks a plugin's Player contribution. */
export function definePlayerPlugin<
  const Required extends PlayerServiceId = never,
  const Optional extends PlayerServiceId = never,
>(
  definition: PlayerPluginDefinition<Required, Optional>,
): PlayerPluginDefinition<Required, Optional> {
  return definition;
}

/** The host's view of any definition, whatever services it names. */
export type AnyPlayerPluginDefinition = PlayerPluginDefinition<
  PlayerServiceId,
  PlayerServiceId
>;
