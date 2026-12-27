import { describe, expect, it } from "vitest";
import { isCompleteUrl } from "./useLivePreview";

describe("isCompleteUrl", () => {
  it("reads public and local addresses", () => {
    for (const address of [
      "https://example.org/feed.ics",
      " https://example.org ",
      "http://192.168.1.20/menu.json",
      "http://nas.local/feed.xml",
      "http://nas/feed",
      "http://localhost:8080",
      "http://[fd00::1]/feed",
    ])
      expect(isCompleteUrl(address), address).toBe(true);
  });

  it("waits for the rest of an address", () => {
    for (const address of [
      undefined,
      "",
      "https://",
      "https://exam",
      "http://nas",
      "example.org/feed",
      "ftp://example.org/feed",
      "file:///etc/hosts",
    ])
      expect(isCompleteUrl(address), address).toBe(false);
  });
});
