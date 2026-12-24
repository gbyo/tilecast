import type {
  EvidenceReportV1,
  PlaybackErrorReportV1,
  PresentationResultV1,
  RuntimeReadyV1,
} from "@tilecast/player-runtime/host-contract";
import {
  statusSurface,
  type DeviceMetadata,
  type StatusKind,
} from "@tilecast/player-runtime/projection";
import { stopForState } from "@tilecast/player-activity";
import { advanceAgenda, prepareAgenda } from "./agenda";
import { ActivityEngine } from "./activity/engine";
import { PlayerAPI, PlayerAPIError, serverUnreachable } from "./api";
import {
  assertSameServer,
  authenticate,
  fetchServerIdentity,
  IdentityMismatch,
  pause,
  PairingEnded,
  type BrowserSession,
} from "./authentication";
import {
  browserCommandHandlers,
  CommandRunner,
  CommandStore,
} from "./commands";
import {
  CapabilityProviderRegistry,
  encodeCapabilitySet,
} from "./capability-providers";
import { CompanionBridge } from "./companion-bridge";
import { CaptureGate } from "./capture/gate";
import { LiveCoordinator } from "./capture/live";
import { PreviewCoordinator } from "./capture/preview";
import { TabCaptureSource } from "./capture/tab-source";
import {
  browserStatus,
  controllingShellVersion,
  describeBrowser,
  serviceWorkerStatus,
  type OfflineContent,
} from "./diagnostics";
import {
  browserDisplayEnvironment,
  DisplayController,
  startControlLabel,
} from "./display";
import { runtimeHost } from "./host";
import { heartbeatPayload } from "./heartbeat";
import type { BrowserIdentity } from "./identity";
import {
  clockDiscontinuity,
  foregroundEligible,
  foregroundStateOf,
  initialHostState,
  markClockDiscontinuity,
  markReconciled,
  meaningfulEvidence,
  proofEligible,
  reloadWhenRestored,
  requireReconfirmation,
  revokeLocalAuthority,
  type HostState,
} from "./lifecycle";
import { installMediaAuthorization } from "./media-authorization";
import { decideRest, disabledPresentation } from "./policy";
import {
  loadPlaybackDisabled,
  savePlaybackDisabled,
} from "./storage/playback-flag";
import { PlayerSocket } from "./player-socket";
import { ProgressTracker } from "./progress";
import { reconcileSelection, type ReconcileMemory } from "./reconcile";
import { checkActiveResources, restoreLocalActivation } from "./restore";
import { loadRuntime, registerShell } from "./runtime-boot";
import {
  discardActivation,
  type PreparedActivation,
} from "./storage/activation";
import { result as requestResult } from "./storage/database";
import { IndexedObjects } from "./storage/index";
import { OPFSFiles } from "./storage/opfs";
import {
  requestManagedStorage,
  storageFacts,
  type StorageFacts,
} from "./storage/persistence";
import { VerifiedStore } from "./storage/verified-store";
import { ShellUpdate } from "./shell-update";
import { BrowserRemoteWeb, workerRegistration } from "./remote-web/host";
import {
  TELEMETRY_INTERVAL_MS,
  TelemetryAccumulator,
  TelemetryQueue,
  telemetrySample,
} from "./telemetry";
import { VisitorHold, changesOverride } from "./visitor-hold";

declare const __HOST_VERSION__: string;

const POLL_MS = 10_000;
// A server that cannot be reached is retried sooner at first, then settles.
const UNREACHABLE_FIRST_MS = 2_000;
const MAX_BACKOFF_MS = 15_000;
const STORAGE_REFRESH_MS = 60_000;
const INTEGRITY_CHECK_MS = 30_000;
/** The longest the rest policy waits before it looks at the clock again. */
const REST_RECHECK_MS = 30_000;

export interface PlayerEnvironment {
  database: IDBDatabase;
  identity: BrowserIdentity;
  identitySlot: string;
  recovery: string | null;
}

/** A Browser Player: the browser host of the shared Player Runtime. */
export class BrowserPlayer {
  private readonly abort = new AbortController();
  private readonly state: HostState;
  private readonly api = new PlayerAPI();
  private readonly session = new Set<string>();
  private readonly display = new DisplayController(browserDisplayEnvironment());
  private readonly wake = new EventTarget();
  private readonly browser = describeBrowser(navigator);
  private readonly bridge;
  private readonly memory: ReconcileMemory = {
    key: "",
    generation: 0,
    validUntilMs: null,
    clockOffsetMs: 0,
  };

  private database: IDBDatabase;
  private identity: BrowserIdentity;
  private recovery: string | null;
  private readonly identitySlot: string;

  private active: PreparedActivation | undefined;
  private ready: RuntimeReadyV1 | undefined;
  private resolveReady!: () => void;
  private readonly readiness = new Promise<void>((resolve) => {
    this.resolveReady = resolve;
  });
  private files!: OPFSFiles;
  private index!: IndexedObjects;
  private activity: ActivityEngine | undefined;
  private commands: CommandRunner | undefined;
  private readonly capabilityProviders = new CapabilityProviderRegistry();
  private companion: CompanionBridge | undefined;
  private readonly captureGate = new CaptureGate();
  private tabCapture: TabCaptureSource | undefined;
  private preview: PreviewCoordinator | undefined;
  private live: LiveCoordinator | undefined;
  /**
   * The one Player socket for this page's binding. It is independent of
   * the Companion and of capture: turning capture off never takes the
   * Screen offline.
   */
  private readonly socket: PlayerSocket;
  private readonly progress = new ProgressTracker();
  private readonly visitor = new VisitorHold();
  private readonly telemetry = new TelemetryAccumulator();
  private readonly telemetryQueue = new TelemetryQueue();
  private reportedCapabilities: string | undefined;
  private link:
    { server: { installationId: string }; bound: BrowserSession } | undefined;
  private registration: ServiceWorkerRegistration | undefined;
  private restTimer: ReturnType<typeof setTimeout> | undefined;
  private startControl: HTMLButtonElement | undefined;
  private everStarted = false;
  private updateRequested = false;
  private readonly shellUpdate = new ShellUpdate(
    navigator.serviceWorker,
    () => this.state.resting,
    () => location.reload(),
  );

