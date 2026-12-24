/**
 * Entry point of the shared Tilecast Player Runtime (runtime.js).
 *
 * Finds the host's TilecastRuntimeHostV1 bridge, starts the playback engine
 * and the plugin surface host, binds the views, and tells the host it is ready.
 * If the bridge is missing or speaks another contract version, the display
 * says so on screen instead of staying silently black.
 */
import {
  hostContractProblem,
  RUNTIME_HOST_CONTRACT_VERSION,
  RUNTIME_HOST_GLOBAL,
  type HostMessageV1,
  type TilecastRuntimeHostV1,
} from "./host/contract";
import {
  browserClock,
  ManualClock,
  type RuntimeClock,
} from "./clock/scheduler";
import { PlaybackController } from "./engine/controller";
import { PlaybackDiagnostics } from "./engine/diagnostics";
import { playerDiscovery } from "./plugins/discovery";
import { RuntimeSurfaceHost } from "./plugins/host";
import { PlayerEvents } from "./plugins/events";
import { PlayerPluginHost } from "./plugins/player-host";
import { PresentationProviders } from "./plugins/presentation-providers";
import {
  clockService,
  fontsService,
  mediaService,
  PresentationObserver,
  surfaceService,
} from "./plugins/service-providers";
import { PlayerServiceRegistry } from "./plugins/services";
import { observePresentation } from "./plugins/observation";
import { RemoteWebPort } from "./remote-web/port";
import { installProbe } from "./probe";
import { PlayerRoot } from "./views/player-root";
import { RuntimeWidgetHost, widgetDiscovery } from "./widgets/host";
import { runtimeSupport } from "./host/support";
import { AuthorizedMedia } from "./host/media";
import { startupFor, type StartupSequence } from "./startup/sequence";
import { captureStartupLayer, WakeAnimation } from "./startup/wake";

declare const __RUNTIME_VERSION__: string;
const RUNTIME_VERSION =
  typeof __RUNTIME_VERSION__ === "string" ? __RUNTIME_VERSION__ : "dev";

function root(): PlayerRoot {
  const existing = document.querySelector("tc-player");
  if (existing instanceof PlayerRoot) return existing;
  const created = new PlayerRoot();
  document.body.appendChild(created);
  return created;
}

