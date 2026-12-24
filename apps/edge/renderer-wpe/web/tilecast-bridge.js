/*
 * Tilecast WPE host adapter: implements TilecastRuntimeHostV1 (the shared
 * Player Runtime's host contract, packages/player-runtime/src/host/
 * contract.ts) on two WebKit script message handlers owned by
 * tilecast-renderer-wpe.
 *
 * Injected by the renderer host at document start, top frame only, and only
 * on tilecast://runtime/ pages. Remote content never sees it.
 *
 *   host → page: globalThis.__tilecastHost.receive(name, json)
 *   page → host: webkit.messageHandlers.tilecast.postMessage({type, ...})
 *                webkit.messageHandlers.tilecastRequest.postMessage({...})
 *
 * Remote web surfaces (`remoteWeb: "host-view"`) are served by the renderer
 * host through the isolated helper tilecast-web-renderer-wpe; the page gets
 * back only an opaque tcweb:// media URI (docs/tilecast-edge-remote-web-
 * threat-review.md). The host validates every request again.
 *
 * This file only translates. It holds no presentation policy: projection,
 * timing, transitions and evidence all belong to the runtime. The page never
 * names paths, commands or credentials. Reports are tagged with the activation
 * the runtime is actually showing, so the daemon can discard reports that
 * belong to a replaced presentation.
 */
