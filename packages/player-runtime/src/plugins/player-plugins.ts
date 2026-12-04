/**
 * Everything the Shared Runtime runs for plugins, composed once: the surface
 * host (external surfaces and `player.surface@1`), the Player
 * service registry, and the Player Plugin Host. `main.ts` and the plugin
 * integration tests build the same composition, so the tests exercise what
 * a Player runs.
 */
import type { RuntimeClock } from "../clock/scheduler";
import type { PluginReportMessageV1, PluginsMessage } from "../host/contract";
import { AudioCues, type CueAudio } from "./audio-cues";
import { PlayerEvents, type PlayerEventsOptions } from "./events";
import { RuntimeSurfaceHost } from "./host";
import type { DiscoveredPlayerPlugin } from "./player-discovery";
import { PlayerPluginHost } from "./player-host";
import { PresentationProviders } from "./presentation-providers";
import { reportService } from "./report-service";
import {
  clockService,
  fontsService,
  mediaService,
  PresentationObserver,
  surfaceService,
} from "./service-providers";
import { PlayerServiceRegistry } from "./services";

export interface PlayerPluginsOptions {
  clock: RuntimeClock;
  playerPlugins: readonly DiscoveredPlayerPlugin[];
  animationScale: number;
  reducedMotion(): boolean;
  /** The host's media grant for plugin media. */
  mediaUrl(assetId: string, variantId: string): string;
  stage(): HTMLElement | null;
  diagnostic(pluginId: string, message: string): void;
  /** The host forwards Plugin API v2 `plugin_state` entries. */
  pluginState: boolean;
  /** Present only when the host carries plugin events in both directions. */
  pluginEvents?: PlayerEventsOptions["send"] | undefined;
  /** Present only when the host hands reports to Player Core. */
  pluginReports?: ((message: PluginReportMessageV1) => boolean) | undefined;
  /** Test seam for `player.audio.cue@1`. */
  createAudio?: () => CueAudio;
  externalPluginFrames?: boolean;
  document?: Document;
}

export class PlayerPlugins {
  readonly surfaces: RuntimeSurfaceHost;
  readonly services: PlayerServiceRegistry;
  readonly host: PlayerPluginHost;
  readonly presentation = new PresentationObserver();
  readonly providers: PresentationProviders;
  readonly events: PlayerEvents | null;
  readonly audio: AudioCues;
  private clockOffsetMs = 0;

  constructor(options: PlayerPluginsOptions) {
    this.providers = new PresentationProviders({
      diagnostic: options.diagnostic,
      ...(options.document ? { document: options.document } : {}),
    });
    this.events = options.pluginEvents
      ? new PlayerEvents({
          send: options.pluginEvents,
          diagnostic: options.diagnostic,
        })
      : null;
    this.surfaces = new RuntimeSurfaceHost({
      clock: options.clock,
      animationScale: options.animationScale,
      reducedMotion: options.reducedMotion,
      externalPluginFrames: options.externalPluginFrames === true,
      mediaUrl: options.mediaUrl,
      stage: options.stage,
      diagnostic: options.diagnostic,
      ...(options.document ? { document: options.document } : {}),
    });
    this.audio = new AudioCues({
      resolve: options.mediaUrl,
      ...(options.createAudio ? { createAudio: options.createAudio } : {}),
    });
    const sendReport = options.pluginReports;
    this.services = new PlayerServiceRegistry([
      this.audio.provider(),
      clockService({
        clock: options.clock,
        clockOffsetMs: () => this.clockOffsetMs,
      }),
      fontsService({ resolve: options.mediaUrl }),
      mediaService({ resolve: options.mediaUrl }),
      this.presentation.provider(),
      this.providers.provider(),
      surfaceService({
        surfaces: this.surfaces,
        reducedMotion: options.reducedMotion,
        animationScale: options.animationScale,
      }),
      ...(this.events ? [this.events.provider()] : []),
      ...(sendReport
        ? [
            reportService({
              send: sendReport,
              monotonicNow: () => options.clock.monotonicNow(),
            }),
          ]
        : []),
    ]);
    this.host = new PlayerPluginHost({
      clock: options.clock,
      pluginState: options.pluginState,
      plugins: options.playerPlugins,
      services: this.services,
      diagnostic: options.diagnostic,
    });
  }

  /**
   * One complete plugins snapshot. v1 and external entries reach the surface
   * host; v2 state and declared v1 entries reach the Player Plugin Host.
   */
  receive(
    message: Pick<PluginsMessage, "plugins" | "clockOffsetMs" | "pluginFrames">,
  ): void {
    this.clockOffsetMs = Number.isFinite(message.clockOffsetMs)
      ? message.clockOffsetMs
      : 0;
    this.surfaces.setEntries(
      message.plugins,
      message.clockOffsetMs,
      message.pluginFrames,
    );
    this.host.setState(message.plugins, message.clockOffsetMs);
  }

  setAwake(awake: boolean): void {
    this.surfaces.setAwake(awake);
    this.host.setAwake(awake);
    this.audio.setAwake(awake);
  }

  stop(): void {
    this.providers.clear();
    this.host.stop();
    this.surfaces.stop();
  }
}