/** Random, but not `randomUUID`: that needs a secure context. */
const randomId = () =>
  [...crypto.getRandomValues(new Uint8Array(16))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

const prefersReducedMotion = () =>
  matchMedia("(prefers-reduced-motion: reduce)").matches;

function start(): void {
  // The startup layer plays once and is removed; the wake animation needs a
  // copy of it from before that.
  const startupLayer = captureStartupLayer(document);
  const view = root();
  const host = (globalThis as Record<string, unknown>)[RUNTIME_HOST_GLOBAL];
  const problem = hostContractProblem(host);
  if (problem) {
    // The problem surface is what this display has to show: reveal it.
    startupFor(document, {
      clock: browserClock(),
      conformance: false,
      reducedMotion: prefersReducedMotion,
    }).presentationShown();
    view.showProblem(problem);
    console.error(`tilecast runtime: ${problem}`);
    return;
  }
  run(view, host as TilecastRuntimeHostV1, startupLayer);
}

function run(
  view: PlayerRoot,
  host: TilecastRuntimeHostV1,
  startupLayer: HTMLElement | null,
): void {
  const conformance = host.conformance ?? null;
  const manual = conformance
    ? new ManualClock({ wallMs: conformance.wallClockMs })
    : null;
  const clock: RuntimeClock = manual ?? browserClock();
  const animationScale = conformance ? conformance.animationScale : 1;
  const capabilities = host.capabilities;
  if (conformance) document.documentElement.classList.add("tc-conformance");

  // Counters and a short ring are always kept; log lines are rate-limited.
  // Conformance runs stay quiet so their output remains comparable.
  const diagnostics = new PlaybackDiagnostics({
    clock,
    ...(conformance
      ? {}
      : { log: (line: string) => console.info(`tilecast runtime: ${line}`) }),
  });
  const controller = new PlaybackController({
    clock,
    diagnostics,
    synchronizedPlayback: capabilities.synchronizedPlayback,
    reports: {
      evidence: (activation, kind, itemId, zoneId) =>
        host.reportEvidence({
          activation,
          kind,
          itemId,
          ...(zoneId ? { zoneId } : {}),
        }),
      playbackError: (activation, itemId, message) =>
        host.reportPlaybackError({ activation, itemId, message }),
      presentationResult: (result) => host.presentationResult(result),
      websiteRecovered: () => host.remoteWeb?.reportRecovered(),
      interactionSession: (report) => host.interaction?.reportSession(report),
    },
    ...(capabilities.interaction === true && host.interaction
      ? { interaction: { sessionId: randomId } }
      : {}),
  });
  for (const problem of playerDiscovery.problems) {
    console.error(`tilecast runtime: plugin discovery: ${problem}`);
  }
  for (const problem of widgetDiscovery.problems) {
    console.error(`tilecast runtime: widget discovery: ${problem}`);
  }
  const reducedMotion = () =>
    animationScale === 0 ||
    matchMedia("(prefers-reduced-motion: reduce)").matches;
  const widgets = new RuntimeWidgetHost({
    clock,
    animationScale,
    reducedMotion,
    externalFrameSandbox: capabilities.externalFrameSandbox ?? "attribute",
    externalFrameMedia:
      capabilities.externalFrameMedia === "blob" ? "blob" : "uri",
  });
  const pluginMedia = new AuthorizedMedia();
  const surfaces = new RuntimeSurfaceHost({
    clock,
    animationScale,
    reducedMotion,
    externalPluginFrames: capabilities.externalPluginFrames === true,
    externalFrameSandbox: capabilities.externalFrameSandbox ?? "attribute",
    mediaUrl: (assetId, variantId) =>
      host.media
        ? host.media.resolve(assetId, variantId)
        : pluginMedia.resolve(assetId, variantId),
    stage: () => document.getElementById("content-stage"),
    diagnostic: (pluginId, message) =>
      console.warn(`tilecast runtime: plugin ${pluginId}: ${message}`),
  });

  // Plugin API v2. The services are the Shared Runtime's own; a host that
  // does not forward plugin_state entries gets the same host with no state,
  // and the Runtime does not report it. `player.events` needs a host that
  // carries events, so it is offered only there.
  const pluginClockOffset = { value: 0 };
  const presentationObserver = new PresentationObserver();
  controller.subscribe((state) =>
    presentationObserver.publish(observePresentation(state)),
  );
  const pluginDiagnostic = (pluginId: string, message: string) =>
    console.warn(`tilecast runtime: plugin ${pluginId}: ${message}`);
  const providers = new PresentationProviders({
    diagnostic: pluginDiagnostic,
  });
  const pluginEvents =
    capabilities.pluginEvents === true && host.pluginEvents
      ? new PlayerEvents({
          send: (message) => host.pluginEvents!.emit(message),
          diagnostic: pluginDiagnostic,
        })
      : null;
  // `player.media@1` and `player.fonts@1` address variants the same way.
  const playerMediaUrl = (assetId: string, variantId: string) =>
    host.media
      ? host.media.resolve(assetId, variantId)
      : capabilities.variantMedia === true
        ? `tcmedia://variant/${assetId}/${variantId}`
        : pluginMedia.resolve(assetId, variantId);
  const playerServices = new PlayerServiceRegistry([
    clockService({ clock, clockOffsetMs: () => pluginClockOffset.value }),
    fontsService({ resolve: playerMediaUrl }),
    mediaService({ resolve: playerMediaUrl }),
    presentationObserver.provider(),
    providers.provider(),
    surfaceService({ surfaces, reducedMotion, animationScale }),
    ...(pluginEvents ? [pluginEvents.provider()] : []),
  ]);
  const playerPlugins = new PlayerPluginHost({
    clock,
    pluginState: capabilities.pluginState === true,
    plugins: playerDiscovery.plugins,
    services: playerServices,
    diagnostic: pluginDiagnostic,
  });

  const remoteWeb =
    capabilities.remoteWeb === "host-view" && host.remoteWeb
      ? new RemoteWebPort(host.remoteWeb, clock)
      : null;

  // The startup layer is markup in index.html, already pulsing. It hides the
  // first presentation while that prepares, and is skipped for conformance.
  const startup: StartupSequence = startupFor(document, {
    clock,
    conformance: conformance !== null,
    reducedMotion,
  });
  if (remoteWeb && startup.covering) {
    remoteWeb.holdHostLayers(true);
    startup.onUncovered(() => remoteWeb.holdHostLayers(false));
  }
  // Leaving the outside-hours screen plays the startup animation again. Host
  // layers that draw above the document are held back while it covers.
  const wake = new WakeAnimation({
    clock,
    template: conformance === null ? startupLayer : null,
    reducedMotion,
    startupCovering: () => startup.covering,
    covering: (held) => remoteWeb?.holdHostLayers(held),
  });

  view.bind({
    controller,
    surfaces,
    clock,
    capabilities,
    animationScale,
    reducedMotion,
    remoteWeb,
    widgets,
    providers,
    startup,
    wake,
    setup: {
      available: capabilities.setup && !!host.setup,
      submit: (url) =>
        host.setup
          ? host.setup.submitServerUrl(String(url).slice(0, 512))
          : Promise.resolve({ ok: false, error: "Setup is not available." }),
      resumePhoneSetup:
        capabilities.phoneSetup && host.setup?.resumePhoneSetup
          ? () => host.setup?.resumePhoneSetup?.()
          : undefined,
      respondPhoneSetup: host.setup?.respondPhoneSetup
        ? (code, accept) => host.setup?.respondPhoneSetup?.(code, accept)
        : undefined,
    },
  });

  installProbe({
    version: RUNTIME_VERSION,
    host,
    controller,
    surfaces,
    playerPlugins,
    providers,
    view,
    manual,
    widgets,
    startup,
  });

  const receive = (message: HostMessageV1) => {
    switch (message.type) {
      case "presentation":
        widgets.setClockOffset(
          message.projection?.clockOffsetMs ?? message.timing?.clockOffsetMs,
        );
        surfaces.setAwake(message.presentation.state !== "sleep");
        playerPlugins.setAwake(message.presentation.state !== "sleep");
        controller.present(message);
        break;
      case "plugins":
        pluginMedia.replace(message.media);
        widgets.setClockOffset(message.clockOffsetMs);
        surfaces.setEntries(
          message.plugins,
          message.clockOffsetMs,
          message.pluginFrames,
        );
        pluginClockOffset.value = Number.isFinite(message.clockOffsetMs)
          ? message.clockOffsetMs
          : 0;
        if (capabilities.pluginState === true) {
          playerPlugins.setState(message.plugins, message.clockOffsetMs);
        }
        break;
      case "plugin-event":
        pluginEvents?.receive(message);
        break;
      case "identify":
        view.identify(String(message.name), Number(message.durationSeconds));
        break;
      case "command":
        if (message.command === "retry-item") controller.retry();
        if (message.command === "skip-item") controller.skip();
        break;
      case "discovered-server":
        view.addServer(message.server);
        break;
      case "remote-web":
        remoteWeb?.receive(message.event);
        break;
    }
  };
  host.subscribe((message) => {
    try {
      receive(message);
    } catch (error) {
      console.error("tilecast runtime: host message failed", error);
    }
  });
  if (capabilities.discovery && host.discovery) {
    void host.discovery
      .list()
      .then((servers) => servers.forEach((server) => view.addServer(server)))
      .catch(() => undefined);
  }
  // A reload replaces this document; surface timers go with it.
  addEventListener("pagehide", () => {
    startup.skip();
    playerPlugins.stop();
    surfaces.stop();
  });

  // Ready once the first frame is painted with the bundled font available,
  // so the host never activates content into a document that cannot draw.
  const fonts = document.fonts?.ready ?? Promise.resolve();
  void Promise.all([view.updateComplete, fonts]).then(() =>
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        host.ready({
          contractVersion: RUNTIME_HOST_CONTRACT_VERSION,
          runtimeVersion: RUNTIME_VERSION,
          support: runtimeSupport(
            widgets.capabilities(),
            remoteWeb !== null,
            capabilities.externalFrames === true,
            capabilities.externalPluginFrames === true,
            capabilities.pluginState === true
              ? playerServices.available()
              : null,
            capabilities.interaction === true,
          ),
        }),
      ),
    ),
  );
}

if (document.readyState === "loading") {
  addEventListener("DOMContentLoaded", start, { once: true });
} else {
  start();
}
