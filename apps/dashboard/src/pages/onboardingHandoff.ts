// The organization timezone chosen during Managed setup, handed from the
// setup flow to the guided onboarding in the same page. It lives only in
// memory: the setup request has no timezone field, so the onboarding
// stores it through the organization settings once the Owner is signed in.
let pendingTimezone: string | undefined;

export function setPendingOrganizationTimezone(timezone: string) {
  pendingTimezone = timezone;
}

export function takePendingOrganizationTimezone(): string | undefined {
  const value = pendingTimezone;
  pendingTimezone = undefined;
  return value;
}
