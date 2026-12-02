// Installation request authentication. A Server signs
//   "mosaic-v1\n" + METHOD + "\n" + PATH + "\n" + UNIX_SECONDS + "\n" + hex(SHA-256(body))
// with its Mosaic Ed25519 key (apps/server/internal/mosaic/identity.go).
// Verification uses the Workers Web Crypto Ed25519 implementation.
import { idPattern } from "./registry";

export const MAX_CLOCK_SKEW_SECONDS = 600;
const KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/;

export type SignedRequest = {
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
  if (
    !idPattern().test(installationId) ||
    !KEY_PATTERN.test(publicKey) ||
    !SIGNATURE_PATTERN.test(signature) ||
    !/^\d{1,12}$/.test(timestampText)
  ) {
    return { ok: false, code: "invalid_signature" };
  }
  const timestamp = Number(timestampText);
  if (Math.abs(nowSeconds - timestamp) > MAX_CLOCK_SKEW_SECONDS)
    return { ok: false, code: "clock_skew" };
  return {
    ok: true,
    value: { installationId, publicKey, timestamp, signature },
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
  const message = new TextEncoder().encode(
    `mosaic-v1\n${method}\n${path}\n${request.timestamp}\n${hex}`,
  );
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      base64urlDecode(request.publicKey),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      base64urlDecode(request.signature),
      message,
    );
  } catch {
    return false;
  }
}
