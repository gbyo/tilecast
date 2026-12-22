import { defineWidget } from "@tilecast/widget-sdk";
import { withLibraryFont } from "@tilecast/widget-kit";
import { TilecastCalendarGridWidget } from "./calendar-grid.ts";
import {
  parseCalendarGridConfig,
  resolveCalendarGridData,
  type CalendarGridConfig,
  type CalendarGridData,
} from "./model.ts";

export default defineWidget<CalendarGridConfig, CalendarGridData>({
  type: "tilecast.calendar-grid",
  version: 1,
  tagName: "tc-widget-calendar-grid",
  parseConfig: parseCalendarGridConfig,
  resolveData: withLibraryFont(resolveCalendarGridData),
  element: TilecastCalendarGridWidget,
});
