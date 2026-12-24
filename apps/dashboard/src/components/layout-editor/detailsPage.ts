import type {
  DataSource,
  LayoutDocument,
  LayoutPlacement,
} from "../../api/types";
import { nameField, type RecordField } from "./sourceRecords";
import { textPlacement } from "./touchMenuTemplate";

/** Values that tell a visitor nothing as text. */
const NOT_TEXT = new Set(["asset", "url", "boolean"]);
/** Fields that sort or retire an item. */
const HOUSEKEEPING = new Set(["priority", "expiresAt"]);
const LONG_TEXT = /desc|summary|body|content|details|notes|bio/i;
const MAX_ROWS = 5;

/**
 * A details page for the items of a source: the name of the item, a row for
 * each other field, and its long text. Every text stays editable.
 */
export function detailsPageDocument(
  draft: LayoutDocument,
  canvas: LayoutDocument["canvas"],
  dataSourceId: string,
  fields: readonly RecordField[],
): LayoutDocument {
  const { width, height } = canvas;
  const unit = Math.min(width, height) / 1080;
  const margin = 96 * unit;
  const shown = fields.filter(
    ({ key, type }) => !NOT_TEXT.has(type) && !HOUSEKEEPING.has(key),
  );
  const title = nameField(shown);
  const others = shown.filter((field) => field !== title);
  const long = others.find(
    (field) => field.type === "text" && LONG_TEXT.test(field.key),
  );
  const rows = others.filter((field) => field !== long).slice(0, MAX_ROWS);
  const placements: LayoutPlacement[] = [];
  const add = (
    field: RecordField,
    top: number,
    box: number,
    style: Parameters<typeof textPlacement>[3],
    prefix = "",
  ) =>
    placements.push(
      textPlacement(
        field.label,
        { x: margin, y: top, width: width - 2 * margin, height: box },
        placements.length + 1,
        {
          ...style,
          binding: {
            dataSourceId,
            field: field.key,
            record: "selected",
            hideWhenEmpty: true,
            format: "text",
            ...(prefix ? { prefix } : {}),
          },
        },
      ),
    );
  if (title) add(title, margin, 180 * unit, { fontSize: 104 * unit });
  let top = 320 * unit;
  for (const field of rows) {
    add(
      field,
      top,
      72 * unit,
      { fontSize: 44 * unit, fontWeight: 500, maximumLines: 1 },
      `${field.label}: `,
    );
    top += 80 * unit;
  }
  // The Player draws Back and Home in the bottom left corner, so the text
  // ends above them.
  if (long)
    add(long, top + 24 * unit, height - top - 284 * unit, {
      fontSize: 44 * unit,
      fontWeight: 400,
      verticalAlign: "top",
      lineHeight: 1.4,
      maximumLines: 12,
    });
  return {
    ...draft,
    canvas,
    interaction: { record: { dataSourceId } },
    placements,
  };
}

/**
 * Changes the source of a details page, or makes the Layout an ordinary one.
 * The items that show the selected item follow, because the Server refuses
 * them on another page.
 */
export function setDetailsSource(draft: LayoutDocument, source?: DataSource) {
  // The picker also reports the source that is already there.
  if (draft.interaction?.record?.dataSourceId === source?.id) return;
  const session = { ...draft.interaction };
  delete session.record;
  if (source)
    draft.interaction = { ...session, record: { dataSourceId: source.id } };
  else if (Object.keys(session).length) draft.interaction = session;
  else delete draft.interaction;
  for (const placement of draft.placements) {
    // The new source can be one that the Widget does not use.
    delete placement.record;
    const binding = placement.primitive?.binding;
    if (binding?.record !== "selected") continue;
    if (source) binding.dataSourceId = source.id;
    else {
      delete placement.primitive!.binding;
      placement.primitive!.text = placement.name;
    }
  }
}
