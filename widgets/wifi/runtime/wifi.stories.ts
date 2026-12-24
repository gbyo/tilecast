import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { widgetStory } from "@tilecast/widget-sdk/stories";
import manifest from "../tilecast.widget.json";
import standard from "../fixtures/default.json";
import empty from "../fixtures/empty.json";
import long from "../fixtures/long.json";
import open from "../fixtures/open.json";
import widget from "./index.ts";

const meta: Meta = { title: "Widgets/Wi-Fi" };
export default meta;

const story = (
  fixture: unknown,
  frame: Parameters<typeof widgetStory>[3],
): StoryObj => widgetStory(widget, manifest as never, fixture, frame);

export const Landscape = story(standard, "landscape");
export const Portrait = story(standard, "portrait");
export const Strip = story(standard, "strip");
export const Sidebar = story(standard, "sidebar");
export const Zone = story(standard, "zone");
export const OpenLandscape = story(open, "landscape");
export const LongLandscape = story(long, "landscape");
export const LongSidebar = story(long, "sidebar");
export const LongStrip = story(long, "strip");
export const Empty = story(empty, "zone");
