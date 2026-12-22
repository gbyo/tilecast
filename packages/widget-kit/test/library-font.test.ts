import { describe, expect, it } from "vitest";
import { ready, type WidgetResources } from "@tilecast/widget-sdk";
import { parseFontId, withLibraryFont } from "../src/library-font.ts";

const FONT = "0a1b2c3d-1111-4111-8111-00000000000a";

const resources = (granted: readonly string[]) =>
  ({
    font: (id: string) => (granted.includes(id) ? `tcf-${id}` : null),
  }) as unknown as WidgetResources;

describe("library fonts", () => {
  it("reads only a font id", () => {
    expect(parseFontId(FONT.toUpperCase())).toBe(FONT);
    for (const value of ["", "Oswald", "x; color: red", null, 4]) {
      expect(parseFontId(value)).toBeNull();
    }
  });

  it("adds the granted family, and the bundled face for one not granted", () => {
    const resolve = withLibraryFont((_: { fontId: string | null }) =>
      ready({ total: 2 }),
    );
    const font = (id: string | null, granted: string[]) => {
      const result = resolve({ fontId: id }, resources(granted));
      return result.state === "ready" ? result.data.font : undefined;
    };
    expect(font(FONT, [FONT])).toBe(`tcf-${FONT}`);
    expect(font(FONT, [])).toBeNull();
    expect(font(null, [FONT])).toBeNull();
  });
});
