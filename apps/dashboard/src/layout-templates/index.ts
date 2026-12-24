import { celebration } from "./designs/celebration";
import { event } from "./designs/event";
import { information } from "./designs/information";
import { menu } from "./designs/menu";
import { notice } from "./designs/notice";
import { promotion } from "./designs/promotion";
import { welcome } from "./designs/welcome";
import type { TemplateDesign } from "./types";

/** The templates that come with Tilecast, in the order that Studio shows. */
export const layoutTemplates: readonly TemplateDesign[] = [
  ...welcome,
  ...menu,
  ...event,
  ...notice,
  ...celebration,
  ...promotion,
  ...information,
];
