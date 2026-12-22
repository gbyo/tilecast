import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { widgetStory } from "@tilecast/widget-sdk/stories";
import manifest from "../tilecast.widget.json";
import standard from "../fixtures/default.json";
import french from "../fixtures/french.json";
import spanish from "../fixtures/spanish.json";
import widget from "./index.ts";

const meta: Meta = { title: "Widgets/Word clock" };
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
export const SpanishLandscape = story(spanish, "landscape");
export const SpanishStrip = story(spanish, "strip");
export const FrenchLandscape = story(french, "landscape");
export const FrenchSidebar = story(french, "sidebar");