  private currentItemId: string | undefined;
  private currentItemStartedAtMs: number | undefined;
  private lastPlaybackError: string | undefined;
  private lastHealthyAtMs: number | undefined;
  private lastSyncAtMs: number | undefined;
  private storage: StorageFacts | undefined;
  private storageReadAt = -Infinity;
  private shellVersion: string | undefined;
  private integrityCheckedAt = -Infinity;
  private preparing = false;
  private activeHoursState: "active" | "off_hours" = "active";
  /** An operator disabled playback on this binding (`disable_playback`). */
  private playbackDisabled = false;
  /** Why nothing plays while `state.resting` holds the screen. */
  private heldBy: "rest" | "disabled" | undefined;
  private readonly remoteWeb: BrowserRemoteWeb | null;

  constructor(environment: PlayerEnvironment) {
    this.database = environment.database;
    this.identity = environment.identity;
    this.identitySlot = environment.identitySlot;
    this.recovery = environment.recovery;
    this.state = initialHostState(
      !document.hidden,
      (document as { wasDiscarded?: boolean }).wasDiscarded === true,
    );
    // Remote pages need the worker's single-use container documents. Boot
    // guarantees a controller before the Runtime loads.
    this.remoteWeb = navigator.serviceWorker?.controller
      ? new BrowserRemoteWeb(
          (event) => this.bridge.send({ type: "remote-web", event }),
          workerRegistration(),
        )
      : null;
    const runtime = runtimeHost({
      ...(this.remoteWeb ? { remoteWeb: this.remoteWeb.members() } : {}),
      info: {
        host: "browser",
        hostVersion: __HOST_VERSION__,
        engine: this.browser.browserName,
        engineVersion: String(this.browser.browserMajorVersion),
      },
      ready: (value) => {
        this.ready = value;
        this.resolveReady();
      },
      result: (value) => this.onResult(value),
      evidence: (value) => this.onEvidence(value),
      error: (value) => this.onPlaybackError(value),
      interaction: (value) => {
        if (value.activation?.activationId !== this.active?.activationId)
          return;
        this.captureGate.visitor(
          value.state === "active" && value.privateInput,
        );
        this.activity?.proof.visit(value);
        // Apply a change that waited now, not at the next poll.
        if (this.visitor.report(value))
          this.wake.dispatchEvent(new Event("wake"));
      },
    });
    // Capture policy sees everything the Runtime is asked to show,
    // including the pairing code, before the Runtime shows it.
    this.bridge = {
      host: runtime.host,
      send: (message: Parameters<typeof runtime.send>[0]) => {
        this.captureGate.observe(message);
        runtime.send(message);
      },
    };
    // The optional Companion contributes providers when it is installed
    // and granted; without it the bridge stays silent.
    this.companion = new CompanionBridge(
      this.capabilityProviders,
      __HOST_VERSION__,
    );
    this.companion.attach();
    this.tabCapture = new TabCaptureSource(this.companion);
    this.socket = new PlayerSocket({
      url: () => {
        const url = new URL("/api/v1/player/socket", location.origin);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        if (this.api.slotId)
          url.searchParams.set("browserSlot", this.api.slotId);
        return url.href;
      },
      playerVersion: __HOST_VERSION__,
      nudge: (kind) => {
        if (kind === "preview") this.preview?.wake();
        else if (kind === "live") this.live?.wake();
        else this.wake.dispatchEvent(new Event("wake"));
      },
      // A lost socket may mean a revoked session or a Server restart. Poll
      // now: the HTTP answer says which, and polling covers the gap.
      connectivity: (connected) => {
        if (!connected) this.wake.dispatchEvent(new Event("wake"));
      },
    });
    this.abort.signal.addEventListener(
      "abort",
      () => {
        // Nothing this page started capturing may leave after it stops.
        this.captureGate.revoke();
        this.socket.stop("player stopped");
      },
      { once: true },
    );
  }

  /** The Player stops: its page is going away or the host is shutting down. */
  stop(): void {
    this.abort.abort();
    this.remoteWeb?.stop();
  }

  // ----------------------------------------------------------- Runtime reports

  private onResult(value: PresentationResultV1): void {
    if (value.activation?.activationId !== this.active?.activationId) return;
    this.state.runtimeActivationAccepted = value.outcome === "accepted";
    if (value.outcome === "accepted") this.lastPlaybackError = undefined;
    else this.lastPlaybackError = value.message ?? value.code;
    this.activity?.proof.sync();
  }

  private onEvidence(value: EvidenceReportV1): void {
    if (value.activation?.activationId !== this.active?.activationId) return;
    this.activity?.proof.evidence(value.kind, value.itemId);
    // The current item is what is on screen, online or not, so the first
    // heartbeat after a reconnect reports an item that started offline.
    if (value.kind === "item-started" && value.itemId) {
      this.currentItemId = value.itemId.startsWith("layout-")
        ? value.itemId.slice("layout-".length)
        : value.itemId;
      this.currentItemStartedAtMs = this.correctedNow();
    }
    // A hidden, frozen, unauthorized or unanchored page proves nothing, and
    // only evidence the item owes is progress (the rule Player Core uses).
    if (!meaningfulEvidence(this.state)) return;
    const now = this.correctedNow();
    if (this.progress.observe(value.kind, value.itemId ?? undefined, now))
      this.lastHealthyAtMs = now;
  }

  private onPlaybackError(value: PlaybackErrorReportV1): void {
    if (value.activation?.activationId !== this.active?.activationId) return;
    // The Runtime accepted this activation. One item failing is a failure to
    // report, not a reason to stop counting every item that plays after it.
    this.lastPlaybackError = value.message;
    this.activity?.proof.failure(value.itemId, value.message);
  }

