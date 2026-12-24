/**
 * TilecastRuntimeHostV1 — the one contract between the shared Tilecast Player
 * Runtime and the process that hosts it (the Electron player, the WPE
 * renderer, the conformance fixture host, and any future host).
 *
 * The host exposes exactly one object, `globalThis.tilecastRuntimeHost`, with
 * the members below. There is no generic message or native-invocation escape
 * hatch: every capability is a named, typed member, and optional members are
 * gated by `capabilities`, never by the host's name.
 *
 * Everything that crosses this boundary is data. The runtime never receives a
 * credential, a filesystem path, a server response or an executable. Media is
 * addressed only by URIs the host has already authorized.
 *
 * This file has no runtime dependencies so hosts that run in Node (the Electron
 * main process and preload) can share the exact types.
 */
import type { LayoutCrop } from "../views/layout-effects";
import type {
  InteractionAction,
  WayBackCorner,
} from "@tilecast/presentation-model";

export const RUNTIME_HOST_CONTRACT_VERSION = 1 as const;

/** The global name a host publishes its implementation under. */
export const RUNTIME_HOST_GLOBAL = "tilecastRuntimeHost" as const;

// ------------------------------------------------------------ capabilities

/**
 * How remote web content can be shown. Remote content never runs inside the
 * trusted runtime document; each mechanism names an isolated surface the host
 * owns. `null` means websites and YouTube are not available on this host.
 */
export type RemoteWebMechanism =
  /** Electron `<webview>` in its own partitioned, sandboxed session. */
  | "electron-webview"
  /**
   * An isolated host-owned web surface behind the typed `remoteWeb` members.
   * The host returns a render target: a media URI the runtime composites
   * itself (WPE), a host layer the runtime positions (a native view), or
   * a same-origin frame document the runtime places in its own layout (a
   * browser). Behavior follows the target, never the host's name.
   */
  | "host-view";

/** The animated Tilecast logo that bounces outside active hours. */
export type OutsideHoursLogoV1 = "cast" | "pulse";

export interface RuntimeCapabilitiesV1 {
  /** Remote websites and YouTube, or `null` when they cannot be isolated. */
  readonly remoteWeb: RemoteWebMechanism | null;
  /** The host supplies shared-timeline anchors for synchronized groups. */
  readonly synchronizedPlayback: boolean;
  /** `setup.submitServerUrl` is available. */
  readonly setup: boolean;
  /**
   * The setup presentation can carry `phoneSetup`, and
   * `setup.resumePhoneSetup` is available. Absent means unavailable.
   */
  readonly phoneSetup?: boolean;
  /** `discovery.list` and `discovered-server` messages are available. */
  readonly discovery: boolean;
  /**
   * The host serves verified sandbox frames for package-contributed
   * Widgets. Absent means unavailable: the runtime then never reports
   * the frame execution ABI.
   */
  readonly externalFrames?: boolean;
  /** Verified plugin frames, isolated bridges and refused child navigation. */
  readonly externalPluginFrames?: boolean;
  /**
   * The host forwards Plugin API v2 `plugin_state` entries in `plugins`
   * messages, with grants for the media they declare. Absent means
   * unavailable: the runtime then never reports the v2 plugin host.
   */
  readonly pluginState?: boolean;
  /**
   * The host serves plugin media at `tcmedia://variant/<asset>/<variant>`
   * and authorizes each load against the current plugin state, so the
   * runtime may address a declared variant by identity. A host that sends
   * explicit `media` bindings or supplies `media.resolve` leaves this unset.
   */
  readonly variantMedia?: boolean;
  /**
   * The host carries Plugin API v2 events between a plugin's native and
   * Shared Runtime parts: it sends `plugin-event` messages and provides
   * `pluginEvents.emit`. Absent means unavailable: the runtime then never
   * reports `player.events`.
   */
  readonly pluginEvents?: boolean;
  /**
   * Where a served frame's sandbox comes from. `attribute` sets the
   * iframe sandbox attribute; `response` navigates bare and takes the
   * sandbox from the response `sandbox` directive, for hosts whose
   * serving layer only sees bare navigations: a browser service
   * worker never sees a sandboxed iframe's navigation. Absent means
   * `attribute`.
   */
  readonly externalFrameSandbox?: "attribute" | "response";
  /**
   * How a served frame receives its granted media. `blob`: the Runtime
   * reads each granted URI in its own document and the frame mints an
   * object URL for the bytes, for hosts whose media route an opaque frame
   * cannot reach (a browser service worker never controls a sandboxed
   * document). Absent means `uri`: the frame loads the granted URI.
   */
  readonly externalFrameMedia?: "uri" | "blob";
  /**
   * The animated logo for the "Bouncing logo" display. Absent, or any value
   * the runtime does not know, means `"cast"`.
   */
  readonly outsideHoursLogo?: OutsideHoursLogoV1;
  /**
   * The host relays a connected AirPlay sender's stream to
   * `tcpresent://cap/<sourceId>`, and the runtime shows it in the
   * external-presentation view. Absent means unavailable: the external
   * receiver then owns the screen while a sender is connected.
   */
  readonly externalPresentationVideo?: boolean;
  /**
   * The host delivers visitor input to this document, keeps an ordinary
   * content change until a visitor session ends, and provides
   * `interaction.reportSession`. Absent means unavailable: an interactive
   * Layout is then display-only and the runtime never reports
   * `interaction.session`.
   */
  readonly interaction?: boolean;
}

