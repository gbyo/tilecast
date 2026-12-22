import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { widgetStory } from "@tilecast/widget-sdk/stories";
import manifest from "../tilecast.widget.json";
import standard from "../fixtures/default.json";
import fact from "../fixtures/fact.json";
import long from "../fixtures/long.json";
import source from "../fixtures/source.json";
import widget from "./index.ts";

const meta: Meta = { title: "Widgets/Daily quote" };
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
export const LongLandscape = story(long, "landscape");
export const LongSidebar = story(long, "sidebar");
export const LongStrip = story(long, "strip");
export const LongZone = story(long, "zone");
export const FactLandscape = story(fact, "landscape");
export const SourcePortrait = story(source, "portrait");
