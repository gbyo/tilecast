// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { NativeHost } from "./NativeHostProvider";
import { exportNativeFile, downloadNativeAttachment } from "./fileExport";
import type { FileExportPayload } from "./protocol";

function stream(bytes: Uint8Array) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

function fixture(refuse?: FileExportPayload["operation"]) {
  const commands: FileExportPayload[] = [];
  const send = vi.fn((_type: string, payload: FileExportPayload) => {
    commands.push(payload);
    return Promise.resolve(
      payload.operation === refuse
        ? null
        : { version: 1, ok: true, payload: {} },
    );
  });
  return { host: { send: send as NativeHost["send"] }, commands };
}

describe("native file export", () => {
  it("acknowledges bounded chunks in order, then finishes", async () => {
    const { host, commands } = fixture();
    const bytes = new Uint8Array(300_000).fill(97);
    await exportNativeFile(
      host,
      stream(bytes),
      "report.csv",
      new AbortController().signal,
    );
    expect(commands.map((command) => command.operation)).toEqual([
      "start",
      "append",
      "append",
      "finish",
    ]);
    expect(new Set(commands.map((command) => command.requestId)).size).toBe(1);
    const chunks = commands
      .filter((command) => command.operation === "append")
      .map((command) => atob(command.data));
    expect(chunks.map((chunk) => chunk.length)).toEqual([262_144, 37_856]);
    expect(chunks.join("")).toBe("a".repeat(bytes.length));
  });

  it("cancels the staging file rather than retrying an ambiguous failed append", async () => {
    const { host, commands } = fixture("append");
    await expect(
      exportNativeFile(
        host,
        stream(new Uint8Array([1, 2])),
        "report.csv",
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(commands.map((command) => command.operation)).toEqual([
      "start",
      "append",
      "cancel",
    ]);
  });

  it("refuses foreign URLs without fetching", async () => {
    const { host } = fixture();
    const fetch = vi.spyOn(globalThis, "fetch");
    await expect(
      downloadNativeAttachment(
        host,
        "https://other.invalid/private.csv",
        "report.csv",
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });
});