/** Diagnostics only. Behavior must never branch on these values. */
export interface RuntimeHostInfoV1 {
  readonly host: string;
  readonly hostVersion: string;
  readonly engine: string;
  readonly engineVersion: string;
}

// ------------------------------------------------------------ presentations

/** Opaque identity of one activation; echoed back on every report. */
export interface ActivationRefV1 {
  readonly activationId: string;
  readonly generation: number;
}

export type FitMode = string;

export interface RuntimeViewport {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  order: number;
  canvasWidth: number;
  canvasHeight: number;
}

export interface RuntimeWebsiteConfig {
  loadTimeoutSeconds: number;
  refreshIntervalSeconds: number | null;
  zoomPercent: number;
  javascriptEnabled: boolean;
  domStorageEnabled: boolean;
  cookiePolicy: string;
  reloadPolicy: string;
  customUserAgent: string;
  scrollX: number;
  scrollY: number;
  backgroundColor: string;
  failureBehavior: string;
  fallbackSrc: string | null;
  allowedHosts: string[];
}

/** Compatibility render tree (see compat/render-tree). */
// ------------------------------------------------------------ remote web

export type RemoteWebCookiePolicyV1 =
  "disabled" | "first_party" | "first_and_third_party";

/** A remote page. The host enforces all of it; nothing here is a header. */
export interface RemoteWebPageContentV1 {
  kind: "page";
  url: string;
  /** Only the trusted runtime expands deferred clock tokens on mount. */
  clockTemplate?: boolean;
  /** Exact host names; the host refuses main-frame documents elsewhere. */
  allowedHosts: string[];
  javascriptEnabled: boolean;
  domStorageEnabled: boolean;
  cookiePolicy: RemoteWebCookiePolicyV1;
  /** Empty for the engine default. */
  userAgent: string;
  zoomPercent: number;
  scrollX: number;
  scrollY: number;
  backgroundColor: string;
}

/**
 * A YouTube video or playlist in the host's own player wrapper, with the
 * documented embed settings only. Exactly one of `videoId`, `playlistId`.
 */
export interface RemoteWebYouTubeContentV1 {
  kind: "youtube";
  videoId: string | null;
  playlistId: string | null;
  startSeconds: number;
  endSeconds: number | null;
  loop: boolean;
  /** The author's mute; the runtime's audio decision is `setMuted`. */
  muted: boolean;
  /** 0 to 100, applied by the player. */
  volume: number;
  captions: boolean;
  captionLanguage: string;
  controls: boolean;
}

export type RemoteWebContentV1 =
  RemoteWebPageContentV1 | RemoteWebYouTubeContentV1;

/**
 * Where the surface is, in CSS pixels of the trusted document's viewport,
 * and the device pixel ratio. A media-URI host needs only the size; a
 * host-layer host places its view here.
 */
export interface RemoteWebViewportV1 {
  x: number;
  y: number;
  width: number;
  height: number;
  deviceScale: number;
}

export interface RemoteWebSurfaceSpecV1 {
  /** Chosen by the runtime: [a-z0-9-]{1,48}, unique while the surface lives. */
  surfaceId: string;
  content: RemoteWebContentV1;
  viewport: RemoteWebViewportV1;
  muted: boolean;
  visible: boolean;
}

/**
 * How the runtime shows a created surface:
 *   - `media-uri`: an opaque URI the runtime puts in a <video> of its own
 *     DOM, so Layout clipping, transitions and preview capture apply;
 *   - `host-layer`: the host shows its own view at the viewport the runtime
 *     sends;
 *   - `frame-uri`: a same-origin, single-use path the runtime opens in an
 *     <iframe> of its own DOM, so Layout clipping, transforms and
 *     transitions apply. The host's document behind the path enforces the
 *     remote web boundary; the runtime never reads or scripts it.
 * No host needs to imitate another host's frame transport.
 */
