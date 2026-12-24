import { describe, expect, it } from "vitest";
import type { ContentDefinitionField, DataSourceField } from "@/api/types";
import { suggestedSourceField } from "./fieldMapping";

const slot = (role: string, types: string[]): ContentDefinitionField => ({
  key: `${role}Field`,
  label: role,
  control: "data_source_field",
  dataSourceFieldTypes: types,
  ui: { semanticRole: role },
});

const feed = [
  { key: "title", label: "Title", type: "text" },
  { key: "start", label: "Start", type: "datetime" },
  { key: "end", label: "End", type: "datetime" },
  { key: "location", label: "Location", type: "text" },
] as DataSourceField[];

describe("suggestedSourceField", () => {
  it("matches a field that is named after the slot's role", () => {
    expect(suggestedSourceField(slot("end", ["datetime"]), feed)).toBe("end");
    expect(suggestedSourceField(slot("location", ["text"]), feed)).toBe(
      "location",
    );
  });

  it("prefers a declared role to a name", () => {
    const declared = [
      ...feed,
      { key: "venue", label: "Venue", type: "text", role: "location" },
    ] as DataSourceField[];
    expect(suggestedSourceField(slot("location", ["text"]), declared)).toBe(
      "venue",
    );
  });
});