  // ------------------------------------------------------------------ clocks

  /** The device clock corrected by the last server reconciliation. */
  private correctedNow(): number {
    return Date.now() + this.memory.clockOffsetMs;
  }

  // ----------------------------------------------------------------- surfaces

  /**
   * The status surface shown until an activation exists. It carries no
   * content decision: connection wording belongs to the host, and branding
   * and layout belong to the shared resolver.
   */
  private surface(kind: StatusKind, title?: string, message?: string): void {
    this.bridge.send({
      type: "presentation",
      presentation: statusSurface(kind, undefined, {
        ...(title ? { title } : {}),
        ...(message ? { message } : {}),
      }),
    });
  }

  private screenName(): string {
    return this.link?.bound.screenName ?? "Tilecast Player";
  }

  // --------------------------------------------------------------- activation

  /** Sends an activation to the Runtime and tells the proof what it presents. */
  private publish(next: PreparedActivation, restart?: "recovery_action"): void {
    this.state.runtimeActivationAccepted = false;
    // The Runtime reports its first evidence while it handles the
    // presentation, so the proof must know what is presented before it is sent.
    const presentation = next.presentation.presentation;
    if (presentation.state === "playing") {
      const items = presentation.items.map((item) => ({
        id: item.id,
        kind: item.kind,
        durationMs: item.durationMs,
      }));
      this.progress.activate(items);
      this.activity?.proof.activate({
        selection: next.policy?.selection ?? null,
        manifestVersion: next.policy?.manifestVersion,
        items,
      });
      if (restart) this.activity?.proof.restart(restart);
    } else {
      this.progress.clear();
      const stop = stopForState(presentation.state);
      this.activity?.proof.deactivate(stop.reason, stop.result);
    }
    this.visitor.presented();
    this.bridge.send(next.plugins);
    this.bridge.send(next.presentation);
  }

  /** Shows the rest surface or the activation, whichever the policy says now. */
  private applyRest(): void {
    if (this.restTimer) clearTimeout(this.restTimer);
    const decision = decideRest(this.active?.policy, Date.now());
    this.activeHoursState = decision.state;
    // Rest outranks a disabled Screen, as in Player Core's activation gate.
    const disabled = decision.resting
      ? undefined
      : disabledPresentation(this.active?.policy, this.playbackDisabled);
    const heldBy = decision.resting
      ? "rest"
      : disabled
        ? "disabled"
        : undefined;
    const was = this.state.resting;
    const wasHeldBy = this.heldBy;
    this.heldBy = heldBy;
    this.state.resting = heldBy !== undefined;
    if (heldBy && heldBy !== wasHeldBy) {
      // Nothing plays while the screen is held: end what was counted and
      // show the surface. A resting display may sleep; a disabled one says
      // so on screen, as a native Player does.
      if (!was) {
        const stop = stopForState(heldBy === "rest" ? "sleep" : "disabled");
        this.activity?.proof.deactivate(stop.reason, stop.result);
        this.progress.clear();
      }
      this.bridge.send({
        type: "presentation",
        presentation: heldBy === "rest" ? decision.presentation : disabled!,
      });
      void this.display.setAwakeWanted(heldBy !== "rest");
      this.shellUpdate.settle();
    } else if (!heldBy && was) {
      void this.display.setAwakeWanted(true);
      if (this.active) this.publish(this.active);
      else this.surface("connecting");
    }
    if (decision.reevaluateInMs !== null) {
      this.restTimer = setTimeout(
        () => this.applyRest(),
        Math.min(Math.max(decision.reevaluateInMs, 1_000), REST_RECHECK_MS),
      );
    }
    this.updateStartControl();
  }

  // ----------------------------------------------------------------- startup

  /**
   * Online and offline start share these steps. The Runtime starts and the
   * last committed activation is revalidated before the network is consulted,
   * so a server outage never prevents playback.
   */
  async run(): Promise<void> {
    (globalThis as Record<string, unknown>).tilecastRuntimeHost =
      this.bridge.host;
    const cleanMedia = installMediaAuthorization(
      this.database,
      () => this.active,
      // Local media is served for any activation this page authorized, with
      // or without the server. The server revokes it by saying so.
      () => this.state.localActivationAuthorized,
    );
    this.surface("connecting");
    this.files = await OPFSFiles.open();
    this.index = new IndexedObjects(this.database);
    this.mountStartControl();
    addEventListener("pagehide", () => this.onPageHide(), { once: true });
    // Not tied to the host's abort signal: it must outlive the pagehide above.
    reloadWhenRestored(window, () => location.reload());
    try {
      const [shell] = await Promise.all([
        registerShell().then((value) => {
          loadRuntime();
          return value;
        }),
        this.restoreAtStartup(),
      ]);
      this.registration = shell;
      this.shellUpdate.watch();
      await this.readiness;
      this.memory.generation = this.active?.generation ?? 0;
      this.memory.clockOffsetMs = this.active?.policy?.clockOffsetMs ?? 0;
      // A restart can cross an already prepared schedule boundary.
      await this.advanceOffline();
      // A restored activation is shown only if the policy allows it now,
      // and not while an operator has disabled playback.
      if (this.active)
        await this.restorePlaybackDisabled(
          this.active.slotId,
          this.active.bindingId,
        );
      this.applyRest();
      if (this.active && !this.state.resting) this.publish(this.active);
      void this.refreshStorage(true);
      this.listenForWakes();
      this.sampleTelemetry();
      await this.loop();
    } catch {
      this.recovery = null;
      revokeLocalAuthority(this.state);
      this.surface(
        "unavailable",
        "Browser Player could not start",
        "Reload this Browser Player to reconnect.",
      );
      await this.untilStopped();
    } finally {
      if (this.restTimer) clearTimeout(this.restTimer);
      this.shellUpdate.stop();
      cleanMedia();
      this.startControl?.remove();
      this.display.dispose();
      this.database.close();
      // Waiting workers activate naturally when all old pages close, or while
      // the screen rests. This Host never forces one during playback.
    }
  }