export type RemoteWebRenderTargetV1 =
  | { kind: "media-uri"; uri: string }
  | { kind: "host-layer" }
  | { kind: "frame-uri"; uri: string };

export type RemoteWebCreateResultV1 =
  { ok: true; target: RemoteWebRenderTargetV1 } | { ok: false; code: string };

export type RemoteWebEventKindV1 =
  /** The first frame of the surface is available to the runtime. */
  | "stream-ready"
  /** The page (or the YouTube player) finished loading. */
  | "loaded"
  /** The main frame tried to leave the allowlist. */
  | "navigation-blocked"
  | "failed"
  /** The host's remote web process ended; every live surface failed. */
  | "process-terminated"
  /** YouTube: the video (or playlist) ended. */
  | "media-ended"
  /** The host's remote web process is available again. */
  | "recovered";

export interface RemoteWebEventV1 {
  /** Null for host-wide events (`process-terminated`, `recovered`). */
  surfaceId: string | null;
  kind: RemoteWebEventKindV1;
  /** A stable reason token for failures. */
  code?: string;
  /**
   * With `loaded`: what the host observed. A host that saw the main frame's
   * navigation succeed (no network, TLS or HTTP error, nothing refused)
   * omits it or sends `verified`. A host that sees only a frame's `load`
   * event, which also fires for an error page and for a page that refused
   * to be framed, sends `unverifiable`: the page was attempted, not proven.
   */
  presentation?: "verified" | "unverifiable";
}

/**
 * Runtime-side policy for one remote web surface. The runtime owns these
 * timers and decisions; the host never sees them.
 */
export interface RemoteWebPresentationV1 {
  loadTimeoutSeconds: number;
  reloadIntervalSeconds: number | null;
  lifecycle: "destroy_on_hide" | "keep_warm";
  warmSeconds: number;
  onlineOnly: boolean;
  /** placeholder | fallback_image | skip | last_success */
  failureBehavior: string;
  fallbackSrc: string | null;
  /** YouTube "play until the video ends": completion is `media-ended`. */
  playUntilEnd: boolean;
}

/** One remote web surface as projection produces it. */
export interface RuntimeRemoteWebSpecV1 {
  content: RemoteWebContentV1;
  presentation: RemoteWebPresentationV1;
}

export interface RenderNodeV1 {
  t: string;
  [key: string]: unknown;
}

export interface RuntimeWidgetPayload {
  background: string;
  root: RenderNodeV1;
  autoSkip?: boolean;
}

/**
 * A first-class Widget component (docs/widgets-v2.md), as a manifest v16 or
 * v17 `kind: "component"` presentation describes it after projection.
 */
export interface RuntimeWidgetComponentV1 {
  type: string;
  version: number;
  /** Bounded configuration compiled by the Server. */
  config: unknown;
  /** Data Source IDs the component may read. */
  dataSources: string[];
  /** Media variants the component may display. */
  media: { assetId: string; variantId: string }[];
  /** Whether an empty fullscreen component may skip its playlist occurrence. */
  empty: "render" | "skip-eligible";
}

/**
 * Sandboxed execution for a package-contributed Widget. The frame URL is
 * the host's authorized URL for the verified frame: the projector
 * translated the manifest claim through the host's frame table, and a
 * canonical reference that matches no authorized entry rejects the
 * activation instead. The executor appends its own per-attach token;
 * the URL carries no placement identity.
 */
export interface RuntimeWidgetSandboxExecutionV1 {
  kind: "sandboxed";
  frameUrl: string;
}

/**
 * A projected component: the reference plus the prepared resources it is
 * granted, and the regional formatting its context uses. Date-aware datasets
 * are selected for the Player instant and change when the local date changes.
 */
/** One library family a bundled Widget component may draw with. */
export interface RuntimeWidgetFont {
  /** Lowercase library font ID. */
  id: string;
  /** Generated CSS family name, `tcf-<id>`. */
  family: string;
  faces: {
    family: string;
    src: string;
    weight: string;
    style: "normal" | "italic";
    unicodeRange?: string;
  }[];
}

