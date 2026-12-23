import { afterEach, describe, expect, it, vi } from "vitest";
import { previewMediaBlob } from "./previewMedia";

describe("previewMediaBlob", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads a granted API path with the Studio session", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(new Response(new Blob(["png"]))),
    );
    vi.stubGlobal("fetch", fetchMock);
    const blob = await previewMediaBlob("/api/v1/assets/a/preview");
    expect(await blob?.text()).toBe("png");
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/assets/a/preview", {
      credentials: "same-origin",
    });
  });

  it("refuses anything but a same-origin API path", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    for (const uri of [
      "https://evil.example/a.png",
      "//evil.example/a.png",
      "/media/a.png",
      "data:image/png;base64,AA==",
    ])
      expect(await previewMediaBlob(uri)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("gives nothing for a failed read", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response(null, { status: 404 }))),
    );
    expect(await previewMediaBlob("/api/v1/assets/a/preview")).toBeNull();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("offline"))),
    );
    expect(await previewMediaBlob("/api/v1/assets/a/preview")).toBeNull();
  });
});
