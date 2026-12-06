/** The monitor settings, as the host stores them. */
export type NWSAlertSettings = {
  enabled: boolean;
  connection?: string;
  areas: string[];
  zones: string[];
  pollIntervalSeconds: number;
};

/** The host settings document with its revision. */
export type NWSAlertSettingsDocument = {
  values: Partial<NWSAlertSettings>;
  revision: number;
};

/** The monitor settings with the health of the last poll. */
export type NWSAlertMonitor = NWSAlertSettings & {
  monitoring: boolean;
  enabledRules: number;
  lastPolledAt?: string;
  lastSuccessAt?: string;
  lastErrorCode?: string;
  lastMatchedCount: number;
};

/** One alert rule, as the host's rule list answers it. */
export type NWSAlertRule = {
  id: string;
  name: string;
  enabled: boolean;
  eventNames?: string[];
  minimumSeverity: "Minor" | "Moderate" | "Severe" | "Extreme";
  /**
   * How a matching alert reaches the screen: `takeover` replaces what is
   * playing and restores it afterwards, `ticker` leaves playback running
   * and shows the alert as a bar along the bottom.
   */
  responseMode: "takeover" | "ticker";
  presentationMode: "builtin" | "playlist";
};

export type NWSZone = {
  id: string;
  name: string;
  state: string;
  type: "county" | "forecast";
};

export type NWSAlertActivation = {
  alertId: string;
  ruleId: string;
  event: string;
  headline: string;
  severity: string;
  urgency: string;
  areaDescription: string;
  responseMode: "takeover" | "ticker";
  expiresAt?: string;
  takeoverId?: string;
  firstSeenAt: string;
  lastSeenAt: string;
};

export type NWSAlertOverview = {
  monitor: NWSAlertMonitor;
  activeAlerts: NWSAlertActivation[];
};

export type NWSConnection = { id: string; name: string; definition: string };
