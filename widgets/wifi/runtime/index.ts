import { defineWidget, empty, ready } from "@tilecast/widget-sdk";
import { withLibraryFont } from "@tilecast/widget-kit";
import {
  parseWifiConfig,
  TilecastWifiWidget,
  type WifiConfig,
} from "./wifi.ts";

export default defineWidget<WifiConfig, object>({
  type: "tilecast.wifi",
  version: 1,
  tagName: "tc-widget-wifi",
  parseConfig: parseWifiConfig,
  resolveData: withLibraryFont((config: WifiConfig) =>
    config.network === "" ? empty("no_network") : ready({}),
  ),
  element: TilecastWifiWidget,
});
