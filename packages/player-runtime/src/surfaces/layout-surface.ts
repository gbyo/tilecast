/**
 * A Layout: a fixed canvas of zones, scaled to the screen. Each zone reports
 * its own render evidence, so a layout whose zones have silently died is
 * distinguishable from one that is working.
 *
 * Zone content is a first-class Widget component (mounted exactly as a
 * fullscreen Widget is), compatibility rendering (RenderNode trees), or
 * media; the zone playlists run on their own zone actors. A web or YouTube
 * Widget zone is the same remote web surface a root item uses, created
 * through the environment, so the Layout never knows how the host isolates
 * the page. Zone evidence is the Layout's: a Widget only says it rendered.
 */
import { createActor } from "xstate";
import { resolveZoneFallback } from "@tilecast/presentation-model";
import type {
  RuntimeItem,
  RuntimeLayoutZone,
  RuntimeLayoutZonePlaylistItem,
} from "../host/contract";
import { TimerGroup } from "../clock/scheduler";
import { layoutPayload, objectFit } from "../engine/model";
import {
  zoneEntry,
  zoneMachine,
  zoneOwesContinuingEvidence,
  type ZoneActor,
} from "../engine/zone-machine";
import {
  applyAutoFit,
  buildRenderNode,
  type AnyNode,
} from "../compat/render-tree-dom";
import {
  buildLayoutPrimitive,
  screenLength,
  type LayoutPrimitiveView,
} from "./layout-primitive-view";
import { cropCss, placementEffectCss } from "../views/layout-effects";
import {
  prepareEntrances,
  type EntranceTarget,
  type RunningEntrance,
} from "../views/layout-entrance";
import type { MediaSurface, SurfaceEnvironment, SurfaceSink } from "./surface";
import type { WidgetInput } from "@tilecast/widget-sdk";
import { keyboardLayout } from "../views/keyboard-layout";
import type { WidgetExecution } from "@tilecast/widget-sdk/executor";
import { ImageSurface } from "./image-surface";
import { inputInBox } from "./visitor-input";
import { HtmlVideoSurface, VIDEO_PROGRESS_INTERVAL_MS } from "./video-surface";
import {
  CROSSFADE_MS,
  fadeIn,
  type RunningTransition,
} from "../transitions/crossfade";
import { ComponentWidgetSurface } from "./component-widget-surface";
import { WidgetSurface } from "./widget-surface";

// A video zone needs its own bound: the host cannot infer a zone's current
// media kind from the layout. Allow several progress-report intervals.
export const ZONE_VIDEO_TIMEOUT_MS = 3 * VIDEO_PROGRESS_INTERVAL_MS;

/** How long the entrances of a Layout wait for its content. */
export const ENTRANCE_WAIT_MS = 1500;

export class LayoutSurface implements MediaSurface {
  readonly element: HTMLDivElement;
  private readonly timers: TimerGroup;
  private readonly zones: ZoneActor[] = [];
  private readonly zoneTeardowns: (() => void)[] = [];
  private readonly nested: MediaSurface[] = [];
  private readonly playlistLifecycles: { activate(): void; pause(): void }[] =
    [];
  private youtubeZones = 0;
  private active = false;
  private readonly widgetMounts: WidgetExecution[] = [];
  private readonly visitorWidgets = new Map<
    string,
    { box: HTMLElement; widget: WidgetExecution }
  >();
  private readonly primitives: LayoutPrimitiveView[] = [];
  private readonly entrances: EntranceTarget[] = [];
  /** Placements that enter and have not shown their content yet. */
  private readonly awaited = new Set<string>();
  private entering: RunningEntrance | null = null;
  private readonly canvasSize: { width: number; height: number };
  private resize: ResizeObserver | null = null;
  private disposed = false;
  private declared = false;
  private readonly declarations: { id: string; rotating: boolean }[] = [];

