/**
 * The Browser Host's side of `remoteWeb: "host-view"`. Each surface is a
 * single-use container document the service worker serves (see plan.ts);
 * the Runtime frames it as a `frame-uri` target. This class registers the
 * container, relays the container's bounded events to the Runtime and sends
 * it the Runtime's closed commands. It never scripts a remote page.
 */
import type {
  RemoteWebCreateResultV1,
  RemoteWebEventV1,
  RemoteWebSurfaceSpecV1,
  TilecastRuntimeHostV1,
} from "@tilecast/player-runtime/host-contract";
import {
  MAX_SURFACES,
  REMOTE_WEB_ROUTE,
  newToken,
  planSurface,
  type BrowserFeatures,
  type FramePlan,
} from "./plan";
import { COMMAND_TYPE, frameEvent, type FrameCommand } from "./messages";

/** Hands a planned container to the worker; true once it can be served. */
export type RegisterContainer = (
  token: string,
  plan: FramePlan,
  frameSources: string[],
) => Promise<boolean>;

interface Surface {
  surfaceId: string;
  token: string;
  /** The container's window, known from its first event. */
  source: MessageEventSource | null;
  visible: boolean;
  muted: boolean;
}

export const LIMIT_EXCEEDED = "limit_exceeded";
export const UNAVAILABLE = "unavailable";
const SURFACE_ID = /^[a-z0-9-]{1,48}$/;

export function browserFeatures(): BrowserFeatures {
  return {
    credentialless:
      typeof HTMLIFrameElement !== "undefined" &&
      "credentialless" in HTMLIFrameElement.prototype,
  };
}

export class BrowserRemoteWeb {
  private readonly surfaces = new Map<string, Surface>();
  private readonly byToken = new Map<string, Surface>();
  private readonly onMessage = (event: MessageEvent) => this.receive(event);

  constructor(
    private readonly deliver: (event: RemoteWebEventV1) => void,
    private readonly register: RegisterContainer,
    private readonly features: BrowserFeatures = browserFeatures(),
    private readonly win: Window = window,
  ) {
    this.win.addEventListener("message", this.onMessage);
  }

  stop(): void {
    this.win.removeEventListener("message", this.onMessage);
    for (const surface of [...this.surfaces.values()])
      this.destroy(surface.surfaceId);
  }

  /** Live surfaces, for diagnostics and tests. */
  describe(): { live: number } {
    return { live: this.surfaces.size };
  }

  members(): NonNullable<TilecastRuntimeHostV1["remoteWeb"]> {
    return {
      // No separate remote process exists to recover.
      reportRecovered: () => undefined,
      create: (spec) => this.create(spec),
      // The frame sizes itself in the Runtime's layout.
      updateViewport: () => undefined,
      setVisible: (surfaceId, visible) => {
        const surface = this.surfaces.get(surfaceId);
        if (!surface) return;
        surface.visible = visible;
        this.command(surface, visible ? "show" : "hide");
      },
      setMuted: (surfaceId, muted) => {
        const surface = this.surfaces.get(surfaceId);
        if (!surface) return;
        surface.muted = muted;
        this.command(surface, muted ? "mute" : "unmute");
      },
      reload: (surfaceId) => {
        const surface = this.surfaces.get(surfaceId);
        if (surface) this.command(surface, "reload");
      },
      destroy: (surfaceId) => this.destroy(surfaceId),
    };
  }

  private async create(
    spec: RemoteWebSurfaceSpecV1,
  ): Promise<RemoteWebCreateResultV1> {
    if (!SURFACE_ID.test(spec.surfaceId) || this.surfaces.has(spec.surfaceId))
      return { ok: false, code: "bad_surface_id" };
    if (this.surfaces.size >= MAX_SURFACES)
      return { ok: false, code: LIMIT_EXCEEDED };
    const token = newToken();
    const planned = planSurface(
      spec,
      token,
      this.win.location.origin,
      this.features,
    );
    if (!planned.ok) return planned;
    const surface: Surface = {
      surfaceId: spec.surfaceId,
      token,
      source: null,
      visible: spec.visible,
      muted: spec.muted,
    };
    this.surfaces.set(spec.surfaceId, surface);
    this.byToken.set(token, surface);
    let registered = false;
    try {
      registered = await this.register(
        token,
        planned.plan,
        planned.frameSources,
      );
    } catch {
      registered = false;
    }
    if (!registered || !this.surfaces.has(spec.surfaceId)) {
      this.forget(surface);
      return { ok: false, code: UNAVAILABLE };
    }
    return {
      ok: true,
      target: { kind: "frame-uri", uri: REMOTE_WEB_ROUTE + token },
    };
  }

  private receive(event: MessageEvent): void {
    if (event.origin !== this.win.location.origin || !event.source) return;
    const message = frameEvent(event.data);
    if (!message) return;
    const surface = this.byToken.get(message.token);
    if (!surface) return;
    if (surface.source === null) {
      surface.source = event.source;
      // The container starts hidden and muted; bring it to the Runtime's state.
      this.command(surface, surface.visible ? "show" : "hide");
      this.command(surface, surface.muted ? "mute" : "unmute");
    } else if (surface.source !== event.source) return;
    this.deliver({
      surfaceId: surface.surfaceId,
      kind: message.kind,
      ...(message.code ? { code: message.code } : {}),
      ...(message.presentation ? { presentation: message.presentation } : {}),
    });
  }

  private command(surface: Surface, command: FrameCommand): void {
    const source = surface.source as Window | null;
    if (!source) return;
    source.postMessage(
      { type: COMMAND_TYPE, token: surface.token, command },
      this.win.location.origin,
    );
  }

  private destroy(surfaceId: string): void {
    const surface = this.surfaces.get(surfaceId);
    if (!surface) return;
    this.command(surface, "dispose");
    this.forget(surface);
  }

  private forget(surface: Surface): void {
    this.surfaces.delete(surface.surfaceId);
    this.byToken.delete(surface.token);
  }
}

/**
 * Registers containers with the controlling service worker. The worker
 * answers on a private channel once the container can be served.
 */
export function workerRegistration(
  container: ServiceWorkerContainer = navigator.serviceWorker,
  timeoutMs = 5_000,
): RegisterContainer {
  return (token, plan, frameSources) =>
    new Promise<boolean>((resolve) => {
      const controller = container.controller;
      if (!controller) {
        resolve(false);
        return;
      }
      const channel = new MessageChannel();
      const timer = setTimeout(() => resolve(false), timeoutMs);
      channel.port1.onmessage = (event: MessageEvent) => {
        clearTimeout(timer);
        channel.port1.close();
        resolve((event.data as { ok?: unknown })?.ok === true);
      };
      controller.postMessage(
        { type: "remote-web-register", token, plan, frameSources },
        [channel.port2],
      );
    });
}
