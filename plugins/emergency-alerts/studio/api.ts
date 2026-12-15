import { studioRequest } from "@tilecast/studio";
import type {
  NWSAlertOverview,
  NWSAlertRule,
  NWSAlertSettings,
  NWSAlertSettingsDocument,
  NWSConnection,
  NWSZone,
} from "./types";

const csrf = (token: string) => ({ "X-CSRF-Token": token });

/**
 * The plugin's own routes, the host's settings and rule routes below
 * /alerts/nws, and the host's connection records of this plugin.
 */
export const api = {
  overview: () => studioRequest<NWSAlertOverview>("/alerts/nws"),
  zones: (area: string, connection: string) =>
    studioRequest<{ items: NWSZone[] }>(
      `/alerts/nws/zones?${new URLSearchParams({ area, connection })}`,
    ),
  poll: (csrfToken: string) =>
    studioRequest<NWSAlertOverview>("/alerts/nws/poll", {
      method: "POST",
      headers: csrf(csrfToken),
    }),
  settings: () =>
    studioRequest<NWSAlertSettingsDocument>(
      "/alerts/nws/settings/organization",
    ),
  saveSettings: (
    values: NWSAlertSettings,
    expectedRevision: number,
    csrfToken: string,
  ) =>
    studioRequest<NWSAlertSettingsDocument>(
      "/alerts/nws/settings/organization",
      {
        method: "PUT",
        headers: csrf(csrfToken),
        body: JSON.stringify({ values, expectedRevision }),
      },
    ),
  rules: () =>
    studioRequest<{ items: NWSAlertRule[]; total: number }>(
      "/alerts/nws/rules",
    ),
  connections: () =>
    studioRequest<{ items: NWSConnection[]; total: number }>(
      "/plugins/emergency_alerts/connections",
    ),
};