  constructor(
    item: RuntimeItem,
    private readonly env: SurfaceEnvironment,
  ) {
    const payload = layoutPayload(item)!;
    this.timers = new TimerGroup(env.clock);
    const canvas = document.createElement("div");
    canvas.style.position = "relative";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.overflow = "hidden";
    // On a wall, each panel shows its part of one background.
    const addBackground = (bg: HTMLElement) => {
      bg.style.position = "absolute";
      const crop = payload.backgroundImageViewport;
      if (crop) {
        bg.style.left = `${(-crop.x / crop.width) * 100}%`;
        bg.style.top = `${(-crop.y / crop.height) * 100}%`;
        bg.style.width = `${(crop.canvasWidth / crop.width) * 100}%`;
        bg.style.height = `${(crop.canvasHeight / crop.height) * 100}%`;
      } else {
        bg.style.inset = "0";
        bg.style.width = "100%";
        bg.style.height = "100%";
      }
      canvas.appendChild(bg);
    };
    if (payload.background?.includes("gradient(")) {
      const fill = document.createElement("div");
      fill.style.background = payload.background;
      addBackground(fill);
    } else {
      canvas.style.background = payload.background || "#000";
    }
    if (payload.backgroundImage) {
      const image = document.createElement("img");
      image.alt = "";
      image.src = payload.backgroundImage;
      image.style.objectFit = "cover";
      addBackground(image);
    }
    const w = payload.canvasWidth || 1920;
    const h = payload.canvasHeight || 1080;
    this.canvasSize = { width: w, height: h };
    for (const zone of payload.zones) {
      canvas.appendChild(this.buildZone(zone, w, h));
      if (zone.id) {
        this.declarations.push({
          id: zone.id,
          rotating: zoneOwesContinuingEvidence(zone),
        });
      }
    }
    this.element = canvas;
    if (typeof ResizeObserver !== "undefined") {
      this.resize = new ResizeObserver(() => this.scaleToScreen());
      this.resize.observe(canvas);
    }
  }

  /** Text, borders and corners follow the size that the canvas has here. */
  private scaleToScreen(): void {
    const { clientWidth, clientHeight } = this.element;
    if (this.disposed || !clientWidth || !clientHeight) return;
    const scale = Math.min(
      clientWidth / this.canvasSize.width,
      clientHeight / this.canvasSize.height,
    );
    this.element.style.setProperty("--tc-layout-scale", String(scale));
    for (const primitive of this.primitives) primitive.fit();
  }

  prepare(): Promise<void> {
    // The stage emits layout-shown as soon as prepare resolves. The native
    // host must know every required zone before it can accept that evidence.
    this.declareZones();
    return Promise.resolve();
  }

  private declareZones(): void {
    if (this.declared || this.disposed) return;
    this.declared = true;
    for (const zone of this.declarations) {
      this.env.sink.evidence(
        zone.rotating ? "layout-zone-rotating" : "layout-zone-declared",
        zone.id,
      );
    }
  }

  activate(): Promise<void> {
    if (this.disposed || this.active) return Promise.resolve();
    this.scaleToScreen();
    applyAutoFit(this.element);
    this.active = true;
    this.declareZones();
    this.enter();
    for (const zone of this.playlistLifecycles) zone.activate();
    for (const surface of this.nested) void surface.activate();
    return Promise.resolve();
  }

  /**
   * Covers the placements that enter, and starts them together when their
   * content is ready. A picture that is slow to load does not hold them back
   * for longer than a moment.
   */
  private enter(): void {
    const { entrance } = this.env;
    if (!entrance || this.entrances.length === 0) return;
    this.entering = prepareEntrances(this.entrances, {
      length: screenLength,
      canvas: this.canvasSize,
      delayMs: entrance.delayMs,
    });
    if (!this.entering) return;
    if (this.awaited.size === 0) this.entering.play();
    else
      this.timers.after(ENTRANCE_WAIT_MS, () => {
        if (this.awaited.size === 0) return;
        this.awaited.clear();
        this.entering?.play();
      });
  }

  private contentReady(zoneId: string): void {
    if (this.awaited.delete(zoneId) && this.awaited.size === 0)
      this.entering?.play();
  }

  pause(): void {
    this.active = false;
    this.entering?.cancel();
    for (const zone of this.playlistLifecycles) zone.pause();
    for (const surface of this.nested) surface.pause();
  }

  seek(): Promise<void> {
    return Promise.resolve();
  }

  input(zoneId: string, input: WidgetInput): void {
    const found = this.visitorWidgets.get(zoneId);
    found?.widget.input(inputInBox(found.box, input));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.resize?.disconnect();
    this.entering?.cancel();
    this.timers.cancelAll();
    for (const surface of this.nested) surface.dispose();
    for (const zone of this.zones) {
      zone.send({ type: "PAUSE", epoch: zone.getSnapshot().context.epoch });
      zone.stop();
    }
    for (const teardown of this.zoneTeardowns) teardown();
    for (const mount of this.widgetMounts) mount.dispose();
  }

