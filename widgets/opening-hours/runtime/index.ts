import { defineWidget } from "@tilecast/widget-sdk";
import { withLibraryFont } from "@tilecast/widget-kit";
import { TilecastOpeningHoursWidget } from "./opening-hours.ts";
import {
  parseOpeningHoursConfig,
  resolveOpeningHoursData,
  type OpeningHoursConfig,
  type OpeningHoursData,
} from "./model.ts";

export default defineWidget<OpeningHoursConfig, OpeningHoursData>({
  type: "tilecast.opening-hours",
  version: 1,
  tagName: "tc-widget-opening-hours",
  parseConfig: parseOpeningHoursConfig,
  resolveData: withLibraryFont(resolveOpeningHoursData),
  element: TilecastOpeningHoursWidget,
});
