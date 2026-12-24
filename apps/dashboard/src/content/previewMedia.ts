/**
 * Reads one granted preview media URI in the Studio document and gives the
 * sandboxed Widget frame the bytes. The frame then needs no network: its
 * response policy allows only `data:` and `blob:` sources
 * (docs/widget-sandbox-threat-model.md). The frame could not read the
 * Server URL itself, because its opaque origin does not send the session
 * cookie.
 *
 * Only same-origin API paths are read. Grants come from Studio's own
 * resources, so anything else is refused rather than fetched.
 */
export async function previewMediaBlob(uri: string): Promise<Blob | null> {
  if (!uri.startsWith("/api/v1/")) return null;
  try {
    const response = await fetch(uri, { credentials: "same-origin" });
    return response.ok ? await response.blob() : null;
  } catch {
    return null;
  }
}
