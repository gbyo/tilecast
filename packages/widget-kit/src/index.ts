/**
 * @tilecast/widget-kit — the signage visual system for Widgets V2.
 *
 * It knows nothing about Player hosts, Studio, Electron, WPE, Android or
 * server APIs: only the Widget context from @tilecast/widget-sdk.
 * Primitives are added when a real Widget needs them (docs/widgets-v2.md).
 */
export { TilecastWidgetElement } from "./base.ts";
export {
  authorColors,
  boardArea,
  boardHeading,
  boardStyles,
  planTiles,
  type TilePlan,
} from "./board.ts";
export {
  addDays,
  dayKeyToUtc,
  firstWeekday,
  minutesOfDay,
  startOfWeek,
  utcToDayKey,
  weekdayOf,
  zonedMidnight,
} from "./calendar-days.ts";
export { cssProps, type CssProps } from "./css-props.ts";
export {
  ClockController,
  type ClockControllerOptions,
  type ClockGranularity,
} from "./controllers/clock.ts";
export { FitController, type FitControllerOptions } from "./controllers/fit.ts";
export { GeometryController, type WidgetSize } from "./controllers/geometry.ts";
export {
  parseFontId,
  withLibraryFont,
  type LibraryFontData,
} from "./library-font.ts";
export {
  MOTION_CURVES,
  MOTION_DURATIONS,
  MOTION_EASING,
  MotionController,
  type MotionOptions,
} from "./controllers/motion.ts";
export {
  VisitorController,
  type VisitorControllerOptions,
  type VisitorView,
} from "./controllers/visitor.ts";
export {
  foldText,
  searchFilter,
  searchText,
  type SearchText,
} from "./search.ts";
export { nearestInDirection, type FocusDirection } from "./focus.ts";
export {
  boundText,
  formatDate,
  formatDateRange,
  formatDisplayNumber,
  formatHour,
  formatNumber,
  formatTime,
  formatWidgetValue,
  toFiniteNumber,
  type DisplayValueOptions,
  type NumericDisplayOptions,
  type NumericDisplayStyle,
  localDayDifference,
  localDayKey,
  relativeDayLabel,
  timeParts,
  zoneAbbreviation,
  zoneCity,
  type DateStyle,
  type HourCycle,
  type NumberOptions,
  type TimeParts,
} from "./format.ts";
export {
  MAX_PRICE_LIST_PHOTOS,
  planPriceList,
  priceList,
  priceListAccent,
  priceListStyles,
  type PriceList,
  type PriceListItem,
  type PriceListPhoto,
  type PriceListPlan,
  type PriceListSection,
} from "./price-list.ts";
export { PriceListVisit, type PriceListBrowse } from "./price-list-visit.ts";
export {
  AGENDA_FIELD_ROLES,
  FEED_FIELD_ROLES,
  fieldForRole,
  MENU_FIELD_ROLES,
  STATUS_FIELD_ROLES,
  suggestFieldMapping,
  type FieldSlot,
  type MappableField,
  type SemanticFieldRole,
} from "./roles.ts";
export {
  badge,
  emptyState,
  statusStyles,
  unavailableState,
  type Tone,
} from "./templates.ts";
export {
  BUNDLED_FONT_STACK,
  displayTokens,
  hostStyles,
  interactionStyles,
  mixColors,
  surfaceStyles,
  themeProperties,
  withAlpha,
} from "./tokens.ts";
export {
  MAX_CONFIG_FIELD_LENGTH,
  fieldRef,
  fieldsByKey,
  firstObjectValues,
  optionalBoolean,
  optionalFinite,
  pickDataset,
} from "./widget-data.ts";
