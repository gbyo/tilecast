/**
 * Emergency Alerts ticker: an emergency-tier claim on the bottom strip
 * while a live alert has not expired.
 *
 * It is a Player plugin of Plugin Manifest API 3 with one visual
 * contribution, the bar, on the emergency tier. The host decides whether
 * the bar holds the bottom strip and whether it pushes content; the bar
 * only draws itself. Time comes from the clock service: the bar
 * re-resolves once a second, so a Player on cached state takes it down at
 * the alert's expiry on its own.
 *
 * The Server sends the legacy `alert_ticker` entry even to Players that
 * host Plugin API v2, so Server-first upgrades keep older tickers working.
 * This runtime accepts either wire format as the same state.
 */
import { definePlayerPlugin } from "@tilecast/plugin-sdk/player";
import {
  element,
  type RuntimeManifestEntry,
  type SurfaceClaim,
  type SurfaceGrant,
} from "@tilecast/plugin-sdk/runtime";
import {
  tilecastAlertTicker,
  type TilecastActiveAlertTicker,
} from "./resolver";

/** The bar re-resolves the expiry this often while it has state. */
export const TICK_MS = 1_000;

const words = (...nodes: (Element | null)[]) =>
  nodes
    .map((node) => (node?.textContent ?? "").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" ");

export default definePlayerPlugin({
  id: "emergency_alerts",
  services: { required: ["player.clock@1", "player.surface@1"], optional: [] },
  activate(context) {
    const clock = context.services["player.clock@1"];
    const surface = context.services["player.surface@1"];

    let entries: RuntimeManifestEntry[] = [];
    let ticker: TilecastActiveAlertTicker | null = null;
    let shown = false;
    let key = "";
    let animation: Animation | null = null;

    const root = element("div", "tc-emergency-alerts");
    root.setAttribute("role", "alert");
    root.setAttribute("aria-live", "assertive");
    const severity = element("span", "tc-emergency-alerts__severity");
    severity.hidden = true;
    const viewport = element("span", "tc-emergency-alerts__viewport");
    const track = element("span", "tc-emergency-alerts__track");
    const message = element("span", "tc-emergency-alerts__message");
    track.appendChild(message);
    viewport.appendChild(track);
    root.append(severity, viewport);

    const stopScroll = () => {
      animation?.cancel();
      animation = null;
    };

    const syncScroll = (active: TilecastActiveAlertTicker | null) => {
      if (!active) {
        key = "";
        stopScroll();
        return;
      }
      // Rewriting the scroll on each tick would restart it from the right
      // edge once a second and the message would never be read.
      const next = `${active.id}${active.message}${active.severity}${active.pixelsPerSecond}${active.heightPx}`;
      if (next === key) return;
      key = next;
      stopScroll();
      // The message travels its own width plus the bar's, so a long alert
      // scrolls for longer instead of scrolling faster.
      const distance = viewport.clientWidth + message.scrollWidth;
      if (surface.animationScale === 0) {
        // Motion frozen for deterministic frames: the message's start sits at
        // a fixed point of the bar, independent of the engine's text metrics.
        track.style.setProperty(
          "transform",
          `translateX(${-viewport.clientWidth * 0.95}px)`,
        );
        return;
      }
      // A reader who cannot follow motion still has to receive the alert:
      // the message stops moving and is clipped instead (see the stylesheet).
      if (surface.reducedMotion()) return;
      if (typeof track.animate !== "function") return;
      track.style.removeProperty("transform");
      const seconds = Math.max(6, distance / active.pixelsPerSecond);
      animation = track.animate(
        [
          { transform: "translateX(0)" },
          { transform: `translateX(${-distance}px)` },
        ],
        { duration: seconds * 1_000, iterations: Infinity, easing: "linear" },
      );
    };

    const draw = (grant: SurfaceGrant) => {
      shown = grant.shown.has("strip.bottom");
      const active = shown ? ticker : null;
      root.classList.toggle("tc-emergency-alerts--visible", !!active);
      severity.hidden = !active?.severity;
      severity.textContent = active?.severity ?? "";
      message.textContent = active?.message ?? "";
      syncScroll(active);
    };

    const bar = surface.open("ticker", draw, (slot) =>
      slot === "strip.bottom" && shown
        ? words(severity.hidden ? null : severity, message)
        : "",
    );
    bar?.container("strip.bottom").appendChild(root);

    /** Resolve the live alert now and claim the strip it needs. */
    const evaluate = () => {
      ticker = tilecastAlertTicker.resolve(entries, new Date(clock.now()));
      const claims: SurfaceClaim[] = [];
      if (ticker) {
        claims.push({
          slot: "strip.bottom",
          priority: ticker.priority,
          heightPx: ticker.heightPx,
          displayMode: ticker.displayMode,
        });
      }
      bar?.claim(claims);
    };

    clock.every(TICK_MS, evaluate);

    return {
      stateChanged(next) {
        entries = next.map((entry) => ({
          id: entry.id,
          type: entry.type,
          version: entry.version,
          config: entry.state,
        }));
        evaluate();
      },
      describe: () => words(severity.hidden ? null : severity, message),
      dispose() {
        stopScroll();
      },
    };
  },
});
