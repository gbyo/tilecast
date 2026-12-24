import { defineWidget } from "@tilecast/widget-sdk";
import { withLibraryFont } from "@tilecast/widget-kit";
import { TilecastCelebrationsWidget } from "./celebrations.ts";
import {
  parseCelebrationsConfig,
  resolveCelebrationsData,
  type CelebrationsConfig,
  type CelebrationsData,
} from "./model.ts";

export default defineWidget<CelebrationsConfig, CelebrationsData>({
  type: "tilecast.celebrations",
  version: 1,
  tagName: "tc-widget-celebrations",
  parseConfig: parseCelebrationsConfig,
  resolveData: withLibraryFont(resolveCelebrationsData),
  element: TilecastCelebrationsWidget,
});
