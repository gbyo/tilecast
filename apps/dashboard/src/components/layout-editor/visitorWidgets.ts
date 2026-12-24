import type { WidgetInput, WidgetInteraction } from "@tilecast/widget-sdk";
import type { WidgetExecutionRequest } from "@tilecast/widget-sdk/executor";
import { createContext } from "react";
import type { LayoutPlacement } from "../../api/types";

/** What connects a Widget in a preview to the visitor session. */
export interface VisitorWidget extends Pick<
  WidgetExecutionRequest,
  "onAction" | "onView" | "onTextRequest"
> {
  interaction: WidgetInteraction;
  /** The Widget takes input until the returned function is called. */
  connect(box: HTMLElement, input: (input: WidgetInput) => void): () => void;
}

/**
 * The Widgets that a visitor can use on the page that a preview shows. Null
 * where a Widget only shows content, for example on the editor canvas.
 */
export const VisitorWidgets = createContext<
  ((item: LayoutPlacement) => VisitorWidget | null) | null
>(null);
