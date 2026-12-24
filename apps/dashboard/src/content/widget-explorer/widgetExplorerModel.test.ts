import { describe, expect, it } from "vitest";
import type { DataSourceDefinition, DataSourceField } from "@/api/types";
import {
  definitionFrom,
  repositoryCatalog,
} from "@/components/content/widget-editor/testing";
import { galleryPreview } from "./galleryPreviews";
import { widgetAuthoring } from "@/components/content/widget-editor/widgetAuthoring";
import {
  connectedConfiguration,
  widgetDataFit,
  widgetsForSource,
} from "./widgetDataFit";
import { explorerWidgets } from "./widgetExplorerModel";

const catalog = repositoryCatalog();
const ready = { state: "ready", plugins: [] } as const;
const widgets = explorerWidgets(catalog.widgets, ready);

describe("gallery images", () => {
  it("covers every Widget an author can add except web integrations", () => {
    const missing = widgets
      .filter(
        (widget) =>
          widget.definition.runtime !== "web" &&
          widget.definition.source?.kind !== "package" &&
          widget.preview === null,
      )
      .map((widget) => widget.id);
    expect(missing).toEqual([]);
  });

  it("gives each image the shape of its frame", () => {
    for (const { id, preview } of widgets) {
      if (!preview) continue;
      expect(preview.width, id).toBeGreaterThan(0);
      expect(preview.srcSet, id).toContain("w");
    }
  });

  it("takes a package Widget's image from its definition only", () => {
    const package_ = {
      id: "clock",
      source: {
        kind: "package" as const,
        packageId: "acme.clock",
        packageVersion: "1.0.0",
        digest: "sha256:1",
      },
    };
    expect(galleryPreview(package_)).toBeNull();
    expect(
      galleryPreview({
        ...package_,
        galleryPreview: { url: "/api/v1/x?v=1", width: 960, height: 540 },
      }),
    ).toEqual({ src: "/api/v1/x?v=1", width: 960, height: 540 });
  });
});

function sourceShape(id: string, fields: DataSourceField[]) {
  const definition = catalog.dataSources.find(
    (candidate) => candidate.id === id,
  ) as DataSourceDefinition;
  return { definition, fields };
}

describe("widgetDataFit", () => {
  const events = sourceShape("manual", [
    { key: "title", label: "Title", type: "text", role: "title" },
    { key: "start", label: "Start", type: "datetime", role: "start" },
  ]);
  const ids = (shape: ReturnType<typeof sourceShape>) =>
    widgetsForSource(widgets, shape).map((widget) => widget.id);

  it("lists Widgets whose declared needs the source meets", () => {
    const fits = ids(events);
    expect(fits).toContain("agenda");
    expect(fits).not.toContain("clock");
    expect(fits).not.toContain("website");
  });

  it("drops a Widget the source's fields cannot satisfy", () => {
    const textOnly = sourceShape("manual", [
      { key: "note", label: "Note", type: "text" },
    ]);
    expect(ids(textOnly)).not.toContain("agenda");
    expect(
      widgetDataFit(definitionFrom(catalog, "agenda"), textOnly),
    ).toBeNull();
  });

  it.each([
    ["destination", "Scheduled time"],
    ["to", "departs"],
    ["line", "expected_time"],
  ])("offers Departures for a timetable with %s and %s", (place, time) => {
    const timetable = (...keys: string[]) =>
      sourceShape(
        "manual",
        keys.map((key) => ({ key, label: key, type: "text" })),
      );
    expect(ids(timetable(place, time))).toContain("departures");
    expect(ids(timetable(place))).not.toContain("departures");
    expect(ids(timetable(time))).not.toContain("departures");
  });

  it("puts the Widgets made for the source first", () => {
    const fits = ids(events);
    expect(fits.indexOf("agenda")).toBeLessThan(fits.indexOf("table"));
  });
});

describe("connectedConfiguration", () => {
  it("makes Daily Quote read the source instead of its built-in quotes", () => {
    const definition = definitionFrom(catalog, "daily-quote");
    const sayings = sourceShape("manual", [
      { key: "quote", label: "Quote", type: "text" },
      { key: "author", label: "Author", type: "text" },
    ]);
    expect(
      connectedConfiguration(definition, widgetAuthoring(definition, catalog), {
        id: "sayings",
        name: "Sayings",
        ...sayings,
      }),
    ).toMatchObject({
      collection: "source",
      dataSourceId: "sayings",
      textField: "quote",
      authorField: "author",
    });
  });
});