  private async restoreAtStartup(): Promise<void> {
    const slot = this.identity.slotId;
    if (slot) await this.openActivity(slot);
    const restored = await this.exclusively(() =>
      restoreLocalActivation(
        this.database,
        new VerifiedStore(
          this.index,
          this.files,
          Number.MAX_SAFE_INTEGER,
          Date.now,
          { session: this.session },
        ),
        this.identity,
      ),
    );
    if (restored) {
      this.active = restored;
      this.state.localActivationAuthorized = true;
    }
  }

  private async exclusively<T>(run: () => Promise<T>): Promise<T> {
    return await navigator.locks.request("tilecast-player-cas", run);
  }

  private async openActivity(slotId: string): Promise<void> {
    if (this.activity?.outbox.slotId === slotId) return;
    const start = performance.now();
    this.activity = await ActivityEngine.open(
      this.database,
      slotId,
      {
        wallNow: () => Date.now(),
        monotonicNow: () => performance.now() - start,
        offsetMs: () => this.memory.clockOffsetMs,
      },
      {
        eligible: () => proofEligible(this.state),
        playerVersion: __HOST_VERSION__,
        // A write the browser refuses must be visible, not silent.
        onStorageError: (error) =>
          console.error("Browser Player could not store Activity", error),
      },
    );
    this.commands = new CommandRunner(
      this.api,
      new CommandStore(this.database, slotId),
      browserCommandHandlers({
        syncNow: () => this.syncNow(),
        reloadPlayback: async () => this.reloadPlayback(),
        retryItem: () => this.retryItem(),
        skipItem: () => this.skipItem(),
        identify: (seconds) => this.identify(seconds),
        clearMediaCache: () => this.clearMediaCache(),
        selfTest: () => this.selfTest(),
        restart: () => location.reload(),
        setPlaybackDisabled: (disabled) => this.setPlaybackDisabled(disabled),
      }),
      this.capabilityProviders,
    );
  }

  // ------------------------------------------------------------------ capture

  /**
   * Previews start with the first Server link. Without a Companion grant
   * they report that capture is off; with one they upload the tab's
   * presented pixels. Both stop with the page.
   */
  private startCapture(): void {
    if (this.preview || !this.tabCapture) return;
    const source = this.tabCapture;
    const preview = new PreviewCoordinator({
      request: (path) => this.api.request(path),
      upload: (path, form) => this.api.upload(path, form),
      source,
      gate: this.captureGate,
      playerVersion: __HOST_VERSION__,
      wallNow: () => this.correctedNow(),
    });
    this.preview = preview;
    // Watch Live sends on the Host's socket; it never opens or closes it.
    const live = new LiveCoordinator({
      request: (path) => this.api.request(path),
      socket: this.socket,
      source,
      gate: this.captureGate,
      wallNow: () => this.correctedNow(),
    });
    this.live = live;
    const detach = source.attach();
    const unwatch = source.onChange(() => {
      preview.invalidate();
      live.wake();
    });
    this.abort.signal.addEventListener(
      "abort",
      () => {
        unwatch();
        detach();
      },
      { once: true },
    );
    void preview.run(this.abort.signal);
    void live.run(this.abort.signal);
  }

  // --------------------------------------------------------------- operations

  private async syncNow(): Promise<void> {
    if (!this.link) throw new Error("This Browser Player is not connected.");
    await this.reconcile(this.link.server, this.link.bound);
  }

  /** Kept for the binding that received the command, then applied. */
  private async setPlaybackDisabled(disabled: boolean): Promise<boolean> {
    const bound = this.link?.bound;
    if (!bound) return false;
    await savePlaybackDisabled(
      this.database,
      bound.slotId,
      bound.bindingId,
      disabled,
    );
    this.playbackDisabled = disabled;
    this.applyRest();
    return true;
  }

  /** Reads the operator's disable for a binding. A failed read changes nothing. */
  private async restorePlaybackDisabled(
    slotId: string,
    bindingId: string,
  ): Promise<boolean> {
    try {
      const disabled = await loadPlaybackDisabled(
        this.database,
        slotId,
        bindingId,
      );
      const changed = disabled !== this.playbackDisabled;
      this.playbackDisabled = disabled;
      return changed;
    } catch {
      return false;
    }
  }

  private reloadPlayback(): boolean {
    if (
      !this.active ||
      this.state.resting ||
      !this.state.localActivationAuthorized
    )
      return false;
    this.publish(this.active, "recovery_action");
    return true;
  }

  private retryItem(): boolean {
    if (!this.canPlay()) return false;
    this.bridge.send({ type: "command", command: "retry-item" });
    return true;
  }

  private skipItem(): "skipped" | "synchronized" | "not_ready" {
    if (!this.canPlay()) return "not_ready";
    if (this.active?.presentation.timing) return "synchronized";
    this.activity?.proof.skipRequested();
    this.bridge.send({ type: "command", command: "skip-item" });
    return "skipped";
  }

  private identify(durationSeconds: number): boolean {
    if (!this.ready) return false;
    this.bridge.send({
      type: "identify",
      name: this.screenName(),
      durationSeconds,
    });
    return true;
  }

  /** Content the current activation or its prepared agenda pins stays. */
  private async clearMediaCache(): Promise<number> {
    return await this.exclusively(() =>
      new VerifiedStore(
        this.index,
        this.files,
        Number.MAX_SAFE_INTEGER,
        Date.now,
        { session: this.session },
      ).evictUnpinned(),
    );
  }

