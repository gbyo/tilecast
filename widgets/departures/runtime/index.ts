import { defineWidget } from "@tilecast/widget-sdk";
import { withLibraryFont } from "@tilecast/widget-kit";
import { TilecastDeparturesWidget } from "./departures.ts";
import {
  parseDeparturesConfig,
  resolveDeparturesData,
  type DeparturesConfig,
  type DeparturesData,
} from "./model.ts";

export default defineWidget<DeparturesConfig, DeparturesData>({
  type: "tilecast.departures",
  version: 1,
  tagName: "tc-widget-departures",
  parseConfig: parseDeparturesConfig,
  resolveData: withLibraryFont(resolveDeparturesData),
  element: TilecastDeparturesWidget,
});