export interface RuntimeWidgetComponentPayload {
  component: RuntimeWidgetComponentV1;
  /** Data Documents of `component.dataSources`, keyed by Data Source ID. */
  documents: Record<string, unknown>;
  /** True when a date policy says to hide its component for this instant. */
  hidden?: boolean;
  /** URIs of `component.media`, keyed by `${assetId}/${variantId}`. */
  media: Record<string, string>;
  /**
   * Library fonts the component declares, each with its faces as
   * authorized media URIs (`src`). The host registers the faces before it
   * mounts the Widget; absent when the component chose none.
   */
  fonts?: RuntimeWidgetFont[];
  regional: {
    locale: string;
    timeZone: string;
    hourCycle: "locale" | "h12" | "h23";
  };
  /**
   * Present only for package-contributed Widgets: the authorized frame
   * to execute. Absent for bundled Widgets, which mount trusted. The
   * host selects the executor from this field alone; it never inspects
   * the component type to decide.
   */
  execution?: RuntimeWidgetSandboxExecutionV1;
}

export interface RuntimeLayoutZoneItemTiming {
  id: string;
  durationMs: number | null;
  radius?: number;
  transition?: "none" | "fade" | "crossfade";
}

export interface RuntimeLayoutZoneMediaItem extends RuntimeLayoutZoneItemTiming {
  kind: "image" | "video";
  src: string;
  fit: string;
  crop?: LayoutCrop;
  muted: boolean;
  volume: number;
  loop: boolean;
  videoStartOffsetMs?: number | null;
  videoEndOffsetMs?: number | null;
}

/** Zone occurrences reuse the same prepared Widget payloads as root items. */
export type RuntimeLayoutZonePlaylistItem =
  | RuntimeLayoutZoneMediaItem
  | (RuntimeLayoutZoneItemTiming & {
      kind: "widget";
      widget: RuntimeWidgetPayload | RuntimeWidgetComponentPayload;
    })
  | (RuntimeLayoutZoneItemTiming & {
      kind: "remote-web";
      remoteWeb: RuntimeRemoteWebSpecV1;
      audioEnabled?: boolean;
      volume?: number;
    });

/** The action of a placement (docs/adr/interactive-presentations.md). */
export interface RuntimeZoneInteractionV1 {
  /** The accessible name of the control. */
  label: string;
  action: InteractionAction;
}

/** Visitor input for the Widget of a placement. */
export interface RuntimeZoneWidgetInputV1 {
  /** The accessible name of the Widget's area. */
  label: string;
  /** What the Widget's manifest declares. */
  input: readonly WidgetInputKind[];
  /** The declared events that can do something now. */
  on: Readonly<Record<string, InteractionAction>>;
}

export type WidgetInputKind = "select" | "scroll" | "text";

/** The session limits that a start page supplies, and what a page draws. */
export interface RuntimeInteractionLimitsV1 {
  idleSeconds?: number | null;
  warningSeconds?: number | null;
  maxSessionSeconds?: number | null;
  /** The corner of the way back that the Runtime draws. */
  wayBack?: WayBackCorner | null;
}

export interface RuntimeLayoutZone {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  layer: number;
  opacity: number;
  radius?: number;
  /** Degrees clockwise around the center. */
  rotation?: number;
  shadow?: { color: string; x: number; y: number; blur: number };
  /** Plays when the Layout comes on screen. */
  entrance?: { effect: string; durationMs: number; delayMs?: number };
  /** Playlist-zone behavior; omitted older manifests keep the historical defaults. */
  loop?: boolean;
  fallback?: "hide" | "background" | "previous";
  render?: RenderNodeV1;
  /** A Website or Web Widget placed in the zone. */
  remoteWeb?: RuntimeRemoteWebSpecV1;
  /** A first-class Widget component placed in this zone. */
  component?: RuntimeWidgetComponentPayload;
  image?: { src: string; fit: string; crop?: LayoutCrop };
  playlistItems?: RuntimeLayoutZonePlaylistItem[];
  /** A member of a group stands for the member that has the action. */
  groupId?: string;
  interaction?: RuntimeZoneInteractionV1;
  widgetInput?: RuntimeZoneWidgetInputV1;
}

export interface RuntimeLayoutPayload {
  interaction?: RuntimeInteractionLimitsV1;
  canvasWidth: number;
  canvasHeight: number;
  /** A color, or a CSS gradient over the whole canvas. */
  background: string;
  backgroundImage?: string;
  backgroundImageViewport?: {
    x: number;
    y: number;
    width: number;
    height: number;
    canvasWidth: number;
    canvasHeight: number;
  };
  zones: RuntimeLayoutZone[];
}

/**
 * A widget or layout item may arrive already projected (a render tree), or as
 * a reference that the runtime projects from `ProjectionContextV1`.
 */
export interface WidgetReference {
  widgetAssetId: string;
}
export interface LayoutReference {
  layoutId: string;
}

export type ItemKind =
  "image" | "video" | "website" | "widget" | "layout" | "youtube";

