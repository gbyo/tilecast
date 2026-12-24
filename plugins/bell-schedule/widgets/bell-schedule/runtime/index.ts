import { defineWidget } from "@tilecast/widget-sdk";
import {
  parseBellScheduleConfig,
  resolveBellScheduleData,
  TilecastBellScheduleWidget,
  type BellScheduleConfig,
  type BellScheduleData,
} from "./bell-schedule.ts";

export default defineWidget<BellScheduleConfig, BellScheduleData>({
  type: "bellschedule.bell-schedule",
  version: 1,
  tagName: "tc-widget-bellschedule-bell-schedule",
  parseConfig: parseBellScheduleConfig,
  resolveData: (config, resources) =>
    resolveBellScheduleData(config, resources),
  element: TilecastBellScheduleWidget,
});
