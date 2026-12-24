/**
 * @tilecast/widget-sdk — the Widgets V2 contract. See docs/widgets-v2.md.
 *
 * This entry is what a Widget module imports. Hosts additionally import
 * `./mount` and `./discovery`; tests and stories import `./testing`.
 */
export {
  defineWidget,
  definitionProblem,
  WidgetRegistry,
  type AnyWidgetDefinition,
  type ConfigResult,
  type WidgetDefinition,
  type WidgetElement,
  type WidgetElementConstructor,
  type WidgetElementInputs,
  type WidgetInputReceiver,
} from "./definition.ts";
export {
  luminance,
  parseHexColor,
  resolveTheme,
  TILECAST_DISPLAY_THEME,
  validLocale,
  validTimeZone,
  type ThemeScheme,
  type WidgetClock,
  type WidgetContext,
  type WidgetTheme,
  type WidgetTimer,
} from "./context.ts";
export {
  createWidgetResources,
  empty,
  failure,
  firstRecordsDataset,
  LIBRARY_FONT_FAMILY,
  ready,
  type ResourceGrant,
  type ResourceTables,
  type WidgetCacheState,
  type WidgetDateSelection,
  type WidgetDataDocument,
  type WidgetDataset,
  type WidgetField,
  type WidgetMediaRef,
  type WidgetPoint,
  type WidgetRecord,
  type WidgetResolution,
  type WidgetResources,
  type WidgetValue,
} from "./resources.ts";
export {
  announceEmpty,
  announceError,
  announceReady,
  widgetInputRevision,
  WIDGET_EMPTY_EVENT,
  WIDGET_ERROR_EVENT,
  WIDGET_READY_EVENT,
  type WidgetElementEventMap,
  type WidgetEmptyDetail,
  type WidgetErrorDetail,
  type WidgetReadyDetail,
} from "./events.ts";
export {
  announceAction,
  announceTextRequest,
  announceView,
  MAX_RECORD_ID_LENGTH,
  MAX_WIDGET_TEXT_LENGTH,
  MAX_WIDGET_VIEW_LENGTH,
  parseWidgetAction,
  parseWidgetTextRequest,
  parseWidgetView,
  WIDGET_ACTION_EVENT,
  WIDGET_EVENT_NAME,
  WIDGET_TEXT_REQUEST_EVENT,
  WIDGET_VIEW_EVENT,
  type WidgetAction,
  type WidgetFocusMove,
  type WidgetInput,
  type WidgetInteraction,
  type WidgetTextRequest,
} from "./input.ts";
export {
  boundedCode,
  componentCapability,
  COMPONENT_TYPE_PATTERN,
  identityProblem,
  MAX_COMPONENT_CAPABILITY_LENGTH,
  MAX_COMPONENT_TYPE_LENGTH,
  MAX_COMPONENT_VERSION,
  TAG_NAME_PATTERN,
} from "./identity.ts";
export {
  packageOwnsType,
  sourceLabel,
  sourceProblem,
  type ExtensionSource,
} from "./source.ts";
export {
  AUTHORING_SECTIONS,
  authoringUiOf,
  groupAuthoringFields,
  visibleAuthoringFields,
  type AuthoringField,
  type WidgetAuthoringSection,
  type WidgetAuthoringUi,
  type WidgetVisibleWhen,
} from "./authoring.ts";
