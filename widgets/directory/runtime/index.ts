import { defineWidget } from "@tilecast/widget-sdk";
import { withLibraryFont } from "@tilecast/widget-kit";
import { TilecastDirectoryWidget } from "./directory.ts";
import {
  parseDirectoryConfig,
  resolveDirectoryData,
  type DirectoryConfig,
  type DirectoryData,
} from "./model.ts";

export default defineWidget<DirectoryConfig, DirectoryData>({
  type: "tilecast.directory",
  version: 1,
  tagName: "tc-widget-directory",
  parseConfig: parseDirectoryConfig,
  resolveData: withLibraryFont(resolveDirectoryData),
  element: TilecastDirectoryWidget,
});
