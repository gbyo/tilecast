import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { widgetStory } from "@tilecast/widget-sdk/stories";
import manifest from "../tilecast.widget.json";
import counters from "../fixtures/counters.json";
import fixture from "../fixtures/default.json";
import gallery from "../fixtures/gallery.json";
import justCalled from "../fixtures/just-called.json";
import oneCounter from "../fixtures/one-counter.json";
import waiting from "../fixtures/waiting.json";
import widget from "./index.ts";

const meta: Meta = { title: "Plugins/now_serving/now-serving" };
export default meta;

const story = (
  input: unknown,
  frame: Parameters<typeof widgetStory>[3],
): StoryObj => widgetStory(widget, manifest as never, input, frame);

export const Landscape = story(fixture, "landscape");
export const Portrait = story(fixture, "portrait");
export const Strip = story(fixture, "strip");
export const Zone = story(fixture, "zone");
export const JustCalled = story(justCalled, "landscape");
export const Counters = story(counters, "landscape");
export const CountersPortrait = story(counters, "portrait");
export const Waiting = story(waiting, "landscape");
export const OneCounter = story(oneCounter, "landscape");
export const Light = story(gallery, "landscape");
