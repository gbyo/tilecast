import { describe, expect, it } from "vitest";
import { FAVICON_DARK, FAVICON_LIGHT, followFaviconScheme } from "./favicon";

describe("followFaviconScheme", () => {
  it("follows the browser color scheme, now and when it changes", () => {
    const link = { href: "" } as HTMLLinkElement;
    let change: (() => void) | undefined;
    const query = {
      matches: false,
      addEventListener: (_type: string, listener: () => void) => {
        change = listener;
      },
    } as unknown as MediaQueryList;
    followFaviconScheme(link, query);
    expect(link.href).toBe(FAVICON_LIGHT);
    (query as { matches: boolean }).matches = true;
    change?.();
    expect(link.href).toBe(FAVICON_DARK);
    (query as { matches: boolean }).matches = false;
    change?.();
    expect(link.href).toBe(FAVICON_LIGHT);
  });

  it("does nothing without an icon link", () => {
    expect(() =>
      followFaviconScheme(null, {
        matches: true,
        addEventListener: () => undefined,
      }),
    ).not.toThrow();
  });
});
