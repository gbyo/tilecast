// Only the non-secret organization timezone crosses the setup/onboarding
// boundary. Keep it until the authenticated settings write succeeds.
const KEY = "tilecast.onboarding.timezone";
let pendingTimezone: string | undefined;

export function setPendingOrganizationTimezone(timezone: string) {
  pendingTimezone = timezone;
  try {
    sessionStorage.setItem(KEY, timezone);
  } catch {
    // Fall back to the in-memory handoff.
  }
}

export function pendingOrganizationTimezone(): string | undefined {
  try {
    return sessionStorage.getItem(KEY) ?? pendingTimezone;
  } catch {
    return pendingTimezone;
  }
}

export function clearPendingOrganizationTimezone(timezone: string) {
  if (pendingOrganizationTimezone() !== timezone) return;
  pendingTimezone = undefined;
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing persisted.
  }
}
