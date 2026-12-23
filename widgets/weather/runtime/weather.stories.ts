import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { widgetStory } from "@tilecast/widget-sdk/stories";
import manifest from "../tilecast.widget.json";
import standard from "../fixtures/default.json";
import hourly from "../fixtures/hourly.json";
import color from "../fixtures/color.json";
import colorLight from "../fixtures/color-light.json";
import empty from "../fixtures/empty.json";
import noSource from "../fixtures/no-source.json";
import weather from "./index.ts";

const meta: Meta = { title: "Widgets/Weather" };
export default meta;

const story = (
  fixture: unknown,
  frame: Parameters<typeof widgetStory>[3],
): StoryObj => widgetStory(weather, manifest as never, fixture, frame);

export const DefaultLandscape = story(standard, "landscape");
export const DefaultPortrait = story(standard, "portrait");
export const DefaultStrip = story(standard, "strip");
export const DefaultSidebar = story(standard, "sidebar");
export const DefaultZone = story(standard, "zone");
export const HourlyLandscape = story(hourly, "landscape");
export const HourlyPortrait = story(hourly, "portrait");
export const HourlyStrip = story(hourly, "strip");
export const HourlySidebar = story(hourly, "sidebar");
export const HourlyZone = story(hourly, "zone");
export const ColorLandscape = story(color, "landscape");
export const ColorPortrait = story(color, "portrait");
export const ColorStrip = story(color, "strip");
export const ColorSidebar = story(color, "sidebar");
export const ColorZone = story(color, "zone");
export const ColorLightLandscape = story(colorLight, "landscape");
export const ColorLightPortrait = story(colorLight, "portrait");
export const ColorLightZone = story(colorLight, "zone");
export const EmptyZone = story(empty, "zone");
export const NoSourceZone = story(noSource, "zone");
