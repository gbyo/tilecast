/** Phone setup v2. The QR supplies a public key and one-time rendezvous code,
 * never an endpoint to fetch. The relay learns only the encrypted envelope. */
export const PHONE_SETUP_RELAY = "https://setup.tilecast.org";
export type PhoneSetupCode = { code: string; key: string };

export function parsePhoneSetupFragment(hash: string): PhoneSetupCode | null {
  if (hash.length > 2048) return null;
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  if (
    params.get("v") !== "2" ||
    ["v", "r", "k"].some((key) => params.getAll(key).length !== 1)
  )
    return null;
  const code = params.get("r");
  const key = params.get("k");
  if (
    !code ||
    !/^[A-Za-z0-9_-]{21}[AQgw]$/.test(code) ||
    !key ||
    !/^[A-Za-z0-9_-]{1621}[AQgw]$/.test(key)
  )
    return null;
  return { code, key };
}

export function parsePhoneSetupQr(value: string): PhoneSetupCode | null {
  const prefix = `${PHONE_SETUP_RELAY}/#`;
  return value.startsWith(prefix)
    ? parsePhoneSetupFragment(value.slice(prefix.length))
    : null;
}

const encode = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
const decode = (value: string) =>
  Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (c) =>
    c.charCodeAt(0),
  );

export async function sealPhoneSetup(
  setup: PhoneSetupCode,
  payload: { serverUrl: string; installationId: string },
) {
  // Loaded only for QR setup; ordinary Studio sessions do not load the KEM.
  const [{ CipherSuite, HkdfSha256, Aes256Gcm }, { XWing }] = await Promise.all(
    [import("@hpke/core"), import("@hpke/hybridkem-x-wing")],
  );
  const suite = new CipherSuite({
    kem: new XWing(),
    kdf: new HkdfSha256(),
    aead: new Aes256Gcm(),
  });
  const recipientPublicKey = await suite.kem.deserializePublicKey(
    decode(setup.key),
  );
  const encoder = new TextEncoder();
  const { ct, enc } = await suite.seal(
    { recipientPublicKey, info: encoder.encode("tilecast-setup-v2") },
    encoder.encode(JSON.stringify(payload)),
    encoder.encode(setup.code),
  );
  return { v: 2, enc: encode(enc), ct: encode(ct) };
}

export async function sendPhoneSetup(
  setup: PhoneSetupCode,
  installationId: string,
  signal: AbortSignal,
): Promise<"accepted" | "expired" | "failed"> {
  if (!window.isSecureContext || !window.crypto?.subtle) return "failed";
  const serverUrl = window.location.origin;
  if (serverUrl.length > 512 || !serverUrl.startsWith("https://"))
    return "failed";
  const envelope = await sealPhoneSetup(setup, { serverUrl, installationId });
  const response = await fetch(`${PHONE_SETUP_RELAY}/v2/rendezvous`, {
    method: "PUT",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    headers: {
      Authorization: `Rendezvous ${setup.code}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(envelope),
    signal,
  });
  if (response.status === 202) return "accepted";
  if (response.status === 409 || response.status === 410) return "expired";
  return "failed";
}
