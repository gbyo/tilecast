import { describe, expect, it } from "vitest";
import type {
  DataSource,
  DataSourceDefinition,
  WidgetDefinition,
} from "@/api/types";
import { packageSource } from "./usePackageSource";

const owner = (packageId: string) => ({
  kind: "package" as const,
  packageId,
  packageVersion: "1.0.0",
  digest: "sha256:1",
});
const board = {
  id: "acme.board",
  source: owner("acme"),
  configurationSchema: {
    fields: [
      {
        key: "dataSourceId",
        control: "data_source",
        acceptedDataSourceKinds: ["records"],
        requiredFields: { screens: "number" },
      },
    ],
  },
} as unknown as WidgetDefinition;

function feed(id: string, packageId: string, field = "screens") {
  return {
    id,
    source: owner(packageId),
    outputSchema: { kind: "records", fields: [{ key: field, type: "number" }] },
  } as unknown as DataSourceDefinition;
}
const saved = (id: string, provider: string) =>
  ({ id, provider }) as unknown as DataSource;

describe("packageSource", () => {
  const definitions = [
    feed("acme.status", "acme"),
    feed("acme.other", "acme", "name"),
    feed("rival.status", "rival"),
  ];

  it("finds the one feed of the package that fits its Widget", () => {
    expect(
      packageSource(
        board,
        [
          saved("rival", "rival.status"),
          saved("other", "acme.other"),
          saved("status", "acme.status"),
          saved("manual", "manual"),
        ],
        definitions,
      ),
    ).toBe("status");
  });

  it("leaves the choice open with none or several", () => {
    expect(packageSource(board, [], definitions)).toBe("");
    expect(
      packageSource(
        board,
        [saved("a", "acme.status"), saved("b", "acme.status")],
        definitions,
      ),
    ).toBe("");
  });

  it("does not choose for a Widget no package owns", () => {
    expect(
      packageSource(
        { ...board, source: { kind: "core" } },
        [saved("status", "acme.status")],
        definitions,
      ),
    ).toBe("");
  });
});
