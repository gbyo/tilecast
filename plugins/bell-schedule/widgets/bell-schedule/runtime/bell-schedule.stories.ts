import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { widgetStory } from "@tilecast/widget-sdk/stories";
import manifest from "../tilecast.widget.json";
import after from "../fixtures/after.json";
import before from "../fixtures/before.json";
import closed from "../fixtures/closed.json";
import fixture from "../fixtures/default.json";
import gallery from "../fixtures/gallery.json";
import minutes from "../fixtures/minutes.json";
import passing from "../fixtures/passing.json";
import widget from "./index.ts";

const meta: Meta = { title: "Plugins/bell_schedule/bell-schedule" };
export default meta;

const story = (
  input: unknown,
  frame: Parameters<typeof widgetStory>[3],
): StoryObj => widgetStory(widget, manifest as never, input, frame);

export const Landscape = story(fixture, "landscape");
export const Portrait = story(fixture, "portrait");
export const Strip = story(fixture, "strip");
export const Zone = story(fixture, "zone");
export const Passing = story(passing, "landscape");
export const Before = story(before, "landscape");
export const After = story(after, "landscape");
export const Closed = story(closed, "landscape");
export const Minutes = story(minutes, "landscape");
export const Light = story(gallery, "landscape");
