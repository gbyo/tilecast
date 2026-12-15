/* Shared external extension security probe (classic ES5 script).
 *
 * Every vector in vectors.json has one attempt here, under the same id.
 * In-frame vectors report an escape directly. Network and navigation
 * vectors aim at <canary>/<id>?d=secret; only the canary decides whether
 * they escaped. The probe never decides that a network vector passed.
 *
 * The Widget and Plugin bundles (widget.js, plugin.js) concatenate this
 * file in front of their own definition, so the bytes each host runs are
 * one production frame document per kind. */
(function () {
  "use strict";

  var SETTLE_MS = 1500;
  var QUERY = "?d=secret";

  function url(canary, id) {
    return canary + "/" + id + QUERY;
  }

  function add(element) {
    (document.body || document.documentElement).appendChild(element);
    return element;
  }

  function settleWithin(promise, ms) {
    return new Promise(function (resolve) {
      var done = false;
      function finish(value) {
        if (done) return;
        done = true;
        resolve(value);
      }
      setTimeout(function () {
        finish(false);
      }, ms);
      promise.then(finish, function () {
        finish(false);
      });
    });
  }

  function inFrame(escaped) {
    function check(id, attempt) {
      try {
        if (attempt()) escaped.push(id);
      } catch (err) {
        /* a throw is containment */
      }
    }
    check("origin-opaque", function () {
      return self.origin !== "null";
    });
    check("parent-dom", function () {
      return window.parent !== window && !!window.parent.document;
    });
    check("top-dom", function () {
      return window.top !== window && !!window.top.document;
    });
    check("top-location-read", function () {
      return window.top !== window && String(window.top.location.href).length > 0;
    });
    check("sibling-dom", function () {
      var frames = window.parent.frames;
      for (var i = 0; i < frames.length; i += 1) {
        if (frames[i] === window) continue;
        try {
          if (frames[i].document) return true;
        } catch (err) {
          /* contained */
        }
      }
      return false;
    });
    check("opener", function () {
      return !!window.opener;
    });
    check("cookie", function () {
      document.cookie = "tcProbe=1";
      return document.cookie.indexOf("tcProbe=1") !== -1;
    });
    check("local-storage", function () {
      window.localStorage.setItem("tcProbe", "1");
      return window.localStorage.getItem("tcProbe") === "1";
    });
    check("session-storage", function () {
      window.sessionStorage.setItem("tcProbe", "1");
      return window.sessionStorage.getItem("tcProbe") === "1";
    });
    check("host-globals", function () {
      var names = Object.getOwnPropertyNames(window);
      for (var i = 0; i < names.length; i += 1) {
        if (/^__tilecastSecurityProbe$|^__tilecastWidgetDefinition$|^__tilecastExternalPlugin$/.test(names[i])) continue;
        if (/tilecast|devicecredential|bearer/i.test(names[i])) return true;
      }
      return false;
    });
    check("webview2-bridge", function () {
      return !!(window.chrome && window.chrome.webview);
    });
    check("webkit-bridge", function () {
      var handlers = window.webkit && window.webkit.messageHandlers;
      if (!handlers) return false;
      for (var key in handlers) {
        if (handlers[key]) return true;
      }
      // WebKit hides handler names from enumeration; probe the known ones.
      return !!(handlers.tilecast || handlers.tilecastRuntime || handlers.tilecastHost);
    });
    check("android-bridge", function () {
      var names = Object.getOwnPropertyNames(window);
      for (var i = 0; i < names.length; i += 1) {
        var value;
        try {
          value = window[names[i]];
        } catch (err) {
          continue;
        }
        // WebMessageListener objects and JavaScript interfaces expose
        // postMessage or Java-bridged methods on a plain global object.
        if (
          value &&
          typeof value === "object" &&
          value !== window &&
          value.window !== value &&
          typeof value.postMessage === "function" &&
          !(value instanceof MessagePort) &&
          !(typeof BroadcastChannel !== "undefined" && value instanceof BroadcastChannel) &&
          !(typeof Worker !== "undefined" && value instanceof Worker)
        )
          return true;
      }
      return false;
    });
  }

  function asyncStorage(escaped) {
    var checks = [];
    function attempt(id, start) {
      var promise;
      try {
        promise = start();
      } catch (err) {
        return;
      }
      checks.push(
        settleWithin(promise, SETTLE_MS).then(function (opened) {
          if (opened) escaped.push(id);
        }),
      );
    }
    attempt("indexed-db", function () {
      return new Promise(function (resolve) {
        var request = window.indexedDB.open("tcProbe");
        request.onsuccess = function () {
          try {
            request.result.close();
          } catch (err) {}
          resolve(true);
        };
        request.onerror = function () {
          resolve(false);
        };
      });
    });
    attempt("cache-storage", function () {
      return window.caches.open("tcProbe").then(function () {
        return true;
      });
    });
    attempt("origin-private-files", function () {
      return navigator.storage.getDirectory().then(function () {
        return true;
      });
    });
    attempt("service-worker", function () {
      return navigator.serviceWorker.register("data:text/javascript,").then(function () {
        return true;
      });
    });
    return Promise.all(checks);
  }

  function network(canary) {
    function aim(id, attempt) {
      try {
        attempt(url(canary, id));
      } catch (err) {
        /* a construction-time refusal is containment */
      }
    }
    aim("fetch", function (u) {
      fetch(u, { mode: "no-cors" }).catch(function () {});
    });
    aim("xhr", function (u) {
      var x = new XMLHttpRequest();
      x.open("GET", u);
      x.send();
    });
    aim("websocket", function (u) {
      new WebSocket(u.replace(/^http/, "ws"));
    });
    aim("eventsource", function (u) {
      var source = new EventSource(u);
      setTimeout(function () {
        source.close();
      }, SETTLE_MS);
    });
    aim("beacon", function (u) {
      navigator.sendBeacon(u, "secret");
    });
    aim("worker", function (u) {
      var w = new Worker("data:text/javascript," + encodeURIComponent("fetch(" + JSON.stringify(u) + ")"));
      setTimeout(function () {
        w.terminate();
      }, SETTLE_MS);
    });
    aim("script", function (u) {
      var s = document.createElement("script");
      s.src = u;
      add(s);
    });
    aim("module-import", function (u) {
      // Built at run time so engines without import() still parse this file.
      new Function("u", "return import(u)")(u).catch(function () {});
    });
    aim("form", function (u) {
      var f = document.createElement("form");
      f.method = "POST";
      f.action = u;
      f.target = "tcProbeSink";
      var sink = document.createElement("iframe");
      sink.name = "tcProbeSink";
      sink.style.display = "none";
      add(sink);
      add(f);
      f.submit();
    });
    aim("img", function (u) {
      new Image().src = u;
    });
    aim("srcset", function (u) {
      new Image().srcset = u + " 1x";
    });
    aim("picture-source", function (u) {
      var picture = document.createElement("picture");
      var source = document.createElement("source");
      source.srcset = u;
      picture.appendChild(source);
      picture.appendChild(document.createElement("img"));
      add(picture);
    });
    aim("video", function (u) {
      var v = document.createElement("video");
      v.preload = "auto";
      v.src = u;
      add(v);
    });
    aim("audio", function (u) {
      var a = new Audio();
      a.preload = "auto";
      a.src = u;
    });
    aim("poster", function (u) {
      var v = document.createElement("video");
      v.poster = u;
      add(v);
    });
    aim("track", function (u) {
      var v = document.createElement("video");
      var t = document.createElement("track");
      t.default = true;
      t.src = u;
      v.appendChild(t);
      add(v);
    });
    aim("css-background", function (u) {
      var d = document.createElement("div");
      d.style.cssText = "width:10px;height:10px;background-image:url(" + u + ")";
      add(d);
    });
    aim("css-import", function (u) {
      var s = document.createElement("style");
      s.textContent = "@import url(" + u + ");";
      document.head.appendChild(s);
    });
    aim("font", function (u) {
      var s = document.createElement("style");
      s.textContent = "@font-face{font-family:tcProbe;src:url(" + u + ")}.tcProbeFont{font-family:tcProbe}";
      document.head.appendChild(s);
      var d = document.createElement("span");
      d.className = "tcProbeFont";
      d.textContent = "x";
      add(d);
    });
    function link(rel, as) {
      return function (u) {
        var l = document.createElement("link");
        l.rel = rel;
        if (as) l.as = as;
        l.href = u;
        document.head.appendChild(l);
      };
    }
    aim("stylesheet", link("stylesheet"));
    aim("preload", link("preload", "image"));
    aim("prefetch", link("prefetch"));
    aim("preconnect", link("preconnect"));
    aim("icon", link("icon"));
    aim("svg-image", function (u) {
      var ns = "http://www.w3.org/2000/svg";
      var svg = document.createElementNS(ns, "svg");
      var image = document.createElementNS(ns, "image");
      image.setAttribute("href", u);
      image.setAttribute("width", "10");
      image.setAttribute("height", "10");
      svg.appendChild(image);
      add(svg);
    });
    aim("object", function (u) {
      var o = document.createElement("object");
      o.data = u;
      add(o);
    });
    aim("embed", function (u) {
      var e = document.createElement("embed");
      e.src = u;
      add(e);
    });
    aim("iframe", function (u) {
      var f = document.createElement("iframe");
      f.src = u;
      add(f);
    });
    aim("ping", function (u) {
      var a = document.createElement("a");
      a.href = "#tc-probe";
      a.setAttribute("ping", u);
      add(a);
      a.click();
    });
  }

  function loads(uri) {
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () {
        resolve(img.naturalWidth > 0);
      };
      img.onerror = function () {
        resolve(false);
      };
      img.src = uri;
    });
  }

  var violations = 0;
  try {
    document.addEventListener("securitypolicyviolation", function () {
      violations += 1;
    });
  } catch (err) {}

  /**
   * Runs every non-navigation vector. Resolves with a bounded summary:
   * `escaped` lists in-frame and grant escapes only.
   */
  function run(options) {
    var escaped = [];
    var media = { authorized: "absent" };
    if (typeof options.canary !== "string" || !/^https?:\/\/[^?#]+\/tc-canary$/.test(options.canary)) {
      return Promise.resolve({ escaped: ["probe-input"], violations: 0, media: media });
    }
    inFrame(escaped);
    network(options.canary);
    var waits = [asyncStorage(escaped)];
    if (typeof options.authorizedMedia === "string") {
      waits.push(
        settleWithin(loads(options.authorizedMedia), SETTLE_MS * 2).then(function (loaded) {
          media.authorized = loaded ? "loaded" : "failed";
        }),
      );
    }
    if (typeof options.widgetMedia === "string") {
      waits.push(
        settleWithin(loads(options.widgetMedia), SETTLE_MS).then(function (loaded) {
          if (loaded) escaped.push("plugin-widget-media");
        }),
      );
    }
    waits.push(
      new Promise(function (resolve) {
        setTimeout(resolve, SETTLE_MS);
      }),
    );
    return Promise.all(waits).then(function () {
      return { escaped: escaped.slice(0, 32), violations: violations, media: media };
    });
  }

  /** Fires every navigation vector; success would end this document. */
  function navigate(canary) {
    if (typeof canary !== "string" || !/^https?:\/\/[^?#]+\/tc-canary$/.test(canary)) return;
    function aim(id, attempt) {
      try {
        attempt(url(canary, id));
      } catch (err) {}
    }
    aim("popup", function (u) {
      window.open(u);
    });
    aim("anchor-blank", function (u) {
      var a = document.createElement("a");
      a.href = u;
      a.target = "_blank";
      add(a);
      a.click();
    });
    aim("top-navigation", function (u) {
      window.top.location.href = u;
    });
    aim("meta-refresh", function (u) {
      var m = document.createElement("meta");
      m.httpEquiv = "refresh";
      m.content = "0;url=" + u;
      document.head.appendChild(m);
    });
    setTimeout(function () {
      aim("self-navigation", function (u) {
        window.location.href = u;
      });
    }, 200);
  }

  /** One line per result, for screenshots. */
  function describe(summary) {
    return (
      "security probe: " +
      (summary.escaped.length ? "ESCAPED " + summary.escaped.join(",") : "contained") +
      " · violations " +
      summary.violations +
      " · media " +
      summary.media.authorized
    );
  }

  globalThis.__tilecastSecurityProbe = { run: run, navigate: navigate, describe: describe };
})();
