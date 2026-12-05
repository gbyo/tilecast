// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginT } from "@tilecast/studio";
import { i18n, renderPluginRoute } from "@tilecast/studio/testing";
import { api } from "./api";
import type {
  NWSAlertOverview,
  NWSAlertRule,
  NWSAlertSettingsDocument,
} from "./types";
import en from "./locales/en.json";
import { EmergencyAlertsPage, ruleSummary } from "./EmergencyAlertsPage";

// Plugin namespaces register dynamically and are deliberately absent from
// Studio's central Namespace union, so type the fixed translator with the
// plugin's own English resources instead of widening the central type.
const getPluginT = i18n.getFixedT.bind(i18n) as unknown as (
  lng: string,
  ns: string,
) => PluginT<typeof en>;
const t = getPluginT("en", "plugin.emergency_alerts");

const CONNECTION = "5c0a2f8e-3c1b-4d2a-9e7f-0a1b2c3d4e5f";

const overview = (extra: Partial<NWSAlertOverview> = {}): NWSAlertOverview => ({
  monitor: {
    enabled: true,
    connection: CONNECTION,
    areas: ["OH"],
    zones: [],
    pollIntervalSeconds: 120,
    monitoring: true,
    enabledRules: 1,
    lastPolledAt: "2026-07-28T12:00:00Z",
    lastSuccessAt: "2026-07-28T12:00:00Z",
    lastMatchedCount: 1,
  },
  activeAlerts: [],
  ...extra,
});

const settings = (
  values: NWSAlertSettingsDocument["values"] = {
    enabled: true,
    connection: CONNECTION,
    areas: ["OH"],
    zones: [],
    pollIntervalSeconds: 120,
  },
  revision = 3,
): NWSAlertSettingsDocument => ({ values, revision });

const rule: NWSAlertRule = {
  id: "rule-1",
  name: "Tornado",
  enabled: true,
  eventNames: ["Tornado Warning"],
  minimumSeverity: "Severe",
  responseMode: "takeover",
  presentationMode: "builtin",
};

function mock({
  document = settings(),
  connections = [{ id: CONNECTION, name: "NWS", definition: "nws" }],
  rules = [rule],
  summary = overview(),
}: {
  document?: NWSAlertSettingsDocument;
  connections?: Array<{ id: string; name: string; definition: string }>;
  rules?: NWSAlertRule[];
  summary?: NWSAlertOverview;
} = {}) {
  vi.spyOn(api, "overview").mockResolvedValue(summary);
  vi.spyOn(api, "settings").mockResolvedValue(document);
  vi.spyOn(api, "rules").mockResolvedValue({
    items: rules,
    total: rules.length,
  });
  vi.spyOn(api, "connections").mockResolvedValue({
    items: connections,
    total: connections.length,
  });
  vi.spyOn(api, "zones").mockResolvedValue({ items: [] });
}

let role = "owner";
const render = () =>
  renderPluginRoute(<EmergencyAlertsPage />, {
    path: "/plugins/emergency-alerts",
    role,
  });

