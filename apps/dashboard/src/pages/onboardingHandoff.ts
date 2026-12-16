// Older Container installations also read the default "pending" state.
// Offer the new flow only to the Owner who created this installation.
const OWNER_KEY = "tilecast.onboarding.owner";
let freshOwner: string | undefined;

export function beginOnboarding(ownerId: string) {
  freshOwner = ownerId;
  try {
    localStorage.setItem(OWNER_KEY, ownerId);
  } catch {
    // Keep the current page usable when browser storage is blocked.
  }
}

export function createdHere(ownerId: string | undefined) {
  if (!ownerId) return false;
  try {
    return (
      freshOwner === ownerId || localStorage.getItem(OWNER_KEY) === ownerId
    );
  } catch {
    return freshOwner === ownerId;
  }
}

// Keep the timezone until the authenticated settings write succeeds.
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
