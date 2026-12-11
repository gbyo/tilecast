import {
  isTimezoneIdentifier,
  normalizeTimezone,
} from "../settings/settingValues";

export type SetupAnswers = {
  ownerName: string;
  username: string;
  password: string;
  confirmPassword: string;
  organizationName: string;
  timezone: string;
};

// Progress that may survive a reload of this tab. The setup code and the
// password are never stored: they live only in memory.
const DRAFT_KEY = "tilecast.setup.draft";
const DRAFT_FIELDS = [
  "ownerName",
  "username",
  "organizationName",
  "timezone",
] as const;
type Draft = Pick<SetupAnswers, (typeof DRAFT_FIELDS)[number]>;

export function readSetupDraft(): Partial<Draft> {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const draft: Partial<Draft> = {};
    for (const key of DRAFT_FIELDS) {
      const value = (parsed as Record<string, unknown>)[key];
      if (typeof value === "string" && value.length <= 254) draft[key] = value;
    }
    return draft;
  } catch {
    return {};
  }
}

export function writeSetupDraft(answers: SetupAnswers) {
  try {
    const draft: Draft = {
      ownerName: answers.ownerName,
      username: answers.username,
      organizationName: answers.organizationName,
      timezone: answers.timezone,
    };
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // Without storage the flow still works; only a reload loses answers.
  }
}

/** Forgets the setup answers once the Owner exists. */
export function clearSetupDraft() {
  try {
    sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    // Nothing to clear.
  }
}

/** The browser's IANA timezone, used as the organization default. */
export function browserTimezone() {
  try {
    const name = normalizeTimezone(
      Intl.DateTimeFormat().resolvedOptions().timeZone,
    );
    return name !== "Local" && isTimezoneIdentifier(name) ? name : "UTC";
  } catch {
    return "UTC";
  }
}
