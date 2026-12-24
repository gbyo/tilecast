import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { widgetStory } from "@tilecast/widget-sdk/stories";
import manifest from "../tilecast.widget.json";
import day from "../fixtures/day.json";
import light from "../fixtures/light.json";
import month from "../fixtures/default.json";
import noSource from "../fixtures/no-source.json";
import plain from "../fixtures/no-events.json";
import week from "../fixtures/week.json";
import weeks from "../fixtures/weeks.json";
import widget from "./index.ts";

const meta: Meta = { title: "Widgets/Calendar grid" };
export default meta;

const story = (
  fixture: unknown,
  frame: Parameters<typeof widgetStory>[3],
): StoryObj => widgetStory(widget, manifest as never, fixture, frame);

export const MonthLandscape = story(month, "landscape");
export const MonthPortrait = story(month, "portrait");
export const MonthStrip = story(month, "strip");
export const MonthSidebar = story(month, "sidebar");
export const MonthZone = story(month, "zone");
export const MonthLight = story(light, "landscape");
export const FiveWeeks = story(weeks, "landscape");
export const WeekLandscape = story(week, "landscape");
export const WeekPortrait = story(week, "portrait");
export const WeekZone = story(week, "zone");
export const DayLandscape = story(day, "landscape");
export const DayPortrait = story(day, "portrait");
export const DayZone = story(day, "zone");
export const PlainMonth = story(plain, "landscape");
export const NoSource = story(noSource, "zone");
