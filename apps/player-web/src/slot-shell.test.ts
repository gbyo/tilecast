import { describe, expect, it } from "vitest";
import { slotShell } from "./slot-shell";

const SLOT = "0b9f6a3e-1c2d-4e5f-8a7b-9c0d1e2f3a4b";

describe("slotShell", () => {
  it("points the manifest link at the slot", async () => {
    const response = await slotShell(
      new Response('<link href="/player/manifest.webmanifest">', {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      }),
      SLOT,
    );
    expect(await response.text()).toBe(
      `<link href="/player/${SLOT}/manifest.webmanifest">`,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(
      "text/html; charset=utf-8",
    );
  });

  it("drops headers that describe the original bytes", async () => {
    const response = await slotShell(
      new Response("<html></html>", {
        headers: {
          "Content-Type": "text/html",
          "Content-Length": "13",
          "Content-Encoding": "br",
          "Content-Range": "bytes 0-12/13",
          "ETag": '"original"',
          "Content-Security-Policy": "frame-ancestors 'none'",
          "X-Frame-Options": "DENY",
          "Permissions-Policy": "camera=()",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        },
      }),
      SLOT,
    );
    expect(Object.fromEntries(response.headers)).toEqual({
      "cache-control": "no-store",
      "content-security-policy": "frame-ancestors 'none'",
      "content-type": "text/html",
      "permissions-policy": "camera=()",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
    });
  });
});
