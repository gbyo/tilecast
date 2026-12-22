import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { widgetStory } from "@tilecast/widget-sdk/stories";
import manifest from "../tilecast.widget.json";
import standard from "../fixtures/default.json";
import closing from "../fixtures/closing.json";
import holiday from "../fixtures/holiday.json";
import list from "../fixtures/list.json";
import noHours from "../fixtures/no-hours.json";
import noSource from "../fixtures/no-source.json";
import split from "../fixtures/split.json";
import widget from "./index.ts";

const meta: Meta = { title: "Widgets/Opening hours" };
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
export const HolidayLandscape = story(holiday, "landscape");
export const HolidayStrip = story(holiday, "strip");
export const SplitLandscape = story(split, "landscape");
export const SplitPortrait = story(split, "portrait");
export const ListLandscape = story(list, "landscape");
export const ListZone = story(list, "zone");
export const ClosingZone = story(closing, "zone");
export const ClosingLandscape = story(closing, "landscape");
export const NoHours = story(noHours, "zone");
export const NoSource = story(noSource, "zone");