  /** The same parts, names and states as the native self-test. */
  private async selfTest(): Promise<string[]> {
    const state = await requestResult(
      this.database.transaction("commands").objectStore("commands").count(),
    ).then(
      () => "state:ok",
      () => "state:failed",
    );
    const cache = await this.index.list().then(
      () => "cache:ok",
      () => "cache:failed",
    );
    return [
      state,
      cache,
      this.ready ? "renderer:ready" : "renderer:disconnected",
      this.socket.ready ? "server:connected" : "server:retrying",
      this.memory.configRevision !== undefined ? "config:ok" : "config:none",
    ];
  }

  private canPlay(): boolean {
    return (
      this.active !== undefined &&
      this.state.localActivationAuthorized &&
      this.state.runtimeActivationAccepted &&
      !this.state.resting &&
      this.active.presentation.presentation.state === "playing"
    );
  }

  // --------------------------------------------------------------- the cycle

  private listenForWakes(): void {
    const signal = this.abort.signal;
    const wakeNow = () => this.wake.dispatchEvent(new Event("wake"));
    const visibility = () => {
      this.state.visible = !document.hidden;
      requireReconfirmation(this.state);
      this.activity?.proof.sync();
      this.updateStartControl();
      // Report a page that is going to the background before the browser
      // slows it down, and reconcile as soon as it is visible again.
      wakeNow();
    };
    addEventListener(
      "online",
      () => {
        this.socket.resume();
        wakeNow();
      },
      { signal },
    );
    document.addEventListener("visibilitychange", visibility, { signal });
    document.addEventListener(
      "freeze",
      () => {
        this.state.frozen = true;
        requireReconfirmation(this.state);
        this.activity?.proof.sync();
      },
      { signal },
    );
    document.addEventListener(
      "resume",
      () => {
        this.state.frozen = false;
        // A page that was frozen may have slept: nothing it measured since
        // its last timer can be trusted until it is re-anchored.
        markClockDiscontinuity(this.state);
        this.activity?.proof.sync();
        this.socket.resume();
        wakeNow();
      },
      { signal },
    );
    this.display.subscribe(() => this.updateStartControl());
  }

  private async loop(): Promise<void> {
    let sample = { wallMs: Date.now(), monotonicMs: performance.now() };
    let backoff = POLL_MS;
    while (!this.abort.signal.aborted) {
      const now = { wallMs: Date.now(), monotonicMs: performance.now() };
      if (clockDiscontinuity(sample, now)) {
        markClockDiscontinuity(this.state);
        this.activity?.proof.sync();
      }
      sample = now;
      try {
        await this.cycle();
        backoff = POLL_MS;
      } catch (error) {
        if (this.abort.signal.aborted) break;
        const outcome = await this.onCycleError(error, backoff);
        if (outcome === "end") break;
        backoff = outcome;
      }
      try {
        await waitForPoll(this.wake, backoff, this.abort.signal);
      } catch {
        break;
      }
    }
    // Keep the slot lock while disconnected so a second window cannot act.
    await this.untilStopped();
  }

  private untilStopped(): Promise<void> {
    if (this.abort.signal.aborted) return Promise.resolve();
    return new Promise<void>((resolve) =>
      this.abort.signal.addEventListener("abort", () => resolve(), {
        once: true,
      }),
    );
  }

  private overrideChanges(next: string | undefined): boolean {
    return changesOverride(this.active?.policy?.selection?.source, next);
  }

  /** One pass: confirm the server, reconcile, report, run commands, upload. */
  private async cycle(): Promise<void> {
    const server = await fetchServerIdentity(this.api);
    assertSameServer(this.identity, server);
    const authenticated = await authenticate(
      this.api,
      this.database,
      server,
      this.identity,
      this.identitySlot,
      this.recovery,
      this.metadata(),
      this.bridge.send,
      this.abort.signal,
    );
    this.recovery = null;
    this.identity = authenticated.identity;
    const bound = authenticated.session;
    await this.openActivity(bound.slotId);
    if (
      this.active &&
      (this.active.bindingId !== bound.bindingId ||
        this.active.serverInstallationId !== server.installationId)
    ) {
      // A different binding must never inherit this one's content.
      await discardActivation(this.database, this.active.slotId);
      this.active = undefined;
      revokeLocalAuthority(this.state);
      this.memory.key = "";
      this.activity?.proof.deactivate("manifest_replacement");
      this.surface("connecting");
    }
    this.state.serverBindingConfirmed = true;
    const replaced =
      this.link !== undefined &&
      (this.link.bound.bindingId !== bound.bindingId ||
        this.link.bound.slotId !== bound.slotId ||
        this.link.server.installationId !== server.installationId);
    this.link = { server, bound };
    if (await this.restorePlaybackDisabled(bound.slotId, bound.bindingId))
      this.applyRest();
    // The session is confirmed: connect, or end the socket's wait after
    // refused upgrades. A new binding never keeps the old socket.
    if (replaced) {
      this.telemetryQueue.clear();
      // A capture grant belongs to the binding the person saw: a new
      // binding needs the person again.
      this.tabCapture?.revoke("binding_replaced");
      this.socket.restart();
    } else {
      this.socket.start();
    }
    this.startCapture();
    if (foregroundEligible(this.state)) {
      await this.reconcile(server, bound);
    }
    await this.refreshStorage();
    await this.refreshShellVersion();
    await this.heartbeat();
    await this.flushTelemetry();
    // Commands and Activity follow the heartbeat, so an operator sees the
    // Player's current state before its answer.
    await this.commands?.poll();
    await this.activity?.flush(
      this.api,
      () =>
        this.state.serverBindingConfirmed &&
        this.link?.bound.bindingId === bound.bindingId,
    );
    await this.display.maintain();
    await this.finishUpdate();
  }

