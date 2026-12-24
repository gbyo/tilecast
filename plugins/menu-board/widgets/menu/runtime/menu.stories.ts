import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { widgetStory } from "@tilecast/widget-sdk/stories";
import manifest from "../tilecast.widget.json";
import fixture from "../fixtures/default.json";
import gallery from "../fixtures/gallery.json";
import touch from "../fixtures/touch.json";
import widget from "./index.ts";

const meta: Meta = { title: "Plugins/menu_board/menu" };
export default meta;

const story = (frame: Parameters<typeof widgetStory>[3]): StoryObj =>
  widgetStory(widget, manifest as never, fixture, frame);

export const Landscape = story("landscape");
export const Portrait = story("portrait");
export const Strip = story("strip");
export const Zone = story("zone");

/** A visitor picks a category, scrolls it, and opens an item. */
const touchStory = (
  frame: Parameters<typeof widgetStory>[3],
  view?: Record<string, unknown>,
): StoryObj =>
  widgetStory(
    widget,
    manifest as never,
    {
      ...touch,
      media: gallery.media,
      context: { interaction: { events: [], view } },
    },
    frame,
  );
export const TouchLandscape = touchStory("landscape");
export const TouchPortrait = touchStory("portrait");
export const TouchCategory = touchStory("landscape", { category: "Pasta" });
export const TouchDetails = touchStory("landscape", { item: "t2" });
export const TouchDetailsPortrait = touchStory("portrait", { item: "t2" });
