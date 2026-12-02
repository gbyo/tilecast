import type { NativeHost } from "./NativeHostProvider";
import type { FileExportPayload } from "./protocol";

const chunkBytes = 256 * 1024;

/** Match the native filename contract before choosing a staging name. The
 * fallback must be a known-safe name supplied by the export's owner. */
export function nativeExportFilename(filename: string, fallback: string) {
  if (
    !filename ||
    filename.startsWith(".") ||
    new TextEncoder().encode(filename).byteLength > 200
  ) {
    return fallback;
  }
  for (const character of filename) {
    const code = character.charCodeAt(0);
    if (character === "/" || character === "\\" || code < 32 || code === 127) {
      return fallback;
    }
  }
  return filename;
}

/** The native host stages one bounded chunk at a time using the existing
 * web session's bytes, never a URL, credential, or native path. */
export async function exportNativeFile(
  host: Pick<NativeHost, "send">,
  stream: ReadableStream<Uint8Array>,
  filename: string,
  signal: AbortSignal,
) {
  const requestId = `export-${Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  const reader = stream.getReader();
  const cancelReader = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", cancelReader, { once: true });
  const send = async (command: FileExportPayload) => {
    signal.throwIfAborted();
    if (!(await host.send("system/file-export", command))?.ok) {
      throw new Error("native_file_export_refused");
    }
  };
  let finished = false;
  try {
    await send({ requestId, operation: "start", filename });
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      for (let offset = 0; offset < value.byteLength; offset += chunkBytes) {
        const bytes = value.subarray(offset, offset + chunkBytes);
        // Avoid spreading a whole chunk onto the JavaScript call stack.
        let binary = "";
        for (let i = 0; i < bytes.length; i += 8192) {
          binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
        }
        await send({ requestId, operation: "append", data: btoa(binary) });
      }
    }
    await send({ requestId, operation: "finish" });
    finished = true;
  } finally {
    signal.removeEventListener("abort", cancelReader);
    if (!finished) {
      await reader.cancel().catch(() => {});
      await host.send("system/file-export", { requestId, operation: "cancel" });
    }
    reader.releaseLock();
  }
}

/** Only explicit same-origin attachment links are routed through this path. */
export async function downloadNativeAttachment(
  host: Pick<NativeHost, "send">,
  href: string,
  filename: string,
  signal: AbortSignal,
) {
  const url = new URL(href, window.location.href);
  if (url.origin !== window.location.origin)
    throw new Error("invalid_export_origin");
  const response = await fetch(url, {
    credentials: "same-origin",
    redirect: "error",
    signal,
    cache: "no-store",
  });
  if (
    !response.ok ||
    !response.body ||
    !/^attachment\b/i.test(response.headers.get("Content-Disposition") ?? "")
  ) {
    await response.body?.cancel();
    throw new Error("invalid_export_response");
  }
  await exportNativeFile(host, response.body, filename, signal);
}