  private buildZone(
    zone: RuntimeLayoutZone,
    canvasWidth: number,
    canvasHeight: number,
  ): HTMLElement {
    const el = document.createElement("div");
    el.dataset.tilecastZone = zone.id;
    el.style.position = "absolute";
    el.style.left = `${(zone.x / canvasWidth) * 100}%`;
    el.style.top = `${(zone.y / canvasHeight) * 100}%`;
    el.style.width = `${(zone.width / canvasWidth) * 100}%`;
    el.style.height = `${(zone.height / canvasHeight) * 100}%`;
    el.style.opacity = String(zone.opacity ?? 1);
    el.style.overflow = "hidden";
    if (zone.radius) el.style.borderRadius = screenLength(zone.radius);
    const primitive = zone.render
      ? buildLayoutPrimitive(zone.render as AnyNode)
      : null;
    Object.assign(
      el.style,
      placementEffectCss(
        zone,
        primitive !== null || zone.image !== undefined,
        screenLength,
      ),
    );
    // A host can draw web content in a view of its own, which stays in place.
    if (zone.entrance && !zone.remoteWeb) {
      this.awaited.add(zone.id);
      this.entrances.push({
        element: el,
        entrance: zone.entrance,
        opacity: zone.opacity ?? 1,
        rotation: zone.rotation,
        shadow: zone.shadow,
        text: primitive?.text,
      });
    }
    const rendered = () => {
      if (this.disposed) return;
      this.contentReady(zone.id);
      this.env.sink.evidence("layout-zone-rendered", zone.id);
    };
    const zoneFailed = (message: string) => {
      this.contentReady(zone.id);
      if (!this.disposed) this.env.sink.zoneFailed(zone.id, message);
    };

    if (zone.component) {
      const widgets = this.env.widgets;
      if (zone.component.hidden) {
        requestAnimationFrame(rendered);
      } else if (!widgets) {
        zoneFailed("widget components are unavailable");
      } else {
        let readinessReported = false;
        const { visitor } = this.env;
        const interactive = zone.widgetInput && visitor;
        const widget = widgets.mount(
          el,
          zone.component,
          (state) => {
            if (this.disposed) return;
            if (state.state === "error") {
              zoneFailed(`widget ${state.code}`);
              return;
            }
            // Readiness evidence is a first-render signal. Later lifecycle
            // errors still report through the Layout failure path.
            if (
              readinessReported ||
              (state.state !== "ready" && state.state !== "empty")
            ) {
              return;
            }
            readinessReported = true;
            rendered();
          },
          interactive
            ? {
                interaction: {
                  events: Object.keys(zone.widgetInput!.on),
                  view: visitor.view(zone.id),
                  textInput:
                    zone.widgetInput!.input.includes("text") &&
                    keyboardLayout(zone.component.regional.locale) !== null,
                },
                onAction: (action) =>
                  visitor.message(zone.id, { type: "action", ...action }),
                onView: (view) =>
                  visitor.message(zone.id, { type: "view", view }),
                onTextRequest: ({ value, label, y }) =>
                  visitor.message(zone.id, {
                    type: "text",
                    value,
                    // The author's words, so a Widget cannot ask for a PIN.
                    label: zone.widgetInput!.label || label,
                    y: zone.y + (y * zone.height) / (el.offsetHeight || 1),
                  }),
              }
            : undefined,
        );
        this.widgetMounts.push(widget);
        if (interactive) this.visitorWidgets.set(zone.id, { box: el, widget });
      }
    } else if (zone.render) {
      if (primitive) this.primitives.push(primitive);
      const node =
        primitive?.element ??
        buildRenderNode(zone.render, {
          clock: this.env.clock,
          timers: this.timers,
        });
      el.appendChild(node);
      // A render node is only evidence once its first frame has painted.
      requestAnimationFrame(() => {
        if (node.isConnected) rendered();
      });
    } else if (zone.image) {
      const img = document.createElement("img");
      img.alt = "";
      img.style.width = "100%";
      img.style.height = "100%";
      img.style.objectFit = objectFit(zone.image.fit);
      Object.assign(img.style, cropCss(zone.image.crop));
      // On load, not on append: an image that never decodes is not evidence
      // that anything appeared in the zone.
      img.onload = rendered;
      img.onerror = () => zoneFailed("image failed to load");
      img.src = zone.image.src;
      this.zoneTeardowns.push(() => {
        img.onload = null;
        img.onerror = null;
      });
      el.appendChild(img);
    } else if (zone.remoteWeb) {
      this.startRemoteZone(el, zone, rendered);
    } else if (zone.playlistItems && zone.playlistItems.length > 0) {
      this.startZonePlaylist(
        el,
        zone.playlistItems,
        zone.id,
        rendered,
        zoneFailed,
        zone.loop ?? true,
        zone.fallback ?? "background",
      );
    } else {
      // Mark an empty zone rendered so it does not remain in the pending set.
      queueMicrotask(rendered);
    }
    return el;
  }

