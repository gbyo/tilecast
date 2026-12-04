// Installation request authentication. A Server signs
//   "mosaic-v1\n" + METHOD + "\n" + PATH + "\n" + UNIX_SECONDS + "\n" + hex(SHA-256(body))
// with its Mosaic Ed25519 key. ML-DSA-65 uses mosaic-v2 and also binds the
// installation identifier immediately after the prefix.
import { idPattern } from "./registry";

export const MAX_CLOCK_SKEW_SECONDS = 600;
const KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/;
// FIPS 204 encodings are 1952 and 3309 bytes, respectively. The last
// character of the unpadded key has two unused bits, which must be zero.
export const PQ_KEY_PATTERN = /^[A-Za-z0-9_-]{2602}[AEIMQUYcgkosw048]$/;
export const PQ_SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{4412}$/;
export const PQ_ALGORITHM = "ML-DSA-65";

export type SignedRequest = {
  algorithm: "Ed25519" | typeof PQ_ALGORITHM;
  installationId: string;
  publicKey: string;
  timestamp: number;
  signature: string;
};

export type HeaderResult =
  | { ok: true; value: SignedRequest }
  | { ok: false; code: "invalid_signature" | "clock_skew" };

export function base64urlDecode(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** Cheap structural checks, before any cryptography or body parsing. */
export function readHeaders(
  headers: Headers,
  nowSeconds: number,
): HeaderResult {
  const installationId = headers.get("Mosaic-Installation") ?? "";
  const publicKey = headers.get("Mosaic-Key") ?? "";
  const timestampText = headers.get("Mosaic-Timestamp") ?? "";
  const signature = headers.get("Mosaic-Signature") ?? "";
  const algorithm = headers.get("Mosaic-Algorithm") ?? "Ed25519";
  if (algorithm !== PQ_ALGORITHM && algorithm !== "Ed25519")
    return { ok: false, code: "invalid_signature" };
  const validEncoding =
    algorithm === PQ_ALGORITHM
      ? PQ_KEY_PATTERN.test(publicKey) && PQ_SIGNATURE_PATTERN.test(signature)
      : KEY_PATTERN.test(publicKey) && SIGNATURE_PATTERN.test(signature);
  if (
    !idPattern().test(installationId) ||
    !validEncoding ||
    !/^\d{1,12}$/.test(timestampText)
  ) {
    return { ok: false, code: "invalid_signature" };
  }
  const timestamp = Number(timestampText);
  if (Math.abs(nowSeconds - timestamp) > MAX_CLOCK_SKEW_SECONDS)
    return { ok: false, code: "clock_skew" };
  return {
    ok: true,
    value: { installationId, publicKey, timestamp, signature, algorithm },
  };
}

export async function verify(
  request: SignedRequest,
  method: string,
  path: string,
  body: Uint8Array<ArrayBuffer>,
): Promise<boolean> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", body));
  const hex = Array.from(digest, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const modern = request.algorithm === PQ_ALGORITHM;
  const prefix = modern ? `mosaic-v2\n${request.installationId}` : "mosaic-v1";
  const message = new TextEncoder().encode(
    `${prefix}\n${method}\n${path}\n${request.timestamp}\n${hex}`,
  );
  try {
    const key = await crypto.subtle.importKey(
      modern ? "raw-public" : "raw",
      base64urlDecode(request.publicKey),
      request.algorithm,
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      request.algorithm,
      key,
      base64urlDecode(request.signature),
      message,
    );
  } catch {
    return false;
  }
}
