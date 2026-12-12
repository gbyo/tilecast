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
        },
      }),
      SLOT,
    );
    expect([...response.headers.keys()]).toEqual(["content-type"]);
  });
});
