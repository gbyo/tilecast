import { describe, expect, it, vi } from "vitest";
import { PlayerAPI } from "./api";

const screenshot = {
  jpegBase64: "YWJj",
  width: 320,
  height: 180,
  capturedAt: "2026-12-14T00:00:00.000Z",
};

describe("Browser preview upload", () => {
  it("uses the same-origin authenticated multipart endpoint without an extension credential", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    const api = new PlayerAPI(transport);
    api.slotId = "slot-a";
    await api.uploadPreview(screenshot, "0.1.0");
    const [path, options] = transport.mock.calls[0]!;
    expect(path).toBe("/api/v1/player/preview");
    expect(options).toMatchObject({
      method: "POST",
      credentials: "same-origin",
      redirect: "error",
      headers: { "X-Tilecast-Player-Slot": "slot-a" },
    });
    const form = options?.body as FormData;
    expect(form.get("width")).toBe("320");
    expect(form.get("height")).toBe("180");
    expect(form.get("capturedAt")).toBe(screenshot.capturedAt);
    expect(form.get("playerVersion")).toBe("0.1.0");
    const file = form.get("preview") as Blob;
    expect(file.type).toBe("image/jpeg");
    expect(await file.text()).toBe("abc");
  });

  it("rejects an absent slot, invalid image and authoritative denial", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 403 }));
    const api = new PlayerAPI(transport);
    await expect(api.uploadPreview(screenshot, "0.1.0")).rejects.toThrow("invalid_preview");
    api.slotId = "slot-a";
    await expect(api.uploadPreview({ ...screenshot, width: 961 }, "0.1.0")).rejects.toThrow("invalid_preview");
    expect(transport).not.toHaveBeenCalled();
    await expect(api.uploadPreview(screenshot, "0.1.0")).rejects.toMatchObject({ status: 403, unreachable: false });
  });
});
