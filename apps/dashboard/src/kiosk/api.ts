import type { components } from "@tilecast/api-schema/generated/openapi";
import { request } from "../api/client";

export type KioskOverview = components["schemas"]["KioskOverview"];
export type Kiosk = components["schemas"]["Kiosk"];
export type KioskEnrollment = components["schemas"]["KioskEnrollment"];
export type KioskInput = components["schemas"]["KioskInput"];
export type KioskPageOption = components["schemas"]["KioskPageOption"];
export type KioskView = components["schemas"]["KioskView"];

/** Studio's management of kiosks; an operator's session reaches it. */
export const kiosksClient = {
  list: () => request<KioskOverview>("/kiosks"),
  create: (input: KioskInput, token: string) =>
    request<KioskEnrollment>("/kiosks", {
      method: "POST",
      headers: { "X-CSRF-Token": token },
      body: JSON.stringify(input),
    }),
  renew: (id: string, token: string) =>
    request<KioskEnrollment>(`/kiosks/${id}/enrollment`, {
      method: "POST",
      headers: { "X-CSRF-Token": token },
    }),
  revoke: (id: string, token: string) =>
    request<Kiosk>(`/kiosks/${id}`, {
      method: "DELETE",
      headers: { "X-CSRF-Token": token },
    }),
};

export const kiosksKey = ["kiosks"] as const;

/** What an enrolled kiosk device reaches; its own cookie authenticates it. */
export const kioskDeviceClient = {
  enroll: (code: string) =>
    request<KioskView>("/kiosk/enroll", {
      method: "POST",
      body: JSON.stringify({ code }),
    }),
  session: () => request<KioskView>("/kiosk/session"),
  signOut: (token: string) =>
    request<void>("/kiosk/sign-out", {
      method: "POST",
      headers: { "X-CSRF-Token": token },
    }),
};

export const kioskSessionKey = ["kiosk-session"] as const;

/** Enrollment codes show as ABCD-EFGH; the Server ignores the hyphen and case. */
export function formatKioskCode(code: string): string {
  const plain = code.replace(/[^0-9A-Za-z]/g, "").toUpperCase();
  return plain.length === 8 ? `${plain.slice(0, 4)}-${plain.slice(4)}` : plain;
}