  private startRemoteZone(
    container: HTMLElement,
    zone: RuntimeLayoutZone,
    rendered: () => void,
  ): void {
    const spec = zone.remoteWeb!;
    const sink = this.env.sink;
    const zoneFailed = (message: string) => {
      if (!this.disposed) sink.zoneFailed(zone.id, message);
    };
    if (spec.content.kind === "youtube" && this.youtubeZones++ > 0) {
      // One YouTube player plays at a time (YouTube Required Minimum
      // Functionality). The server refuses such Layouts; an older one that
      // still arrives shows the first player only.
      queueMicrotask(() => zoneFailed("youtube_concurrent_player"));
      return;
    }
    const zoneSink: SurfaceSink = {
      ended: () => undefined,
      failed: (message) => zoneFailed(message),
      resumed: () => undefined,
      evidence: (kind) => {
        if (!this.disposed) sink.evidence(kind, zone.id);
      },
      websiteFailed: (reason) => zoneFailed("website failed: " + reason),
      websiteRecovered: (unverifiable) => sink.websiteRecovered(unverifiable),
      fallbackShown: rendered,
      zoneFailed: (id, message) => sink.zoneFailed(id, message),
      // Empty Widget state inside a zone must not advance the containing
      // Layout's fullscreen playlist occurrence.
      widgetEmpty: () => undefined,
    };
    const surface = this.env.remoteWeb?.(
      {
        id: zone.id,
        kind: spec.content.kind === "youtube" ? "youtube" : "website",
        src: spec.content.kind === "page" ? spec.content.url : "",
        durationMs: null,
        fitMode: "fill",
        audioEnabled: false,
        volume: 0,
        videoStartOffsetMs: null,
        videoEndOffsetMs: null,
        remoteWeb: spec,
      },
      zoneSink,
    );
    if (!surface) {
      queueMicrotask(() =>
        zoneFailed("remote web is not available on this display"),
      );
      return;
    }
    this.nested.push(surface);
    container.appendChild(surface.element);
    surface.prepare().then(
      (readiness) => {
        if (this.disposed) return;
        // A frame load the host could not verify is an attempt, not a
        // rendered zone.
        if (readiness?.unverifiable === true) {
          sink.evidence("website-unverifiable", zone.id);
        } else {
          sink.evidence("website-loaded", zone.id);
          rendered();
        }
        if (this.active) void surface.activate();
      },
      (error: unknown) =>
        zoneFailed(String((error as Error)?.message ?? error)),
    );
  }

