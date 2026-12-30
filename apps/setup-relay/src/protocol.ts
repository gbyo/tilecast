// Wire rules shared by the Worker and the rendezvous Durable Object. The
// relay never decrypts an envelope; it only checks its shape and size.

// A Player stops waiting after 30 minutes, so one slot covers a whole setup
// session. The setup code is shown on the screen, so a long life costs no
// secrecy, and each new slot costs a request, an alarm and row writes.
export const SLOT_LIFETIME_MS = 60 * 60 * 1000;
export const MAX_ENVELOPE_BYTES = 4096;

export const CloseCode = {
  delivered: 1000,
  unexpectedMessage: 1003,
  // Reported by the runtime for a connection that broke. Never sent.
  abnormal: 1006,
  expired: 4408,
  replaced: 4409,
} as const;

// 16 random bytes, base64url without padding.
const RENDEZVOUS_HEADER = /^Rendezvous ([A-Za-z0-9_-]{21}[AQgw])$/;

export function rendezvousId(authorization: string | null): string | null {
  return RENDEZVOUS_HEADER.exec(authorization ?? "")?.[1] ?? null;
}

// The setup code is on the screen, so it proves nothing about who connects.
// A Player also sends a random token that it never shows.
export const OWNER_HEADER = "Tilecast-Setup-Owner";
const OWNER_TOKEN = /^[A-Za-z0-9_-]{22,64}$/;

export function ownerToken(headers: Headers): string | null {
  const token = headers.get(OWNER_HEADER) ?? "";
  return OWNER_TOKEN.test(token) ? token : null;
}

export interface Envelope {
  v: 2;
  enc: string;
  ct: string;
}

const ENVELOPE_FIELDS = ["ct", "enc", "v"];
// X-Wing encapsulation: 1120 bytes, unpadded base64url.
const ENCAPSULATION = /^[A-Za-z0-9_-]{1493}[AQgw]$/;
const CIPHERTEXT = /^[A-Za-z0-9_-]{23,1387}$/;

export function parseEnvelope(text: string): Envelope | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join() !== ENVELOPE_FIELDS.join()) {
    return null;
  }
  const { v, enc, ct } = record;
  if (v !== 2) return null;
  if (typeof enc !== "string" || !ENCAPSULATION.test(enc)) return null;
  if (typeof ct !== "string" || !CIPHERTEXT.test(ct)) return null;
  // Reject non-canonical trailing bits and impossible base64url lengths.
  if (
    ct.length % 4 === 1 ||
    (ct.length % 4 === 2 && !/[AQgw]$/.test(ct)) ||
    (ct.length % 4 === 3 && !/[AEIMQUYcgkosw048]$/.test(ct))
  )
    return null;
  return { v, enc, ct };
}

export function slotName(id: string): Promise<string> {
  return sha256(id);
}

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
