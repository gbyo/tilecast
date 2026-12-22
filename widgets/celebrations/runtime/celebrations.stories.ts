import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { widgetStory } from "@tilecast/widget-sdk/stories";
import manifest from "../tilecast.widget.json";
import standard from "../fixtures/default.json";
import empty from "../fixtures/empty.json";
import noSource from "../fixtures/no-source.json";
import several from "../fixtures/several.json";
import photo from "../fixtures/photo.json";
import photos from "../fixtures/photos.json";
import upcoming from "../fixtures/upcoming.json";
import widget from "./index.ts";

const meta: Meta = { title: "Widgets/Celebrations" };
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
export const SeveralLandscape = story(several, "landscape");
export const SeveralPortrait = story(several, "portrait");
export const SeveralStrip = story(several, "strip");
export const UpcomingLandscape = story(upcoming, "landscape");
export const UpcomingStrip = story(upcoming, "strip");
export const PhotoLandscape = story(photo, "landscape");
export const PhotoStrip = story(photo, "strip");
export const PhotoZone = story(photo, "zone");
export const PhotosLandscape = story(photos, "landscape");
export const PhotosPortrait = story(photos, "portrait");
export const Empty = story(empty, "zone");
export const NoSource = story(noSource, "zone");
