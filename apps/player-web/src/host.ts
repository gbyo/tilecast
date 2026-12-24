import type {
  TilecastRuntimeHostV1,
  HostMessageV1,
  RuntimeReadyV1,
  EvidenceReportV1,
  PlaybackErrorReportV1,
  PresentationResultV1,
  InteractionSessionReportV1,
} from "@tilecast/player-runtime/host-contract";
import { statusSurface } from "@tilecast/player-runtime/projection";

/** A typed boundary only. The exact production Runtime owns every display surface. */
export function runtimeHost(callbacks: {
  ready(value: RuntimeReadyV1): void;
  evidence(value: EvidenceReportV1): void;
  error(value: PlaybackErrorReportV1): void;
  result(value: PresentationResultV1): void;
  interaction(value: InteractionSessionReportV1): void;
  info: TilecastRuntimeHostV1["info"];
  remoteWeb?: TilecastRuntimeHostV1["remoteWeb"];
}) {
  const listeners = new Set<(message: HostMessageV1) => void>();
  let presentation: HostMessageV1 = {
    type: "presentation",
    presentation: statusSurface("connecting", undefined),
  };
  let plugins: HostMessageV1 = {
    type: "plugins",
    plugins: [],
    clockOffsetMs: 0,
    media: [],
  };
  const host: TilecastRuntimeHostV1 = {
    contractVersion: 1,
    info: callbacks.info,
    capabilities: {
      remoteWeb: callbacks.remoteWeb ? "host-view" : null,
      synchronizedPlayback: true,
      setup: false,
      discovery: false,
      // The frame route is served by the controlling service worker,
      // which boot guarantees before the Runtime reads this. Read live:
      // without a controller there is no verified frame store to serve.
      get externalFrames(): boolean {
        return (
          typeof navigator !== "undefined" &&
          !!navigator.serviceWorker?.controller
        );
      },
      // Sandbox frames navigate bare so the worker sees them: a service
      // worker never sees a sandboxed iframe's navigation, so the
      // attribute would bypass the verified store. The served frame
      // response carries the sandbox directive instead. See
      // docs/records/widget-sandbox-spike.md.
      externalFrameSandbox: "response",
      // External Plugin surface frames use the same worker route family
      // (/player/plugin-frame/) with the stricter Plugin response policy,
      // and the same live controller condition.
      get externalPluginFrames(): boolean {
        return (
          typeof navigator !== "undefined" &&
          !!navigator.serviceWorker?.controller
        );
      },
      // The worker never controls a sandboxed frame, so the frame's own
      // media requests would bypass it. The Runtime reads each grant
      // through the worker instead and the frame loads the bytes from an
      // object URL of its own document.
      externalFrameMedia: "blob",
      // The resolver forwards every manifest plugin entry, including Plugin
      // API v2 plugin_state, and grants the media those entries declare.
      pluginState: true,
      // The page receives browser input, and the reconciler holds an
      // ordinary change while a visitor uses the screen.
      interaction: true,
    },
    interaction: { reportSession: callbacks.interaction },
    ...(callbacks.remoteWeb ? { remoteWeb: callbacks.remoteWeb } : {}),
    subscribe(listener) {
      listeners.add(listener);
      listener(plugins);
      listener(presentation);
      return () => {
        listeners.delete(listener);
      };
    },
    ready: callbacks.ready,
    presentationResult: callbacks.result,
    reportEvidence: callbacks.evidence,
    reportPlaybackError: callbacks.error,
  };
  return {
    host,
    send(input: HostMessageV1) {
      const message = absolutePluginFrames(input);
      if (message.type === "presentation") presentation = message;
      if (message.type === "plugins") plugins = message;
      for (const listener of listeners) listener(message);
    },
  };
}

/**
 * Plugin frame grants are stored as worker route paths. The shared Runtime
 * accepts only absolute frame URIs, so the host resolves them against this
 * page, whose origin the worker serves.
 */
function absolutePluginFrames(message: HostMessageV1): HostMessageV1 {
  if (message.type !== "plugins" || !message.pluginFrames?.length)
    return message;
  return {
    ...message,
    pluginFrames: message.pluginFrames.map((binding) => ({
      ...binding,
      uri: new URL(binding.uri, globalThis.location.href).href,
    })),
  };
}
