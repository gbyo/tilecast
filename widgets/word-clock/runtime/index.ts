import { defineWidget, ready } from "@tilecast/widget-sdk";
import { withLibraryFont } from "@tilecast/widget-kit";
import {
  parseWordClockConfig,
  TilecastWordClockWidget,
  type WordClockConfig,
} from "./word-clock.ts";

export default defineWidget<WordClockConfig, object>({
  type: "tilecast.word-clock",
  version: 1,
  tagName: "tc-widget-word-clock",
  parseConfig: parseWordClockConfig,
  resolveData: withLibraryFont((_config: WordClockConfig) => ready({})),
  element: TilecastWordClockWidget,
});