  private startZonePlaylist(
    container: HTMLElement,
    items: RuntimeLayoutZonePlaylistItem[],
    zoneId: string,
    onReady: () => void,
    zoneFailed: (message: string) => void,
    loop: boolean,
    fallback: "hide" | "background" | "previous",
  ): void {
    container.style.visibility = "visible";
    const owned = new Set<MediaSurface>();
    const youtube = new Set<MediaSurface>();
    const hasYouTube = items.some(
      (entry) =>
        entry.kind === "remote-web" &&
        entry.remoteWeb.content.kind === "youtube",
    );
    const youtubeAllowed = !hasYouTube || this.youtubeZones++ === 0;
    let visible: MediaSurface | null = null;
    let current: { activate(): void; pause(): void } | null = null;
    let mounted = -1;
    let transition: RunningTransition | null = null;
    let transitionToken = 0;
    const frames = new Set<number>();
    const watchdog = new TimerGroup(this.env.clock);
    const cancelTransition = () => {
      transitionToken += 1;
      for (const frame of frames) cancelAnimationFrame(frame);
      frames.clear();
      transition?.cancel();
      transition = null;
    };
    const release = (surface: MediaSurface) => {
      surface.dispose();
      surface.element.remove();
      owned.delete(surface);
      youtube.delete(surface);
    };
    const actor = createActor(zoneMachine, {
      input: { items, loop, clock: this.env.clock, onReady },
    });
    this.zoneTeardowns.push(() => {
      watchdog.cancelAll();
      cancelTransition();
      for (const frame of frames) cancelAnimationFrame(frame);
      frames.clear();
      for (const surface of owned) release(surface);
      visible = null;
      current = null;
    });
    this.playlistLifecycles.push({
      activate: () => {
        actor.send({ type: "RESUME", epoch: mounted });
        current?.activate();
      },
      pause: () => {
        actor.send({ type: "PAUSE", epoch: mounted });
        current?.pause();
      },
    });

    actor.subscribe((snapshot) => {
      const { epoch } = snapshot.context;
      if (epoch === mounted || this.disposed) return;
      mounted = epoch;
      watchdog.cancelAll();
      const selected = zoneEntry({ ...snapshot.context, items });
      if (!selected) return;
      const { entry } = selected;
      cancelTransition();
      for (const surface of owned) {
        if (surface !== visible || youtube.has(surface)) {
          if (surface === visible) visible = null;
          release(surface);
        }
      }
      let failedOnce = false;
      let prepared = false;
      let accepted = false;
      let activating = false;
      let activation = 0;
      const isCurrent = () =>
        !this.disposed && epoch === mounted && !failedOnce;
      const failed = (message: string) => {
        if (!isCurrent()) return;
        failedOnce = true;
        watchdog.cancelAll();
        activation += 1;
        cancelTransition();
        zoneFailed(message);
        const decision = resolveZoneFallback(true, fallback, visible !== null);
        for (const surface of owned) {
          if (decision !== "previous" || surface !== visible) release(surface);
        }
        if (decision === "previous" && visible) {
          visible.pause();
          visible.element.style.visibility = "visible";
        } else {
          visible = null;
          container.style.visibility =
            decision === "hide" ? "hidden" : "visible";
        }
        actor.send({ type: "MEDIA_FAILED", epoch });
      };
      let completed = false;
      const armVideoWatchdog = () => {
        watchdog.cancelAll();
        if (
          entry.kind !== "video" ||
          !isCurrent() ||
          !this.active ||
          (completed && !selected.loop)
        )
          return;
        watchdog.after(ZONE_VIDEO_TIMEOUT_MS, () =>
          failed(
            accepted ? "video progress timeout" : "video readiness timeout",
          ),
        );
      };
      const zoneSink: SurfaceSink = {
        ...this.env.sink,
        failed,
        websiteFailed: (reason) => failed(`website failed: ${reason}`),
        websiteRecovered: (unverifiable) => {
          if (isCurrent()) this.env.sink.websiteRecovered(unverifiable);
        },
        fallbackShown: () => undefined,
        widgetEmpty: () => undefined,
        ended: (source) => {
          if (!isCurrent() || !this.active || !accepted || completed) return;
          completed = true;
          if (selected.loop) return;
          watchdog.cancelAll();
          if (source === "end-offset") incoming.pause();
          actor.send({ type: "MEDIA_ENDED", epoch });
        },
        resumed: () => {
          completed = false;
        },
        evidence: (kind) => {
          if (isCurrent() && this.active && accepted) {
            if (kind === "video-progress") armVideoWatchdog();
            this.env.sink.evidence(kind, zoneId);
          }
        },
      };
      const media =
        entry.kind === "image" || entry.kind === "video" ? entry : null;
      const item: RuntimeItem = {
        id: entry.id,
        kind:
          entry.kind === "remote-web"
            ? entry.remoteWeb.content.kind === "youtube"
              ? "youtube"
              : "website"
            : entry.kind,
        src: media?.src ?? "",
        durationMs: entry.durationMs,
        fitMode: media?.fit ?? "fill",
        audioEnabled: media
          ? !media.muted
          : entry.kind === "remote-web"
            ? (entry.audioEnabled ?? false)
            : false,
        volume:
          media?.volume ??
          (entry.kind === "remote-web" ? (entry.volume ?? 0) : 0),
        videoStartOffsetMs: media?.videoStartOffsetMs ?? null,
        videoEndOffsetMs: media?.videoEndOffsetMs ?? null,
        ...(entry.kind === "widget" ? { widget: entry.widget } : {}),
        ...(entry.kind === "remote-web" ? { remoteWeb: entry.remoteWeb } : {}),
      };
      let incoming: MediaSurface;
      try {
        const environment = { ...this.env, sink: zoneSink };
        switch (entry.kind) {
          case "image":
            incoming = new ImageSurface(item);
            break;
          case "video":
            // The outgoing item stays up until this one has a frame to show,
            // as on the stage: a playing video can still present nothing.
            incoming = new HtmlVideoSurface(item, environment, epoch, {
              presentFirstFrame: true,
              canReportProgress: () => isCurrent() && this.active && accepted,
            });
            break;
          case "widget":
            incoming =
              "component" in entry.widget
                ? new ComponentWidgetSurface(item, environment)
                : new WidgetSurface(item, environment);
            break;
          case "remote-web": {
            // Reserve YouTube ownership for the whole zone, including while
            // the zone is preparing or transitioning to another occurrence.
            if (entry.remoteWeb.content.kind === "youtube" && !youtubeAllowed)
              throw new Error("youtube_concurrent_player");
            const surface = this.env.remoteWeb?.(item, zoneSink);
            if (!surface)
              throw new Error("remote web is not available on this display");
            incoming = surface;
            break;
          }
        }
      } catch (error) {
        queueMicrotask(() => failed(String(error)));
        return;
      }
      const element = incoming.element;
      element.dataset.tilecastZoneItem = entry.id;
      element.style.position = "absolute";
      element.style.inset = "0";
      element.style.width = "100%";
      element.style.height = "100%";
      // The zone clips a zoomed picture and rounds its corners.
      if (media?.crop) Object.assign(element.style, cropCss(media.crop));
      else element.style.borderRadius = screenLength(entry.radius ?? 0);
      // Staged transparent until show() fades it in (or cuts to it). Media
      // stays visible while staged: an engine need not present a hidden
      // video's frames, and the first-frame wait needs one. Other content is
      // also hidden until it is activated, as before.
      element.style.opacity = "0";
      if (entry.kind !== "image" && entry.kind !== "video") {
        element.style.visibility = "hidden";
      }
      owned.add(incoming);
      if (
        entry.kind === "remote-web" &&
        entry.remoteWeb.content.kind === "youtube"
      )
        youtube.add(incoming);
      container.appendChild(element);

      const show = () => {
        const outgoing = visible;
        visible = incoming;
        const replacing = outgoing !== null && outgoing !== incoming;
        if (
          replacing &&
          (entry.transition === "fade" || entry.transition === "crossfade") &&
          this.env.animationScale > 0 &&
          typeof element.animate === "function"
        ) {
          // Only the incoming item fades, above the outgoing one, which stays
          // opaque until the fade ends. Fading both exposes the zone behind
          // them and dips the picture in the middle of every dissolve.
          const running = fadeIn(
            element,
            CROSSFADE_MS * this.env.animationScale,
          );
          transition = running;
          const token = transitionToken;
          void running.finished.then(() => {
            if (token !== transitionToken) return;
            release(outgoing);
            if (transition === running) transition = null;
          });
          return;
        }
        element.style.removeProperty("opacity");
        if (replacing) release(outgoing);
      };
      const activate = () => {
        if (!isCurrent() || !this.active || activating) return;
        armVideoWatchdog();
        if (!prepared) return;
        activating = true;
        const token = ++activation;
        container.style.visibility = "visible";
        element.style.visibility = "visible";
        // Enabling native looping on a prepared, paused video can stall
        // WebKit's play call. Apply the policy once playback has started.
        if (incoming instanceof HtmlVideoSurface) incoming.element.loop = false;
        void incoming.activate().then(
          () => {
            if (!isCurrent() || token !== activation) return;
            activating = false;
            if (!this.active) return;
            if (incoming instanceof HtmlVideoSurface)
              incoming.element.loop = selected.loop;
            if (accepted) return;
            const ready = () => {
              if (
                !isCurrent() ||
                !this.active ||
                token !== activation ||
                accepted
              )
                return;
              accepted = true;
              armVideoWatchdog();
              show();
              actor.send({ type: "MEDIA_READY", epoch });
            };
            if (entry.kind === "widget") {
              const frame = requestAnimationFrame(() => {
                frames.delete(frame);
                ready();
              });
              frames.add(frame);
            } else ready();
          },
          (error: unknown) =>
            failed(String((error as Error)?.message ?? error)),
        );
      };
      current = {
        activate,
        pause: () => {
          watchdog.cancelAll();
          activation += 1;
          activating = false;
          for (const surface of owned) surface.pause();
        },
      };
      armVideoWatchdog();
      incoming.prepare().then(
        () => {
          if (!isCurrent()) return;
          prepared = true;
          activate();
        },
        (error: unknown) => failed(String((error as Error)?.message ?? error)),
      );
    });
    this.zones.push(actor);
    actor.start();
  }
}
