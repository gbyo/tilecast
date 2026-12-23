/**
 * What a preview needs to let an author use a Layout as a visitor does: the
 * session, the input layer and the keyboard of the Player. The host supplies
 * the pages, and the units of the screen that it draws
 * (static/interaction.css).
 */
export { browserClock } from "./clock/scheduler";
export {
  VisitorInteraction,
  type InteractionInput,
  type InteractionView,
  type WidgetMessage,
} from "./engine/interaction";
export type { StageEntry } from "./engine/model";
export type { RuntimeLayoutZone } from "./host/contract";
export { inputInBox } from "./surfaces/visitor-input";
export { InteractionLayer } from "./views/interaction-layer";
export { keyboardLayout } from "./views/keyboard-layout";
