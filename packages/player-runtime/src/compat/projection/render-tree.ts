/**
 * Render-tree intermediate representation.
 *
 * The runtime resolves every widget, layout, and declarative presentation
 * into this small, fully-resolved tree of primitives. All data binding,
 * typed formatting, and date selection happen here in the (testable) core;
 * the renderer receives only concrete strings, colors, and geometry and
 * builds DOM from them with no data logic of its own.
 *
 * This keeps the renderer process tiny and dependency-free — important on
 * 4 GiB / old-Intel hardware — and keeps the hard logic unit-testable in
 * Node without a DOM.
 */
import type { RuntimeWidgetComponentPayload } from "../../host/contract";
import type { LayoutCrop } from "../../views/layout-effects";

import type {
  RuntimeInteractionLimitsV1,
  RuntimeRemoteWebSpecV1,
  RuntimeZoneInteractionV1,
  RuntimeZoneWidgetInputV1,
} from "../../host/contract";

export interface BoxStyle {
  /** Absolute placement (layout zones); omitted for flow children. */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  background?: string;
  color?: string;
  padding?: number;
  gap?: number;
  direction?: "row" | "column";
  justify?: "start" | "center" | "end" | "space-between" | "space-around";
  align?: "start" | "center" | "end" | "stretch";
  radius?: number;
  borderWidth?: number;
  borderColor?: string;
  opacity?: number;
  grow?: number;
  wrap?: boolean;
  /** Grid template, e.g. "repeat(3, 1fr)". */
  columns?: string;
}

export interface TextStyle {
  color?: string;
  background?: string;
  fontSize?: number;
  fontWeight?: number;
  italic?: boolean;
  fontFamily?: string;
  align?: "left" | "center" | "right";
  verticalAlign?: "top" | "center" | "bottom";
  lineHeight?: number;
  letterSpacing?: number;
  maxLines?: number;
  /** Shrink font to fit the box (layout auto-fit primitives). */
  autoFit?: boolean;
  minFontSize?: number;
  padding?: number;
  radius?: number;
  borderWidth?: number;
  borderColor?: string;
}

export type RenderNode =
  | { t: "box"; style: BoxStyle; children: RenderNode[] }
  // `placement` marks the text and shapes of a Layout itself. They fill their
  // zone, and their lengths are in canvas units (views/layout-primitive.ts).
  | { t: "text"; value: string; style: TextStyle; placement?: true }
  | { t: "image"; src: string; fit: string; radius?: number }
  | { t: "qr"; src: string; label?: string }
  | {
      t: "shape";
      shape: "rectangle" | "circle" | "line";
      style: ShapeStyle;
      placement?: true;
    }
  | {
      t: "marquee";
      text: string;
      durationMs: number;
      direction: "left" | "right";
      style: TextStyle;
    }
  | { t: "progress"; ratio: number; color: string; track: string }
  | {
      t: "chart";
      chart: "line" | "bar" | "donut";
      series: number[];
      labels: string[];
      colors: string[];
      style: BoxStyle;
    }
  | { t: "divider"; color: string; vertical: boolean }
  | { t: "spacer"; grow: number }
  // Self-updating nodes: the renderer ticks these locally (once per second /
  // minute) instead of the runtime re-projecting and re-sending the whole
  // tree every tick — critical for keeping IPC and CPU near-idle on low-end
  // hardware while a clock or countdown is on screen.
  | {
      t: "clock";
      timezone: string;
      locale?: string;
      hour12?: boolean;
      showSeconds: boolean;
      style: TextStyle;
    }
  | {
      t: "countdown";
      target: string;
      timezone: string;
      recurrence: "none" | "daily" | "weekly" | "monthly" | "yearly";
      countUp: boolean;
      showDays: boolean;
      showHours: boolean;
      showMinutes: boolean;
      showSeconds: boolean;
      completionText: string;
      completionAction: "completed_text" | "hide" | "count_up";
      /** Use the compact schedule form: 1h 4m, 4m 12s, or 12s. */
      compact?: boolean;
      prefix?: string;
      suffix?: string;
      style: TextStyle;
    };

export interface ShapeStyle {
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  radius?: number;
}

/** A single-zone widget/presentation resolved to one root node. */
export interface WidgetRenderPayload {
  background: string;
  root: RenderNode;
  /** True only when an eligible fullscreen Widget explicitly reports no content. */
  autoSkip?: boolean;
}

/** A multi-zone layout resolved to positioned placements. */
export interface LayoutZone {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  layer: number;
  opacity: number;
  radius?: number;
  /** Degrees clockwise around the center. */
  rotation?: number;
  shadow?: { color: string; x: number; y: number; blur: number };
  /** Plays when the Layout comes on screen. */
  entrance?: { effect: string; durationMs: number; delayMs?: number };
  loop?: boolean;
  fallback?: "hide" | "background" | "previous";
  /** Exactly one of the following is set. */
  render?: RenderNode; // widget or primitive
  component?: RuntimeWidgetComponentPayload; // first-class Widget
  image?: { src: string; fit: string; crop?: LayoutCrop }; // asset placement
  playlistItems?: LayoutPlaylistItem[]; // playlistZone: rotates locally
  /** A web or YouTube Widget placement, shown by the host's remote web surface. */
  remoteWeb?: RuntimeRemoteWebSpecV1;
  groupId?: string;
  interaction?: RuntimeZoneInteractionV1;
  widgetInput?: RuntimeZoneWidgetInputV1;
}

export type LayoutPlaylistItem =
  import("../../host/contract").RuntimeLayoutZonePlaylistItem;

export interface LayoutRenderPayload {
  interaction?: RuntimeInteractionLimitsV1;
  canvasWidth: number;
  canvasHeight: number;
  /** A color, or a CSS gradient over the whole canvas. */
  background: string;
  backgroundImage?: string;
  backgroundImageViewport?: {
    x: number;
    y: number;
    width: number;
    height: number;
    canvasWidth: number;
    canvasHeight: number;
  };
  zones: LayoutZone[];
}