export interface RuntimeItem {
  id: string;
  kind: ItemKind;
  src: string;
  durationMs: number | null;
  fitMode: FitMode;
  transition?: string;
  audioEnabled: boolean;
  volume: number;
  videoStartOffsetMs: number | null;
  videoEndOffsetMs: number | null;
  viewport?: RuntimeViewport;
  website?: RuntimeWebsiteConfig;
  /**
   * The normalized remote web spec of a website or youtube item. Hosts that
   * send only `website` (older Electron builds, Edge Website assets) are
   * normalized by the runtime (remote-web/spec.ts).
   */
  remoteWeb?: RuntimeRemoteWebSpecV1;
  widget?:
    RuntimeWidgetPayload | RuntimeWidgetComponentPayload | WidgetReference;
  layout?: RuntimeLayoutPayload | LayoutReference;
}

export interface BrandedSurfaceFields {
  title?: string;
  message?: string;
  backgroundColor?: string;
  textColor?: string;
  logoSrc?: string | null;
  footerText?: string;
  status?: string;
}

/**
 * Phone setup on the setup surface (docs/phone-setup.md). `ready` carries the
 * setup page address to show as a QR code; `rejected` is true after the last
 * address from a phone could not be used.
 */
export type PhoneSetupStateV1 =
  | { state: "ready"; url: string; rejected?: boolean; code?: string }
  | { state: "confirm"; url: string; code: string }
  | { state: "paused" }
  | { state: "unavailable" };

export type RuntimePresentation =
  | { state: "setup"; phoneSetup?: PhoneSetupStateV1 }
  | {
      state: "pairing";
      code: string;
      approvalUrl: string;
      organizationName?: string;
    }
  | ({ state: "idle" | "disabled" | "unavailable" } & BrandedSurfaceFields)
  | { state: "safe-mode"; reason: string }
  | {
      state: "sleep";
      display?: "bouncing_logo" | "custom_text" | "black";
      text?: string;
      textColor?: string;
      /**
       * Play the startup animation when this screen ends. Absent means
       * true; a Player sends false only when the organization turned the
       * animation off.
       */
      wakeAnimation?: boolean;
    }
  | {
      state: "playing";
      items: RuntimeItem[];
      generation: number;
      takeover?: boolean;
      /**
       * True when a group's shared timeline owns occurrence changes. The
       * timeline itself arrives as `timing` on the presentation message.
       */
      synchronized?: boolean;
      /**
       * An attract loop: the first input opens this Layout, which is then the
       * start page. The items' own actions do nothing, also when that Layout
       * cannot show.
       */
      interaction?: { startLayoutId: string };
    }
  | {
      state: "external-presentation";
      provider?: string;
      sessionId?: string;
      receiverName?: string;
      pin?: string;
      expiresAt?: string;
      connected?: boolean;
      role?: string;
      transport?: string;
      audioMode?: string;
      presentationNetwork?: "joining" | "connected" | "failed";
      /**
       * Opaque ID of the session's stream (64 lowercase hex). Used only with
       * `capabilities.externalPresentationVideo`.
       */
      sourceId?: string;
    };

/**
 * A synchronized group's shared timeline. The runtime anchors once at
 * activation, then advances with its own monotonic clock, so a later
 * wall-clock correction never jumps active playback.
 */
export interface SynchronizedTimingV1 {
  groupId: string;
  /** Anchor in corrected (server) Unix milliseconds. */
  anchorMs: number;
  durationsMs: number[];
  /** Corrected-minus-local wall offset at activation. */
  clockOffsetMs: number;
}

/**
 * Inputs for projecting widget and layout references into render trees at the
 * corrected clock: a subset of the verified manifest and a table from the
 * manifest's asset/variant identity to host-authorized media URIs.
 */
export interface ProjectionContextV1 {
  schema: number;
  clockOffsetMs: number;
  manifest: Record<string, unknown>;
  media: { assetId: string; variantId: string; uri: string }[];
  /**
   * Authorization table: every sandbox frame the references may execute.
   * The host lists only frames it verified and pinned for this
   * activation; the projector joins each manifest frame claim to its
   * authorized URI and rejects the activation on any mismatch. Absent
   * when the activation carries no external Widgets.
   */
  widgetFrames?: {
    packageId: string;
    packageDigest: string;
    frameDigest: string;
    uri: string;
  }[];
  /**
   * Host-authorized media aliases for opaque sandbox Widgets. Edge maps
   * existing, generation-scoped media grants onto loopback HTTP URLs because
   * WPE rejects custom-scheme loads inside opaque-origin frames. If absent,
   * the host's ordinary media table is used (Browser, Android, Windows).
   * This table must never contain device credentials or origin URLs.
   */
  widgetMedia?: { assetId: string; variantId: string; uri: string }[];
  /**
   * The accepted player configuration's playback section: regional
   * formatting and layout playlist-zone defaults. Optional and additive;
   * absent means the projection defaults.
   */
  playback?: Record<string, unknown>;
  /**
   * The accepted player configuration's website section. A Website inside a
   * linked Playlist uses these defaults, as a host applies them to a Website
   * that it projects itself. Optional and additive.
   */
  website?: Record<string, unknown>;
}

