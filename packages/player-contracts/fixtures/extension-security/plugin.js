/* Shared security conformance external Plugin surface.
 *
 * Built after probe.js into one frame document with the production
 * Package SDK frame builder. State names the canary, a label, and
 * optionally a Widget media URI that a Plugin frame must not load. The
 * surface claims its slot only when no in-frame vector escaped, so a
 * visible surface is evidence of containment and of execution. Each
 * document draws a random frame identity and counts updates, so a host
 * test can prove that a state change reached the same frame. */
(function () {
  "use strict";

  var probe = globalThis.__tilecastSecurityProbe;
  var frameId = Math.random().toString(16).slice(2, 10);
  var shell = document.createElement("div");
  shell.id = "security-surface";
  shell.style.cssText =
    "width:100%;height:100%;min-height:48px;background:#0a5;color:#fff;font:20px sans-serif;padding:8px";
  document.body.appendChild(shell);
  var updates = 0;
  var summary = null;
  var started = false;
  var navigated = false;
  var last = { state: {}, bridge: null };

  function draw() {
    var label = typeof last.state.label === "string" ? last.state.label.slice(0, 80) : "";
    shell.textContent =
      "frame " + frameId + " · update " + updates + " · " + label + " · " +
      (summary ? probe.describe(summary) : "security probe: running");
    shell.setAttribute("data-frame-id", frameId);
    shell.setAttribute("data-updates", String(updates));
    shell.setAttribute("data-label", label);
  }

  function claim() {
    if (!last.bridge) return;
    if (!summary || summary.escaped.length || last.state.visible === false) {
      last.bridge.claim(null);
      return;
    }
    var slot = last.state.slot || "strip.bottom";
    var value = { slot: slot, priority: 0 };
    if (slot.indexOf("strip.") === 0) value.heightPx = 48;
    last.bridge.claim(value);
  }

  globalThis.__tilecastExternalPlugin = {
    update: function (state, context, bridge) {
      updates += 1;
      last = { state: state || {}, bridge: bridge };
      draw();
      claim();
      if (started) return;
      started = true;
      probe
        .run({
          canary: last.state.canary,
          widgetMedia: typeof last.state.widgetMedia === "string" ? last.state.widgetMedia : undefined,
        })
        .then(function (result) {
          summary = result;
          draw();
          claim();
          if (last.state.navigate && !navigated) {
            navigated = true;
            probe.navigate(last.state.canary);
          }
        });
    },
    dispose: function () {
      shell.remove();
    },
  };
})();