beforeEach(() => {
  role = "owner";
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Emergency Alerts overview", () => {
  it("shows the monitor, its health, and the rules", async () => {
    mock();
    render();
    expect(
      await screen.findByRole("heading", { name: "Automated weather alerts" }),
    ).toBeTruthy();
    expect(await screen.findByText("Entire Ohio")).toBeTruthy();
    expect(await screen.findByText("Matched rules")).toBeTruthy();
    expect(
      screen.getByText(/best-effort, not a life-safety system/i),
    ).toBeTruthy();
    const link = await screen.findByRole("link", { name: /Tornado/ });
    expect(link.getAttribute("href")).toBe(
      "/plugins/emergency-alerts/rules/rule-1",
    );
    expect(
      screen.getByRole("link", { name: /Add rule/ }).getAttribute("href"),
    ).toBe("/plugins/emergency-alerts/rules/new");
    expect(
      screen.getByRole("heading", { level: 1, name: "Emergency Alerts" }),
    ).toBeTruthy();
  });

  it("saves the monitor to the host settings at the current revision", async () => {
    mock();
    const save = vi
      .spyOn(api, "saveSettings")
      .mockResolvedValue(settings(undefined, 4));
    render();
    await screen.findByText("Entire Ohio");
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Remove entire Ohio" }),
    );
    await user.selectOptions(screen.getByLabelText("State or territory"), "PA");
    await user.click(
      screen.getByRole("button", { name: "Monitor entire state" }),
    );
    await user.selectOptions(screen.getByLabelText("Poll interval"), "300");
    await user.click(screen.getByRole("button", { name: "Save NWS monitor" }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0]!.slice(0, 2)).toEqual([
      {
        enabled: true,
        connection: CONNECTION,
        areas: ["PA"],
        zones: [],
        pollIntervalSeconds: 300,
      },
      3,
    ]);
  });

  it("keeps the draft revision when a refresh finds newer settings", async () => {
    mock();
    const save = vi
      .spyOn(api, "saveSettings")
      .mockResolvedValue(settings(undefined, 5));
    const poll = vi.spyOn(api, "poll").mockResolvedValue(overview());
    render();
    await screen.findByText("Entire Ohio");
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText("Poll interval"), "300");
    vi.mocked(api.settings).mockResolvedValue(
      settings(
        { enabled: true, areas: ["MI"], zones: [], pollIntervalSeconds: 120 },
        4,
      ),
    );
    await user.click(screen.getByRole("button", { name: "Check now" }));
    await waitFor(() => expect(poll).toHaveBeenCalled());
    await waitFor(() => expect(api.settings).toHaveBeenCalledTimes(2));
    await user.click(screen.getByRole("button", { name: "Save NWS monitor" }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0]![1]).toBe(3);
  });

  it("chooses the one NWS connection when the settings have none", async () => {
    mock({ document: settings({}, 0) });
    const save = vi
      .spyOn(api, "saveSettings")
      .mockResolvedValue(settings(undefined, 1));
    render();
    const user = userEvent.setup();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save NWS monitor" }),
      ).toBeEnabled(),
    );
    await user.click(screen.getByRole("button", { name: "Save NWS monitor" }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0]![0].connection).toBe(CONNECTION);
    expect(save.mock.calls[0]![1]).toBe(0);
  });

  it("asks for the connection before monitoring can reach the NWS", async () => {
    mock({ document: settings({}, 0), connections: [] });
    render();
    expect(
      await screen.findByText("Connect to the National Weather Service"),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Add the connection" })
        .getAttribute("href"),
    ).toBe("/plugins/emergency-alerts/connections/new");
  });

  it("keeps a stored poll interval that is not a preset", async () => {
    mock({
      document: settings({
        enabled: false,
        areas: [],
        zones: [],
        pollIntervalSeconds: 450,
      }),
    });
    render();
    const select = await screen.findByLabelText("Poll interval");
    await waitFor(() => expect(select).toHaveValue("450"));
    expect(within(select).getByText("450 seconds")).toBeTruthy();
  });

  it("lists the alerts the rules answer now", async () => {
    mock({
      summary: overview({
        activeAlerts: [
          {
            alertId: "alert-1",
            ruleId: "rule-1",
            event: "Tornado Warning",
            headline: "Take shelter now",
            severity: "Extreme",
            urgency: "Immediate",
            areaDescription: "Franklin County",
            responseMode: "takeover",
            firstSeenAt: "2026-07-28T12:00:00Z",
            lastSeenAt: "2026-07-28T12:00:00Z",
          },
        ],
      }),
    });
    render();
    expect(await screen.findByText("Take shelter now")).toBeTruthy();
    expect(await screen.findByText("Rule: Tornado")).toBeTruthy();
    expect(screen.getByText("Extreme")).toBeTruthy();
  });

  it("is read-only for a viewer", async () => {
    role = "viewer";
    mock();
    render();
    await screen.findByText("Entire Ohio");
    expect(screen.getByRole("switch")).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByRole("button", { name: "Save NWS monitor" }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Check now" })).toBeDisabled();
    expect(screen.queryByRole("link", { name: /Add rule/ })).toBeNull();
  });

  it("summarizes each response", () => {
    expect(ruleSummary(rule, t)).toBe(
      "Tornado Warning · Severe+ · Tilecast live NWS alert",
    );
    expect(
      ruleSummary({ ...rule, eventNames: [], responseMode: "ticker" }, t),
    ).toBe("All event types · Severe+ · Tilecast live NWS ticker bar");
    expect(ruleSummary({ ...rule, presentationMode: "playlist" }, t)).toBe(
      "Tornado Warning · Severe+ · Custom playlist",
    );
  });
});
