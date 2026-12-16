import type { OnboardingState } from "./onboardingState";

/**
 * Whether the Overview invites the Owner back into guided setup. `active`
 * is written when setup starts, so it follows the Owner to another browser
 * or Studio address. The legacy `pending` value also marks installations
 * from before guided setup, adopted and restored ones, so on its own it
 * invites only a Managed Owner or the Owner who created this Container
 * installation in this browser.
 */
export function setupInvites({
  state,
  managed,
  createdInThisBrowser,
}: {
  state: OnboardingState | undefined;
  managed: boolean;
  createdInThisBrowser: boolean;
}) {
  if (state === "active") return true;
  return state === "pending" && (managed || createdInThisBrowser);
}
