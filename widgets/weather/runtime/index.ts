import { defineWidget } from "@tilecast/widget-sdk";
import { withLibraryFont } from "@tilecast/widget-kit";
import {
  parseWeatherConfig,
  resolveWeatherData,
  TilecastWeatherWidget,
  type WeatherConfig,
  type WeatherData,
} from "./weather.ts";

export default defineWidget<WeatherConfig, WeatherData>({
  type: "tilecast.weather",
  version: 2,
  tagName: "tc-widget-weather",
  parseConfig: parseWeatherConfig,
  // Weather reads the normalized Weather source the author connected. No
  // source or no usable record is an expected empty state, never an
  // error; a source without a records dataset is a configuration error.
  resolveData: withLibraryFont(resolveWeatherData),
  element: TilecastWeatherWidget,
});