(() => {
  "use strict";

  if (
    window.parent !== window ||
    location.href !== "tilecast://runtime/index.html"
  )
    return;
  const requests = new Map();
  let requestId = 0;
  const emitNative = (name, value) => {
    const raw = JSON.stringify(value);
    if (new TextEncoder().encode(raw).length > 65536)
      throw new Error("Host request exceeds its bound");
    document.dispatchEvent(new CustomEvent(name, { detail: raw }));
  };
  document.addEventListener("tilecast-native-answer", (event) => {
    if (
      event.target !== document ||
      typeof event.detail !== "string" ||
      new TextEncoder().encode(event.detail).length > 65536
    )
      return;
    let answer;
    try {
      answer = JSON.parse(event.detail);
    } catch {
      return;
    }
    const pending = requests.get(answer?.id);
    if (!pending) return;
    requests.delete(answer.id);
    clearTimeout(pending.timer);
    if (answer.ok === true) pending.resolve(answer.value);
    else pending.reject(new Error("Host request failed"));
  });
  const handlers = {
    tilecast: {
      postMessage: (message) => emitNative("tilecast-native-report", message),
    },
    tilecastRequest: {
      postMessage: (message) =>
        new Promise((resolve, reject) => {
          if (requests.size >= 8 || requestId >= Number.MAX_SAFE_INTEGER) {
            reject(new Error("Host request unavailable"));
            return;
          }
          const id = ++requestId;
          const timer = setTimeout(() => {
            requests.delete(id);
            reject(new Error("Host request timed out"));
          }, 60000);
          requests.set(id, { resolve, reject, timer });
          try {
            emitNative("tilecast-native-request", { id, message });
          } catch (error) {
            requests.delete(id);
            clearTimeout(timer);
            reject(error);
          }
        }),
    },
  };
  const post = (message) => handlers.tilecast.postMessage(message);
  const text = (value, max) => String(value == null ? "" : value).slice(0, max);

  const listeners = new Set();
  let current = null; // { activationId, generation } the runtime was given
  let currentBody = null;
  let lastPresentation = null;
  let lastPlugins = null;

  const emit = (message) => {
    if (message.type === "presentation") lastPresentation = message;
    if (message.type === "plugins") lastPlugins = message;
    for (const listener of listeners) {
      try {
        listener(message);
      } catch (error) {
        console.error("tilecast host listener failed", error);
      }
    }
  };

  const sameActivation = (a, b) =>
    !!a &&
    !!b &&
    a.activationId === b.activationId &&
    a.generation === b.generation;

  // The IPC contract uses the runtime's evidence vocabulary in snake_case
  // (edge_protocol::ipc::event::EvidenceKind).
  const EVIDENCE = new Set([
    "item-started",
    "item-transition",
    "video-progress",
    "image-shown",
    "widget-shown",
    "widget-empty",
    "widget-alive",
    "layout-shown",
    "layout-alive",
    "layout-zone-rendered",
    "layout-zone-declared",
    "layout-zone-rotating",
    "website-loaded",
    "website-alive",
    "surface-shown",
  ]);

  const activate = (data) => {
    const activation = {
      activationId: text(data.activationId, 36),
      generation: Number(data.generation),
    };
    const body = JSON.stringify([data.presentation, data.projection]);
    if (sameActivation(current, activation) && body === currentBody) {
      // The daemon re-sends the current activation after a reconnect; the
      // runtime is already showing it.
      post({ type: "presentation.accepted", activation: current });
      return;
    }
    // The same activation with a different document is the daemon replacing
    // an "unavailable" surface once this renderer can show the presentation
    // (remote web became available after start).
    current = activation;
    currentBody = body;
    const message = {
      type: "presentation",
      presentation: data.presentation,
      activation,
    };
    const timing = data.timing;
    if (timing && typeof timing === "object") {
      message.timing = {
        groupId: timing.groupId,
        anchorMs: timing.anchorUnixMs,
        durationsMs: timing.durationsMs,
        clockOffsetMs: timing.clockOffsetMs,
      };
    }
    if (data.projection && typeof data.projection === "object") {
      message.projection = data.projection;
    }
    emit(message);
  };

  const host = {
    receive(name, json) {
      let data;
      try {
        data = JSON.parse(json);
      } catch {
        return false;
      }
      switch (name) {
        case "presentation.activate":
          activate(data);
          return true;
        case "plugin.state":
          emit({
            type: "plugins",
            plugins: data.plugins,
            pluginFrames: data.pluginFrames || [],
            clockOffsetMs: data.clockOffsetMs,
          });
          return true;
        case "presentation.clear":
          current = null;
          currentBody = null;
          emit({ type: "presentation", presentation: { state: "sleep" } });
          return true;
        case "presentation.identify":
          emit({
            type: "identify",
            name: data.name,
            durationSeconds: data.durationSeconds,
          });
          return true;
        case "remote-web.event": {
          const event = {
            surfaceId:
              typeof data.surfaceId === "string"
                ? text(data.surfaceId, 48)
                : null,
            kind: text(data.kind, 32),
          };
          if (typeof data.code === "string") event.code = text(data.code, 32);
          emit({ type: "remote-web", event });
          return true;
        }
        case "renderer.command":
          if (data.command === "retry_item")
            emit({ type: "command", command: "retry-item" });
          if (data.command === "skip_item")
            emit({ type: "command", command: "skip-item" });
          return true;
        default:
          return false;
      }
    },
  };
  Object.defineProperty(globalThis, "__tilecastHost", {
    value: Object.freeze(host),
    configurable: false,
  });

  const engineVersion =
    (/AppleWebKit\/([0-9.]+)/.exec(navigator.userAgent) || [])[1] || "";

  const runtimeHost = {
    contractVersion: 1,
    info: Object.freeze({
      host: "wpe",
      hostVersion: "",
      engine: "webkit",
      engineVersion,
    }),
    capabilities: Object.freeze({
      // Remote websites and YouTube render in the isolated helper; the runtime
      // shows their frames as tcweb:// media. Whether the helper is running
      // is the host's business: a create then fails with a typed code, and
      // tilecastd sends remote web only after the helper answered.
      remoteWeb: handlers.tilecastRequest ? "host-view" : null,
      // tilecastd builds the group anchor from the manifest; the runtime owns
      // the shared timeline.
      synchronizedPlayback: true,
      setup: !!handlers.tilecastRequest,
      // tilecastd adds `phoneSetup` to the setup presentation and accepts
      // setup.resume_phone_setup.
      phoneSetup: !!handlers.tilecastRequest,
      // tilecastd browses Avahi; an empty list is a valid answer.
      discovery: !!handlers.tilecastRequest,
      // Verified sandbox frames arrive over the daemon's tcwidget scheme
      // handler, which sees every subframe navigation, so the runtime
      // keeps its default iframe-sandbox attribute on top of the served
      // response policy.
      externalFrames: true,
      // External Plugin surfaces are a separate ABI (plugin.external-runtime@1)
      // from external Widget frames. They execute through the same verified,
      // navigation-filtered frame channel with a stricter response policy
      // and independent grants. tilecastd reports the matching heartbeat
      // capability; the two must change together.
      externalPluginFrames: true,
      // Plugin API v2: tilecastd forwards plugin_state entries in the
      // plugins snapshot, with grants for their declared media, so the
      // Runtime reports its Player Plugin Host and services. tilecastd
      // reports the same capabilities; the two must change together.
      pluginState: true,
      // Plugin media is addressed by identity at tcmedia://variant/ and
      // authorized by the aliases in the current plugin state.
      variantMedia: true,
      // The DRM platform delivers touch and pointer input to the document,
      // and tilecastd holds an ordinary change while a visitor uses the
      // screen. tilecastd reports the same capability; the two must change
      // together.
      interaction: true,
      // Edge shows the pulse logo outside active hours; other hosts omit this
      // and keep the Cast logo.
      outsideHoursLogo: "pulse",
      // AirPlay: the renderer relays a session's stream to
      // tcpresent://cap/<sourceId>. tilecastd sends sourceId only to a
      // renderer that advertised external-presentation-video-v1, so without
      // the elements the view keeps the ready page.
      externalPresentationVideo: true,
    }),
    subscribe(listener) {
      listeners.add(listener);
      if (lastPresentation) listener(lastPresentation);
      if (lastPlugins) listener(lastPlugins);
      return () => listeners.delete(listener);
    },
    ready(ready) {
      post({ type: "runtime.ready", support: ready?.support });
    },
    presentationResult(result) {
      if (!result.activation || !sameActivation(result.activation, current))
        return;
      if (result.outcome === "accepted") {
        post({ type: "presentation.accepted", activation: current });
      } else {
        post({
          type: "presentation.rejected",
          activation: current,
          code: text(result.code || "runtime_error", 64),
          message: text(result.message, 240),
        });
      }
    },
    reportEvidence(report) {
      if (!report.activation || !sameActivation(report.activation, current))
        return;
      if (!EVIDENCE.has(report.kind)) return;
      const message = {
        type: "renderer.progress",
        activation: current,
        kind: report.kind.replace(/-/g, "_"),
      };
      if (report.itemId != null) message.itemId = text(report.itemId, 160);
      if (report.zoneId != null) message.zoneId = text(report.zoneId, 160);
      post(message);
    },
    reportPlaybackError(report) {
      if (!report.activation || !sameActivation(report.activation, current))
        return;
      const message = {
        type: "renderer.item_error",
        activation: current,
        code: "playback_error",
        message: text(report.message, 240),
      };
      if (report.itemId != null) message.itemId = text(report.itemId, 160);
      post(message);
    },
    interaction: Object.freeze({
      reportSession(report) {
        if (!report.activation || !sameActivation(report.activation, current))
          return;
        const message = {
          type: "renderer.interaction_session",
          activation: current,
          sessionId: text(report.sessionId, 64),
          state: report.state,
          away: report.away === true,
          pages: report.pages,
          actions: report.actions.map((action) => ({
            layoutId: text(action.layoutId, 36),
            placementId: text(action.placementId, 36),
            count: action.count,
          })),
        };
        if (report.state === "active") {
          message.maxSessionSeconds = report.maxSessionSeconds;
          message.privateInput = report.privateInput === true;
        } else {
          message.reason = report.reason;
        }
        post(message);
      },
    }),
    // The whole remote web surface: closed, typed requests. Nothing here
    // reaches a remote page; the host rebuilds and validates each request.
    remoteWeb: Object.freeze({
      reportRecovered() {
        post({ type: "remote_web.recovered" });
      },
      create(spec) {
        if (!handlers.tilecastRequest) {
          return Promise.resolve({ ok: false, code: "unavailable" });
        }
        const viewport = (spec && spec.viewport) || {};
        return handlers.tilecastRequest
          .postMessage({
            type: "remote_web.create",
            spec: {
              surfaceId: text(spec && spec.surfaceId, 48),
              content: spec && spec.content,
              viewport: {
                width: Number(viewport.width),
                height: Number(viewport.height),
                deviceScale: Number(viewport.deviceScale) || 1,
              },
              muted: !!(spec && spec.muted),
              visible: !!(spec && spec.visible),
            },
          })
          .then(
            (result) =>
              result && result.ok === true
                ? {
                    ok: true,
                    target: { kind: "media-uri", uri: text(result.uri, 80) },
                  }
                : {
                    ok: false,
                    code: text((result && result.code) || "unavailable", 32),
                  },
            () => ({ ok: false, code: "unavailable" }),
          );
      },
      updateViewport(surfaceId, viewport) {
        post({
          type: "remote_web.viewport",
          surfaceId: text(surfaceId, 48),
          width: Number(viewport && viewport.width),
          height: Number(viewport && viewport.height),
          deviceScale: Number(viewport && viewport.deviceScale) || 1,
        });
      },
      setVisible(surfaceId, visible) {
        post({
          type: "remote_web.visible",
          surfaceId: text(surfaceId, 48),
          visible: !!visible,
        });
      },
      setMuted(surfaceId, muted) {
        post({
          type: "remote_web.muted",
          surfaceId: text(surfaceId, 48),
          muted: !!muted,
        });
      },
      reload(surfaceId) {
        post({ type: "remote_web.reload", surfaceId: text(surfaceId, 48) });
      },
      destroy(surfaceId) {
        post({ type: "remote_web.destroy", surfaceId: text(surfaceId, 48) });
      },
    }),
    setup: Object.freeze({
      submitServerUrl(url) {
        if (!handlers.tilecastRequest) {
          return Promise.resolve({
            ok: false,
            error: "Setup is not available.",
          });
        }
        return handlers.tilecastRequest
          .postMessage({ type: "setup.submit_server_url", url: text(url, 512) })
          .then(
            (result) => ({
              ok: Boolean(result && result.ok),
              error: result && result.error,
            }),
            () => ({ ok: false, error: "tilecastd is not reachable." }),
          );
      },
      resumePhoneSetup() {
        if (!handlers.tilecastRequest) return;
        handlers.tilecastRequest
          .postMessage({ type: "setup.resume_phone_setup" })
          .catch(() => {});
      },
      respondPhoneSetup(code, accept) {
        if (!handlers.tilecastRequest) return;
        handlers.tilecastRequest
          .postMessage({
            type: "setup.respond_phone_setup",
            code: text(code, 8),
            decision: accept ? "accept" : "reject",
          })
          .catch(() => {});
      },
    }),
    discovery: Object.freeze({
      list() {
        if (!handlers.tilecastRequest) return Promise.resolve([]);
        return handlers.tilecastRequest
          .postMessage({ type: "discovery.list" })
          .then(
            (result) =>
              Array.isArray(result && result.servers)
                ? result.servers.slice(0, 32).map((server) => ({
                    name: text(server.name, 120),
                    serverUrl: text(server.serverUrl, 512),
                  }))
                : [],
            () => [],
          );
      },
    }),
  };
  Object.defineProperty(globalThis, "tilecastRuntimeHost", {
    value: Object.freeze(runtimeHost),
    configurable: false,
  });
})();
