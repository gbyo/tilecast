import { defineWidget } from "@tilecast/widget-sdk";
import {
  parseNowServingConfig,
  resolveNowServingData,
  TilecastNowServingWidget,
  type NowServingConfig,
  type NowServingData,
} from "./now-serving.ts";

export default defineWidget<NowServingConfig, NowServingData>({
  type: "nowserving.now-serving",
  version: 1,
  tagName: "tc-widget-nowserving-now-serving",
  parseConfig: parseNowServingConfig,
  resolveData: (config, resources) => resolveNowServingData(config, resources),
  element: TilecastNowServingWidget,
});
