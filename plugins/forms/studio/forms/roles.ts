import type { FormCapability } from "../types";

/** What a manager can make someone, broadest first. */
export const FORM_ROLES = [
  "manager",
  "approver",
  "reviewer",
  "reader",
  "submitter",
] as const;

export type FormRole = (typeof FORM_ROLES)[number];

/** The grants a role stores. The Server adds what each of them implies. */
export const ROLE_CAPABILITIES: Record<FormRole, FormCapability[]> = {
  manager: ["manage"],
  approver: ["approve", "submit"],
  reviewer: ["review", "submit"],
  reader: ["view_all"],
  submitter: ["submit"],
};

/**
 * The role that stores exactly these grants. Access from before roles, or from
 * the API, can match none, and stays as it is until someone picks a role.
 */
export function roleOf(capabilities: FormCapability[]): FormRole | undefined {
  return FORM_ROLES.find((role) => {
    const stored = ROLE_CAPABILITIES[role];
    return (
      stored.length === capabilities.length &&
      stored.every((capability) => capabilities.includes(capability))
    );
  });
}