  private async reconcile(
    server: { installationId: string },
    bound: BrowserSession,
  ): Promise<void> {
    await this.verifyActivation();
    this.preparing = true;
    try {
      const result = await reconcileSelection(
        {
          api: this.api,
          database: this.database,
          files: this.files,
          index: this.index,
          binding: {
            slotId: bound.slotId,
            bindingId: bound.bindingId,
            serverInstallationId: server.installationId,
          },
          support: () => this.ready?.support,
          signal: this.abort.signal,
          storeOptions: { session: this.session },
          reanchor: !this.state.clockAnchored,
          exclusively: (run) => this.exclusively(run),
          holdsChange: (next) =>
            this.visitor.holds(this.overrideChanges(next.selection?.source)),
        },
        this.memory,
      );
      if (result.changed ? !result.pluginOnly : !result.held)
        this.visitor.settled();
      if (result.changed) {
        this.active = result.activation;
        this.state.localActivationAuthorized = true;
        // A plugin-only refresh keeps the presented activation: only the
        // plugin snapshot goes to the Runtime, so playback and the proof
        // of play continue.
        if (!this.state.resting) {
          if (result.pluginOnly) this.bridge.send(this.active.plugins);
          else this.publish(this.active);
        }
      }
      markReconciled(this.state);
      this.lastSyncAtMs = this.correctedNow();
      // A fresh policy may move the rest boundary: evaluate it now.
      this.applyRest();
      const active = this.active;
      if (
        result.upcoming?.length &&
        active &&
        this.state.localActivationAuthorized
      ) {
        try {
          const agenda = await this.exclusively(async () => {
            const store = new VerifiedStore(
              this.index,
              this.files,
              Number(result.config.cache?.["maximumBytes"] ?? 2 * 1024 ** 3),
              Date.now,
              { session: this.session },
            );
            // A speculative transfer must not stall heartbeats or commands.
            const signal = AbortSignal.any([
              this.abort.signal,
              AbortSignal.timeout(POLL_MS),
            ]);
            return prepareAgenda(
              this.database,
              this.index,
              store,
              active,
              result,
              (path) => this.api.media(path, signal),
            );
          });
          if (agenda) active.agenda = agenda;
        } catch (error) {
          if (
            error instanceof PlayerAPIError &&
            [401, 403].includes(error.status)
          )
            throw error;
          // A future download or quota failure cannot interrupt the current
          // selection. The next successful poll retries preparation.
        }
      }
    } finally {
      this.preparing = false;
    }
  }

  /**
   * The browser may remove downloaded content under storage pressure. A
   * missing or resized object ends trust in the activation that needs it, and
   * the next reconciliation prepares it again.
   */
  private async verifyActivation(): Promise<void> {
    const active = this.active;
    if (
      !active ||
      performance.now() - this.integrityCheckedAt < INTEGRITY_CHECK_MS
    )
      return;
    this.integrityCheckedAt = performance.now();
    const intact = await this.exclusively(async () => {
      const store = new VerifiedStore(
        this.index,
        this.files,
        Number.MAX_SAFE_INTEGER,
        Date.now,
        { session: this.session },
      );
      return checkActiveResources(this.database, store, active);
    });
    if (!intact) {
      this.state.localActivationAuthorized = false;
      this.memory.key = "";
      this.activity?.proof.sync();
    }
  }

  private async advanceOffline(): Promise<boolean> {
    const active = this.active;
    const first = active?.agenda?.intervals[0];
    if (
      !first ||
      !active ||
      !this.state.localActivationAuthorized ||
      !this.state.clockAnchored ||
      !foregroundEligible(this.state) ||
      this.correctedNow() < Date.parse(first.start)
    )
      return false;
    const now = this.correctedNow();
    const due = active.agenda!.intervals.find(
      ({ start, end }) => Date.parse(start) <= now && now < Date.parse(end),
    );
    if (this.visitor.holds(this.overrideChanges(due?.selected?.source)))
      return false;
    try {
      const next = await this.exclusively(() =>
        advanceAgenda(
          this.database,
          new VerifiedStore(
            this.index,
            this.files,
            Number.MAX_SAFE_INTEGER,
            Date.now,
            { session: this.session },
          ),
          active,
          this.correctedNow(),
          this.ready?.support,
        ),
      );
      if (!next) return false;
      this.active = next;
      this.memory.key = "";
      this.memory.generation = next.generation;
      this.visitor.settled();
      return true;
    } catch {
      // Retain the last verified activation if the browser evicted a future object.
      return false;
    }
  }

  private offlineContent(): OfflineContent {
    if (
      this.preparing ||
      (this.active && !this.state.localActivationAuthorized)
    )
      return "repairing";
    return this.active && this.state.localActivationAuthorized
      ? "ready"
      : "not_prepared";
  }

  private async refreshShellVersion(): Promise<void> {
    if (this.shellVersion) return;
    this.shellVersion = await controllingShellVersion(
      navigator.serviceWorker.controller,
    );
  }

  private async refreshStorage(force = false): Promise<void> {
    if (!force && performance.now() - this.storageReadAt < STORAGE_REFRESH_MS)
      return;
    this.storageReadAt = performance.now();
    this.storage = await storageFacts(navigator.storage, force);
  }

