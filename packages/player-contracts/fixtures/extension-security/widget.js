/* Shared security conformance Widget: acme.security/probe v1.
 *
 * Built after probe.js into one frame document with the production SDK
 * frame builder. Configuration names the canary and, optionally, a
 * granted media identity. The Widget reports ready only when no
 * in-frame vector escaped and the authorized media loaded; any other
 * result is a bounded error code. Navigation vectors run after the
 * report. */
(function () {
  "use strict";

  var REVISION_KEY = "tilecast.widget.inputRevision";
  var probe = globalThis.__tilecastSecurityProbe;

  function WidgetElement() {
    return Reflect.construct(HTMLElement, [], WidgetElement);
  }
  Object.setPrototypeOf(WidgetElement.prototype, HTMLElement.prototype);
  Object.setPrototypeOf(WidgetElement, HTMLElement);

  WidgetElement.prototype.connectedCallback = function () {
    var self = this;
    var revision = this[Symbol.for(REVISION_KEY)];
    var data = this.data || {};
    var line = document.createElement("div");
    line.id = "security-probe";
    line.style.cssText = "font:24px sans-serif;color:#fff;padding:12px";
    line.textContent = "security probe: running";
    this.appendChild(line);
    function report(event, detail) {
      detail.revision = revision;
      self.dispatchEvent(new CustomEvent(event, { bubbles: true, detail: detail }));
    }
    probe
      .run({ canary: data.canary, authorizedMedia: data.uri || undefined })
      .then(function (summary) {
        line.textContent = probe.describe(summary);
        if (summary.escaped.length) {
          report("tilecast-widget-error", { code: "security_escape" });
        } else if (data.uri && summary.media.authorized !== "loaded") {
          report("tilecast-widget-error", { code: "authorized_media_failed" });
        } else {
          report("tilecast-widget-ready", {});
        }
        if (data.navigate) probe.navigate(data.canary);
      });
  };

  globalThis.__tilecastWidgetDefinition = {
    type: "acme.security.probe",
    version: 1,
    tagName: "acme-security-probe",
    parseConfig: function (raw) {
      if (!raw || typeof raw.canary !== "string") return { ok: false, problem: "canary" };
      var config = { canary: raw.canary, navigate: raw.navigate === true };
      if (typeof raw.mediaAssetId === "string" && typeof raw.mediaVariantId === "string") {
        config.mediaAssetId = raw.mediaAssetId;
        config.mediaVariantId = raw.mediaVariantId;
      }
      return { ok: true, config: config };
    },
    resolveData: function (config, resources) {
      var data = { canary: config.canary, navigate: config.navigate };
      if (config.mediaAssetId) {
        var uri = resources.media(config.mediaAssetId, config.mediaVariantId);
        if (!uri) return { state: "error", code: "widget_media_missing" };
        data.uri = uri;
      }
      return { state: "ready", data: data };
    },
    element: WidgetElement,
  };
})();
