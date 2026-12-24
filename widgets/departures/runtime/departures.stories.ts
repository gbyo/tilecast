import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { widgetStory } from "@tilecast/widget-sdk/stories";
import manifest from "../tilecast.widget.json";
import standard from "../fixtures/default.json";
import empty from "../fixtures/empty.json";
import few from "../fixtures/few.json";
import light from "../fixtures/light.json";
import noSource from "../fixtures/no-source.json";
import trains from "../fixtures/trains.json";
import unavailable from "../fixtures/unavailable.json";
import widget from "./index.ts";

const meta: Meta = { title: "Widgets/Departures" };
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
export const TrainsLandscape = story(trains, "landscape");
export const TrainsPortrait = story(trains, "portrait");
export const TrainsStrip = story(trains, "strip");
export const LightLandscape = story(light, "landscape");
export const LightZone = story(light, "zone");
export const FewLandscape = story(few, "landscape");
export const Empty = story(empty, "zone");
export const Unavailable = story(unavailable, "landscape");
export const NoSource = story(noSource, "zone");