  private async heartbeat(): Promise<void> {
    const plan = this.memory.plan;
    const display = this.display.facts();
    const iso = (ms: number | undefined) =>
      ms === undefined ? undefined : new Date(ms).toISOString();
    const playing =
      meaningfulEvidence(this.state) &&
      this.active?.presentation.presentation.state === "playing";
    // The capability report goes out when providers exist or the set
    // changed: a steady empty set stays omitted, while a disconnect
    // sends one explicit empty set that clears the stored report. The
    // set counts as reported only once the server accepts it, so a
    // failed clear goes out again on the next heartbeat.
    const described = this.capabilityProviders.describe();
    const encoded = encodeCapabilitySet(described);
    const capabilities =
      encoded !== this.reportedCapabilities || this.capabilityProviders.size > 0
        ? described
        : undefined;
    // An unanswered refresh disconnects a silent Companion, so its
    // capabilities leave by the next heartbeat.
    this.companion?.refresh();
    await this.api.request(
      "/api/v1/player/heartbeat",
      heartbeatPayload({
        screenWidth: innerWidth,
        screenHeight: innerHeight,
        hostVersion: __HOST_VERSION__,
        uptimeSeconds: performance.now() / 1000,
        ...(this.currentItemId ? { currentItemId: this.currentItemId } : {}),
        playing,
        resting: this.heldBy === "rest",
        playbackDisabled: this.playbackDisabled,
        support: this.ready?.support,
        selection: plan?.selection,
        manifestVersion: this.memory.manifestVersion,
        configRevision: this.memory.configRevision,
        lastPlaybackError:
          this.lastPlaybackError ??
          plan?.compatibility.failures
            .map((failure) => failure.component)
            .join(", "),
        reliability: {
          foregroundState: foregroundStateOf(this.state),
          immersiveModeActive: display.unattendedPresentation,
          keepScreenOn: display.wakeLock === "active",
          activeHoursState: this.activeHoursState,
          cachedFallbackAvailable:
            this.active !== undefined && this.state.localActivationAuthorized,
          ...(iso(this.lastHealthyAtMs)
            ? { lastHealthyPlaybackAt: iso(this.lastHealthyAtMs) }
            : {}),
          ...(iso(this.lastSyncAtMs)
            ? { lastSuccessfulSyncAt: iso(this.lastSyncAtMs) }
            : {}),
          lastServerConnectionAt: new Date(this.correctedNow()).toISOString(),
          ...(this.storage?.availableBytes !== undefined
            ? { availableStorageBytes: this.storage.availableBytes }
            : {}),
          deviceClockOffsetSeconds: this.memory.clockOffsetMs / 1000,
          browser: browserStatus({
            browser: this.browser,
            display,
            storage: this.storage,
            offlineContent: this.offlineContent(),
            serviceWorker: serviceWorkerStatus(
              this.registration,
              navigator.serviceWorker.controller !== null,
            ),
            hostVersion: this.shellVersion ?? __HOST_VERSION__,
            wasDiscarded:
              (document as { wasDiscarded?: boolean }).wasDiscarded === true,
          }),
        },
        ...(capabilities !== undefined ? { capabilities } : {}),
      }),
    );
    if (capabilities !== undefined) this.reportedCapabilities = encoded;
  }

  /**
   * Observes the page once a second and queues one telemetry sample a
   * minute, as native Player Core does. Time is measured, not ticks
   * counted, because a hidden page's timers are throttled.
   */
  private sampleTelemetry(): void {
    let last = performance.now();
    let sampledAt = last;
    const observe = () => {
      const now = performance.now();
      const playing =
        this.active?.presentation.presentation.state === "playing" &&
        this.state.localActivationAuthorized &&
        !this.state.resting;
      this.telemetry.observe(
        {
          bound: this.link !== undefined,
          connected: this.socket.ready,
          playing,
          // Hidden or frozen playback is on no one's screen: not healthy.
          healthy:
            playing &&
            foregroundEligible(this.state) &&
            this.progress.lastProgressAtMs !== undefined,
        },
        now - last,
      );
      last = now;
      if (now - sampledAt < TELEMETRY_INTERVAL_MS) return;
      sampledAt = now;
      const interval = this.telemetry.take();
      // An unbound page has no Server to report to.
      if (!this.link) return;
      const iso = (ms: number | undefined) =>
        ms === undefined ? undefined : new Date(ms).toISOString();
      this.telemetryQueue.push(
        telemetrySample(
          this.correctedNow(),
          {
            playerFamily: "browser",
            playerVersion: __HOST_VERSION__,
            ...(this.currentItemId
              ? { currentItemId: this.currentItemId }
              : {}),
            ...(iso(this.currentItemStartedAtMs)
              ? { itemStartedAt: iso(this.currentItemStartedAtMs) }
              : {}),
            ...(iso(this.progress.lastProgressAtMs)
              ? {
                  lastMeaningfulProgressAt: iso(this.progress.lastProgressAtMs),
                }
              : {}),
            rendererState: this.progress.state(
              this.ready !== undefined,
              (this.memory.plan?.compatibility.failures.length ?? 0) > 0,
            ),
            ...(this.storage?.usageBytes !== undefined
              ? { cacheUsedBytes: this.storage.usageBytes }
              : {}),
            ...(this.storage?.quotaBytes !== undefined
              ? { cacheLimitBytes: this.storage.quotaBytes }
              : {}),
            ...(this.storage?.availableBytes !== undefined
              ? { freeStorageBytes: this.storage.availableBytes }
              : {}),
            processUptimeSeconds: now / 1000,
            clockOffsetSeconds: this.memory.clockOffsetMs / 1000,
          },
          interval,
        ),
      );
    };
    observe();
    const timer = setInterval(observe, 1_000);
    this.abort.signal.addEventListener("abort", () => clearInterval(timer), {
      once: true,
    });
  }

  /**
   * Sends queued samples. A refused session stops the cycle as usual; any
   * other failure keeps the samples for the next pass and never delays
   * commands or Activity.
   */
  private async flushTelemetry(): Promise<void> {
    try {
      await this.telemetryQueue.flush(
        async (sample) => {
          await this.api.request("/api/v1/player/telemetry", sample);
        },
        (error) =>
          error instanceof PlayerAPIError &&
          [400, 413, 422].includes(error.status),
      );
    } catch (error) {
      if (error instanceof PlayerAPIError && [401, 403].includes(error.status))
        throw error;
    }
  }

  /**
   * A waiting Host update is taken only while the screen rests outside active
   * hours, never during playback. It then reloads, so the new Host and the
   * Runtime it names start together. A page that missed the takeover because
   * another slot activated the worker reloads here once it rests.
   */
  private async finishUpdate(): Promise<void> {
    // Another slot may have activated the worker while this one played.
    this.shellUpdate.settle();
    const waiting = this.registration?.waiting;
    if (!waiting || !this.state.resting || this.updateRequested) return;
    this.updateRequested = true;
    waiting.postMessage({ type: "skip-waiting" });
  }

