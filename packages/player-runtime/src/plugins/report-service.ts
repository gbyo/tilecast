/**
 * `player.report@1` in the Shared Runtime: a plugin's report goes to its
 * host, which hands it to Player Core. Core sends it to the Server part of
 * the same plugin on the device credential. The binding names the plugin, so
 * a plugin can never report for another one.
 */
import {
  PLAYER_REPORT_MAX_BYTES,
  type PlayerReportService,
} from "@tilecast/plugin-sdk/player";
import type { PluginReportMessageV1 } from "../host/contract";
import type { PlayerServiceProvider } from "./services";

/** Reports one plugin may send in one window; the Server keeps the same limit. */
export const REPORTS_PER_WINDOW = 60;
export const REPORT_WINDOW_MS = 60_000;

const plainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;

export function reportService(options: {
  send(message: PluginReportMessageV1): boolean;
  monotonicNow(): number;
}): PlayerServiceProvider<PlayerReportService> {
  return {
    name: "player.report",
    version: 1,
    bind(context) {
      let live = true;
      let windowStart = Number.NEGATIVE_INFINITY;
      let sent = 0;
      return {
        api: {
          send(report) {
            if (!live || !plainObject(report)) return false;
            let encoded: string;
            try {
              encoded = JSON.stringify(report);
            } catch {
              return false;
            }
            if (
              new TextEncoder().encode(encoded).length > PLAYER_REPORT_MAX_BYTES
            )
              return false;
            const now = options.monotonicNow();
            if (now - windowStart >= REPORT_WINDOW_MS) {
              windowStart = now;
              sent = 0;
            }
            if (sent >= REPORTS_PER_WINDOW) {
              context.report("report refused: too many reports");
              return false;
            }
            sent += 1;
            return options.send({
              type: "plugin-report",
              plugin: context.pluginId,
              report: JSON.parse(encoded) as Record<string, unknown>,
            });
          },
        },
        dispose: () => {
          live = false;
        },
      };
    },
  };
}
