import type { LayoutGradient, LayoutPlacement } from "../api/types";
import type { TemplateFont } from "./fonts";
import type { TemplatePhoto } from "./photos";

export const templateCategories = [
  "welcome",
  "menu",
  "event",
  "notice",
  "celebration",
  "promotion",
  "information",
] as const;
export type TemplateCategory = (typeof templateCategories)[number];
export type TemplateOrientation = "landscape" | "portrait";

/** Studio has a translated name for each one. */
export type TemplateId =
  | "good-morning"
  | "visitor-check-in"
  | "guest-wifi"
  | "cafe-menu"
  | "pizza-friday"
  | "lunch-today"
  | "local-berries"
  | "fall-festival"
  | "live-music"
  | "save-the-date"
  | "this-week"
  | "game-day"
  | "art-club"
  | "sunday-service"
  | "closed-today"
  | "quiet-please"
  | "days-without-injury"
  | "thought-for-the-week"
  | "happy-birthday"
  | "thank-you"
  | "half-off"
  | "now-hiring"
  | "building-directory"
  | "opening-hours"
  | "room-schedule"
  | "way-in"
  | "sort-your-waste"
  | "class-timetable"
  | "weekly-lunch"
  | "price-list"
  | "staff-updates"
  | "morning-announcements"
  | "please-wait"
  | "out-of-order"
  | "event-agenda"
  | "employee-of-the-month"
  | "fundraising-goal"
  | "take-a-number"
  | "fire-evacuation"
  | "pool-rules"
  | "lost-and-found"
  | "holiday-hours"
  | "bus-times"
  | "staff-directory"
  | "job-openings"
  | "food-drive";

/** A layer before it has the IDs of one installation. */
export type TemplateLayer = Omit<
  LayoutPlacement,
  "id" | "layer" | "assetId"
> & {
  font?: TemplateFont;
  photo?: TemplatePhoto;
  /** Stands in for a photo that the organization could not store. */
  photoColor?: string;
};

export interface TemplatePage {
  background: string;
  gradient?: LayoutGradient;
  /** From the back to the front. */
  layers: TemplateLayer[];
}

export interface TemplateDesign {
  id: TemplateId;
  category: TemplateCategory;
  landscape: TemplatePage;
  portrait?: TemplatePage;
}