export interface PresentationMessage {
  type: "presentation";
  presentation: RuntimePresentation;
  activation?: ActivationRefV1;
  timing?: SynchronizedTimingV1;
  projection?: ProjectionContextV1;
}

/**
 * One Player manifest plugin entry. The runtime surface host routes each entry
 * to the runtime plugin that declares its type; an unknown type is ignored.
 */
export interface RuntimePluginV1 {
  id: string;
  type: string;
  version: number;
  config: unknown;
}

export type PluginSurfaceSlot =
  | "strip.top"
  | "strip.bottom"
  | "corner.top-left"
  | "corner.top-right"
  | "corner.bottom-left"
  | "corner.bottom-right"
  | "overlay";
export type PluginSurfaceTier = "emergency" | "live" | "scheduled" | "ambient";

/** Public state and immutable execution claims; no private configuration. */
export interface ExternalRuntimePluginV1 {
  id: string;
  type: "external_plugin";
  version: 1;
  definitionVersion: number;
  package: {
    packageId: string;
    packageDigest: string;
    contributionId: string;
    frame: { sha256: string; fileSize: number; downloadPath: string };
  };
  runtime: { surfaces: PluginSurfaceSlot[]; tier: PluginSurfaceTier };
  state: Record<string, unknown>;
  validUntil: string;
}

/**
 * Plugin API v2 Player state for one bundled plugin. The Player Plugin Host
 * routes it by `plugin` and `stateType`; it never selects a renderer by type.
 */
export interface PluginStateEntryV1 {
  id: string;
  type: "plugin_state";
  version: 1;
  plugin: string;
  definitionVersion: number;
  stateType: string;
  stateVersion: number;
  state: Record<string, unknown>;
  media: { assetId: string; variantId: string }[] | null;
  validUntil?: string;
}

/** Only the native host can supply these verified plugin-frame grants. */
export interface PluginFrameBindingV1 {
  packageId: string;
  packageDigest: string;
  frameDigest: string;
  uri: string;
}

export interface PluginsMessage {
  type: "plugins";
  plugins: (RuntimePluginV1 | ExternalRuntimePluginV1 | PluginStateEntryV1)[];
  clockOffsetMs: number;
  /** Explicit grants for plugin media, replaced with each plugin snapshot. */
  media?: ProjectionContextV1["media"];
  /** Independent of presentation Widget and media grants. */
  pluginFrames?: PluginFrameBindingV1[];
}

export interface IdentifyMessage {
  type: "identify";
  name: string;
  durationSeconds: number;
}

export interface CommandMessage {
  type: "command";
  command: "retry-item" | "skip-item";
}

export interface DiscoveredServerV1 {
  name: string;
  serverUrl: string;
}

export interface DiscoveredServerMessage {
  type: "discovered-server";
  server: DiscoveredServerV1;
}

/** A host remote web event (capability `remoteWeb: "host-view"`). */
export interface RemoteWebMessage {
  type: "remote-web";
  event: RemoteWebEventV1;
}

/**
 * One ephemeral Plugin API v2 event between a plugin's native and Shared
 * Runtime parts. The same shape travels both ways. It is bounded and typed;
 * it never carries state. `packages/player-contracts/fixtures/plugin-events.json`
 * pins the shape and bounds for Player Core and the Runtime.
 */
export interface PluginEventMessageV1 {
  type: "plugin-event";
  plugin: string;
  event: string;
  version: number;
  payload: Record<string, unknown>;
}

export type HostMessageV1 =
  | PluginEventMessageV1
  | RemoteWebMessage
  | PresentationMessage
  | PluginsMessage
  | IdentifyMessage
  | CommandMessage
  | DiscoveredServerMessage;

// ------------------------------------------------------------ runtime → host

/**
 * Playback evidence. The vocabulary is the Tilecast player's existing one; the
 * host's supervisor decides what counts as meaningful for each item kind.
 *
 * `layout-zone-declared` and `layout-zone-rotating` are not progress. A Layout
 * reports one per zone it actually mounted, with the zone's id, so the host
 * knows which zones owe a first `layout-zone-rendered` and which also owe
 * continuing ones. Only the Runtime knows this: it alone decides which
 * placements become zones.
 */