  // ------------------------------------------------------------------ errors

  /** Returns the next backoff, or `"end"` when this page must stop. */
  private async onCycleError(
    error: unknown,
    backoff: number,
  ): Promise<number | "end"> {
    // The server may be down; the last verified activation continues. While
    // it is, nothing counts as confirmed against the server.
    requireReconfirmation(this.state);
    if (serverUnreachable(error)) {
      if (await this.advanceOffline()) {
        const wasResting = this.state.resting;
        this.applyRest();
        if (this.active && !wasResting && !this.state.resting)
          this.publish(this.active);
      }
      if (!this.active)
        this.surface(
          "connecting",
          "Waiting for the Tilecast server",
          "This Browser Player will connect when the server is available.",
        );
      const next = this.active?.agenda?.intervals[0];
      const delay = next ? Date.parse(next.start) - this.correctedNow() : 0;
      return Math.min(
        delay > 0 ? delay : MAX_BACKOFF_MS,
        MAX_BACKOFF_MS,
        backoff === POLL_MS ? UNREACHABLE_FIRST_MS : backoff * 2,
      );
    }
    if (
      error instanceof IdentityMismatch ||
      (error instanceof PlayerAPIError && [401, 403].includes(error.status))
    ) {
      // The server said this binding is revoked, replaced, disabled or is a
      // different installation. Local content is no longer trusted, and the
      // socket stops instead of retrying a session that is refused.
      revokeLocalAuthority(this.state);
      this.tabCapture?.revoke("session_ended");
      this.socket.stop("session refused");
      this.telemetryQueue.clear();
      this.progress.clear();
      const disabled = error instanceof PlayerAPIError && error.status === 403;
      if (!disabled && this.active) {
        await discardActivation(this.database, this.active.slotId);
        this.active = undefined;
      }
      if (!disabled) await this.activity?.discard();
      this.memory.key = "";
      this.surface(
        disabled ? "disabled" : "unavailable",
        disabled ? undefined : "Browser Player disconnected",
        disabled
          ? undefined
          : error instanceof IdentityMismatch
            ? error.message
            : "The administrator changed this Player's authorization. Open a current launch link to reconnect.",
      );
      return disabled ? MAX_BACKOFF_MS : "end";
    }
    if (error instanceof PairingEnded) {
      this.socket.stop("pairing ended");
      this.surface("unavailable", "Pairing ended", error.message);
      return "end";
    }
    this.lastPlaybackError =
      error instanceof Error ? error.message : "Reconcile failed";
    return Math.min(MAX_BACKOFF_MS, backoff * 2);
  }

  private onPageHide(): void {
    this.activity?.proof.shutdown("process_exit");
    this.abort.abort();
  }

  // ----------------------------------------------------------- device identity

  private metadata(): DeviceMetadata {
    const family = this.browser.browserName;
    return {
      playerInstallationId: this.identity.installationId,
      platform: "browser",
      manufacturer: "Browser",
      model:
        family === "edge"
          ? "Edge"
          : family === "chrome"
            ? "Chrome"
            : "Chromium",
      androidVersion: "Not applicable",
      playerVersion: __HOST_VERSION__,
      screenWidth: Math.max(1, innerWidth),
      screenHeight: Math.max(1, innerHeight),
      density: devicePixelRatio,
      locale: navigator.language,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
  }

  // ------------------------------------------------------------ operator control

  /**
   * One control, shown only while an operator action can still fix something:
   * audible playback, or a presentation without browser chrome. It is not
   * shown forever, and it never repeats a request that needs a gesture.
   */
  private mountStartControl(): void {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "player-start";
    Object.assign(button.style, {
      position: "fixed",
      right: "24px",
      bottom: "24px",
      zIndex: "2147483647",
      padding: "14px 22px",
      border: "1px solid rgba(255,255,255,0.35)",
      borderRadius: "8px",
      background: "rgba(17,24,39,0.92)",
      color: "#f5f7fa",
      font: "600 16px system-ui, sans-serif",
      cursor: "pointer",
    });
    button.addEventListener("click", () => {
      this.everStarted = true;
      void this.display.start().then(async () => {
        await requestManagedStorage(this.database);
        await this.refreshStorage(true);
        this.updateStartControl();
      });
    });
    document.body.append(button);
    this.startControl = button;
    this.updateStartControl();
  }

  private updateStartControl(): void {
    const button = this.startControl;
    if (!button) return;
    // A resting screen shows nothing but its rest surface.
    const label = this.state.resting
      ? null
      : startControlLabel(this.display.operatorNeeds(), this.everStarted);
    button.hidden = label === null;
    if (label !== null) button.textContent = label;
  }
}

/** The message a page shows when it cannot run a Browser Player at all. */
export function compatibilityProblem(message: string): void {
  const main = document.createElement("main");
  const title = document.createElement("h1");
  title.textContent = "Tilecast Browser Player";
  const copy = document.createElement("p");
  copy.textContent = message;
  main.append(title, copy);
  document.body.replaceChildren(main);
}

/**
 * Waits for the next poll: the interval, an early wake, or abort. The wake
 * listener is removed on every exit path. A timeout that wins would otherwise
 * leave one callback behind per poll until the next wake event.
 */
export async function waitForPoll(
  wake: EventTarget,
  milliseconds: number,
  signal: AbortSignal,
): Promise<void> {
  const waiter = new AbortController();
  const stop = () => waiter.abort(signal.reason);
  signal.addEventListener("abort", stop, { once: true });
  try {
    await Promise.race([
      pause(milliseconds, waiter.signal),
      new Promise<void>((resolve) =>
        wake.addEventListener("wake", () => resolve(), {
          once: true,
          signal: waiter.signal,
        }),
      ),
    ]);
  } finally {
    signal.removeEventListener("abort", stop);
    waiter.abort();
  }
}
