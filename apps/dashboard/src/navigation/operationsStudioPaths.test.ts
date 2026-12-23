// @vitest-environment jsdom
// The Server names these Studio pages in its operations projections, and
// native Handoff opens them. Each must reach a real route, not the catch-all.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { matchRoutes } from "react-router";
import { describe, expect, it } from "vitest";
import { studioRoutes } from "../App";

const shared = JSON.parse(
  readFileSync(
    resolve(
      __dirname,
      "../../../../packages/api-schema/operations/studio-paths.json",
    ),
    "utf8",
  ),
) as { paths: Record<string, string> };

describe("operations Studio paths", () => {
  it.each(Object.entries(shared.paths))(
    "%s reaches a Studio route",
    (_, path) => {
      const pathname = path
        .replace("{id}", "6e3b1d9a-4c7e-4f0b-9a55-2d2d7e1c9b10")
        .replace(/\?.*$/, "");
      const matches = matchRoutes(studioRoutes, pathname) ?? [];
      expect(matches.length).toBeGreaterThan(0);
      expect(matches.at(-1)?.route.path).not.toBe("*");
    },
  );
});
