import { defineWidget } from "@tilecast/widget-sdk";
import { withLibraryFont } from "@tilecast/widget-kit";
import {
  parseDailyQuoteConfig,
  resolveDailyQuoteData,
  TilecastDailyQuoteWidget,
  type DailyQuoteConfig,
  type DailyQuoteData,
} from "./daily-quote.ts";

export default defineWidget<DailyQuoteConfig, DailyQuoteData>({
  type: "tilecast.daily-quote",
  version: 1,
  tagName: "tc-widget-daily-quote",
  parseConfig: parseDailyQuoteConfig,
  resolveData: withLibraryFont(resolveDailyQuoteData),
  element: TilecastDailyQuoteWidget,
});
