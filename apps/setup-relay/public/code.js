// @ts-check
// Human-readable 40-bit commitment to the separate code-entry key and slot.
// It is not a credential: the Player must approve code-entry requests locally.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const DOMAIN = "tilecast-setup-code-v2\0";

/** @param {string} value */
export function normalizeSetupCode(value) {
  if (value.length > 24) return null;
  const code = value
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  return /^[0-9A-HJKMNP-TV-Z]{8}$/.test(code) ? code : null;
}

/** @param {string} r @param {string} k */
export async function setupCode(r, k) {
  const digest = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(DOMAIN + r + "\0" + k),
    ),
  );
  let bits = 0;
  let count = 0;
  let result = "";
  for (const byte of digest.slice(0, 5)) {
    bits = (bits << 8) | byte;
    count += 8;
    while (count >= 5) {
      count -= 5;
      result += ALPHABET[(bits >> count) & 31];
    }
  }
  return result;
}

/** @param {unknown} value @returns {value is {r: string, k: string}} */
export function validSetupBundle(value) {
  if (!value || typeof value !== "object" || !("r" in value) || !("k" in value))
    return false;
  return (
    typeof value.r === "string" &&
    /^[A-Za-z0-9_-]{21}[AQgw]$/.test(value.r) &&
    typeof value.k === "string" &&
    /^[A-Za-z0-9_-]{1621}[AQgw]$/.test(value.k)
  );
}