export const EVIDENCE_KINDS = [
  "item-started",
  "item-transition",
  "image-shown",
  "video-progress",
  "widget-shown",
  "widget-alive",
  "widget-empty",
  "layout-shown",
  "layout-alive",
  "layout-zone-rendered",
  "layout-zone-declared",
  "layout-zone-rotating",
  "website-loaded",
  /**
   * A website was attempted and its frame loaded, but the host cannot tell a
   * rendered page from an error page or a refusal. Not progress.
   */
  "website-unverifiable",
  "website-alive",
  "surface-shown",
] as const;

export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export interface EvidenceReportV1 {
  activation: ActivationRefV1 | null;
  itemId: string | null;
  kind: EvidenceKind;
  zoneId?: string;
}

export interface PlaybackErrorReportV1 {
  activation: ActivationRefV1 | null;
  itemId: string | null;
  message: string;
}

export interface PresentationResultV1 {
  activation: ActivationRefV1 | null;
  outcome: "accepted" | "rejected";
  /** Machine-readable reason for a rejection. */
  code?: string;
  message?: string;
}

/**
 * Why a visitor session ended. `content_ended`: what it showed is no longer
 * valid. `command`: a retry or skip command. `replaced`: the host presented
 * something else.
 */
export type InteractionEndReason =
  "idle_timeout" | "session_limit" | "content_ended" | "command" | "replaced";

/** How often visitors used one tap action of a published Layout. */
export interface InteractionActionCountV1 {
  layoutId: string;
  placementId: string;
  count: number;
}

/** The most tap actions that one visitor session counts separately. */
export const MAX_INTERACTION_ACTIONS = 64;

/**
 * A visitor session. The Runtime reports it when it starts, when what it
 * counts changes, and when it ends, and each report replaces the one before.
 * It carries no position, no key, and no time of a tap.
 */
export type InteractionSessionReportV1 = {
  activation: ActivationRefV1 | null;
  sessionId: string;
  /** A linked page shows instead of the content of the activation. */
  away: boolean;
  /**
   * Pages that showed, the start page included. A page that the visitor opened
   * and that did not show does not count.
   */
  pages: number;
  actions: InteractionActionCountV1[];
} & (
  | {
      state: "active";
      maxSessionSeconds: number;
      /**
       * The screen shows text that the visitor entered, with the keyboard open
       * or closed. The host does not capture the screen while this is true.
       */
      privateInput: boolean;
    }
  | { state: "ended"; reason: InteractionEndReason }
);

export interface RuntimeReadyV1 {
  contractVersion: typeof RUNTIME_HOST_CONTRACT_VERSION;
  runtimeVersion: string;
  /** Live Runtime support, separate from the installed release profile.
   * Each namespace has at most 256 entries; versions are positive uint32.
   * Capability names use the existing bounded contract token syntax.
   */
  support?: RuntimeSupportV1;
}

export interface RuntimeSupportV1 {
  presentationSchemas: number[];
  declarativeCapabilities: Record<string, number>;
  widgetComponents: Record<string, number>;
}

export interface SetupResultV1 {
  ok: boolean;
  error?: string;
}

export interface TilecastRuntimeHostV1 {
  readonly contractVersion: typeof RUNTIME_HOST_CONTRACT_VERSION;
  readonly info: RuntimeHostInfoV1;
  readonly capabilities: RuntimeCapabilitiesV1;

  /**
   * Receive host messages. The host replays its latest presentation and plugin
   * state to a new subscriber, so a reloaded runtime resumes where it was.
   */
  subscribe(listener: (message: HostMessageV1) => void): () => void;

  /** The runtime has painted its first frame and is accepting messages. */
  ready(ready: RuntimeReadyV1): void;
  presentationResult(result: PresentationResultV1): void;
  reportEvidence(report: EvidenceReportV1): void;
  reportPlaybackError(report: PlaybackErrorReportV1): void;

  /**
   * Optional synchronous resolver for hosts with an activation-bound media
   * protocol. Other hosts supply explicit projection and plugin bindings.
   * The host's media layer must enforce current-generation authorization.
   */
  readonly media?: {
    resolve(assetId: string, variantId: string): string;
  };

  /**
   * Present when `capabilities.pluginEvents`. Hands one Shared Runtime
   * event to the plugin's native part. Returns false when the host refuses
   * it, for example when too many events are undelivered.
   */
  readonly pluginEvents?: {
    emit(message: PluginEventMessageV1): boolean;
  };

  /** Present when `capabilities.setup`. */
  readonly setup?: {
    submitServerUrl(url: string): Promise<SetupResultV1>;
    /** Present when `capabilities.phoneSetup`. Starts a paused session again. */
    resumePhoneSetup?(): void;
    /** A local decision for the current code-entry request. */
    respondPhoneSetup?(code: string, accept: boolean): void;
  };
  /** Present when `capabilities.discovery`. */
  readonly discovery?: {
    list(): Promise<DiscoveredServerV1[]>;
  };
  /**
   * Present when `capabilities.remoteWeb` is set. The surface members are
   * required when it is `"host-view"`: each is a closed, typed request, and
   * there is no member that runs script in, or sends a message to, a page.
   */
  readonly remoteWeb?: {
    reportRecovered(): void;
    create?(spec: RemoteWebSurfaceSpecV1): Promise<RemoteWebCreateResultV1>;
    /** Event-driven (a Layout or size change), never per animation frame. */
    updateViewport?(surfaceId: string, viewport: RemoteWebViewportV1): void;
    setVisible?(surfaceId: string, visible: boolean): void;
    setMuted?(surfaceId: string, muted: boolean): void;
    reload?(surfaceId: string): void;
    destroy?(surfaceId: string): void;
  };
  /**
   * Deterministic-run controls for the conformance suite only. A production
   * host never sets this. When present, the runtime keeps time on a manual
   * clock starting at `wallClockMs` (advanced through the diagnostics probe)
   * and runs transitions and motion at `animationScale` (0 = instant).
   */
  readonly interaction?: {
    reportSession(report: InteractionSessionReportV1): void;
  };
  readonly conformance?: RuntimeConformanceV1;
}

export interface RuntimeConformanceV1 {
  readonly wallClockMs: number;
  readonly animationScale: number;
}

// ------------------------------------------------------------ validation

const FUNCTION_MEMBERS = [
  "subscribe",
  "ready",
  "presentationResult",
  "reportEvidence",
  "reportPlaybackError",
] as const;

/** Required when `capabilities.remoteWeb === "host-view"`. */
export const HOST_VIEW_MEMBERS = [
  "create",
  "updateViewport",
  "setVisible",
  "setMuted",
  "reload",
  "destroy",
] as const;

/**
 * Check that a value implements the V1 contract. Returns a reason when it
 * does not; the runtime then shows an explicit "bridge unavailable" surface
 * rather than failing silently.
 */
export function hostContractProblem(value: unknown): string | null {
  if (!value || typeof value !== "object") {
    return "host bridge is missing";
  }
  const host = value as Record<string, unknown>;
  if (host["contractVersion"] !== RUNTIME_HOST_CONTRACT_VERSION) {
    return `unsupported host contract version ${String(host["contractVersion"])}`;
  }
  for (const member of FUNCTION_MEMBERS) {
    if (typeof host[member] !== "function") {
      return `host bridge lacks ${member}()`;
    }
  }
  const capabilities = host["capabilities"] as
    Record<string, unknown> | undefined;
  if (!capabilities || typeof capabilities !== "object") {
    return "host bridge lacks capabilities";
  }
  const optional: [keyof RuntimeCapabilitiesV1, string, string][] = [
    ["setup", "setup", "submitServerUrl"],
    ["phoneSetup", "setup", "resumePhoneSetup"],
    ["discovery", "discovery", "list"],
    ["remoteWeb", "remoteWeb", "reportRecovered"],
    ["interaction", "interaction", "reportSession"],
  ];
  for (const [capability, member, method] of optional) {
    if (!capabilities[capability]) continue;
    const group = host[member] as Record<string, unknown> | undefined;
    if (!group || typeof group[method] !== "function") {
      return `capability ${capability} is advertised without ${member}.${method}()`;
    }
  }
  if (capabilities["remoteWeb"] === "host-view") {
    const group = host["remoteWeb"] as Record<string, unknown>;
    for (const method of HOST_VIEW_MEMBERS) {
      if (typeof group[method] !== "function") {
        return `capability remoteWeb "host-view" is advertised without remoteWeb.${method}()`;
      }
    }
  }
  if (capabilities["pluginEvents"]) {
    const events = host["pluginEvents"] as Record<string, unknown> | undefined;
    if (!events || typeof events["emit"] !== "function") {
      return "capability pluginEvents is advertised without pluginEvents.emit()";
    }
  }
  if (host["media"] !== undefined) {
    const media = host["media"] as Record<string, unknown> | null;
    if (!media || typeof media["resolve"] !== "function") {
      return "host bridge lacks media.resolve()";
    }
  }
  return null;
}
