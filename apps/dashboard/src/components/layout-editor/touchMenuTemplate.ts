import { api } from "../../api/client";
import type {
  LayoutDocument,
  LayoutPlacement,
  LayoutPrimitive,
} from "../../api/types";
import { newUuid } from "../../lib/uuid";

/** The Server accepts a Layout name of up to 180 bytes. */
const NAME_LIMIT = 180;

export type TouchMenuCopy = {
  heading: string;
  /** The name of each card, which is also the title of the page it opens. */
  cards: string[];
  pageBody: string;
  pageName: (card: string) => string;
};

type TouchMenuPage = {
  /** The ID that each attempt gives to the new Layout. */
  id: string;
  cardId: string;
  title: string;
  name: string;
  /** The Layout, once it is complete. */
  layoutId?: string;
};

export type TouchMenu = {
  document: LayoutDocument;
  placementIds: string[];
  pages: TouchMenuPage[];
  pageBody: string;
};

/** A text in the style that generated pages share. */
export function textPlacement(
  name: string,
  box: { x: number; y: number; width: number; height: number },
  layer: number,
  primitive: Partial<LayoutPrimitive> & { fontSize: number },
): LayoutPlacement {
  return {
    id: newUuid(),
    type: "primitive",
    name: name.slice(0, 100),
    ...box,
    layer,
    opacity: 1,
    visible: true,
    locked: false,
    primitive: {
      kind: "text",
      fontFamily: "Inter",
      fontWeight: 700,
      textAlign: "left",
      verticalAlign: "center",
      color: "#F5F7FA",
      backgroundColor: "#00000000",
      lineHeight: 1.15,
      maximumLines: 2,
      overflow: "ellipsis",
      ...primitive,
    },
  };
}

/** The first page: a heading and one card for each page that it opens. */
export function buildTouchMenu(
  draft: LayoutDocument,
  copy: TouchMenuCopy,
): TouchMenu {
  const document = structuredClone(draft);
  const { width, height } = document.canvas;
  const unit = Math.min(width, height) / 1080;
  const margin = 96 * unit;
  const gap = 40 * unit;
  const top = 340 * unit;
  const count = copy.cards.length;
  const portrait = height > width;
  const cardWidth = portrait
    ? width - 2 * margin
    : (width - 2 * margin - gap * (count - 1)) / count;
  const cardHeight = portrait
    ? (height - top - margin - gap * (count - 1)) / count
    : height - top - margin;
  const heading = textPlacement(
    copy.heading,
    { x: margin, y: margin, width: width - 2 * margin, height: 180 * unit },
    1,
    { text: copy.heading, fontSize: 104 * unit },
  );
  const cards = copy.cards.map((title, index) =>
    textPlacement(
      title,
      {
        x: portrait ? margin : margin + index * (cardWidth + gap),
        y: portrait ? top + index * (cardHeight + gap) : top,
        width: cardWidth,
        height: cardHeight,
      },
      index + 2,
      {
        text: title,
        fontSize: 60 * unit,
        textAlign: "center",
        color: "#FFFFFF",
        backgroundColor: "#1F5FCC",
        cornerRadius: 32 * unit,
        padding: 32 * unit,
      },
    ),
  );
  document.placements.push(heading, ...cards);
  return {
    document,
    placementIds: [heading.id, ...cards.map((card) => card.id)],
    pages: cards.map((card, index) => ({
      id: newUuid(),
      cardId: card.id,
      title: copy.cards[index]!,
      name: fitName(copy.pageName(copy.cards[index]!)),
    })),
    pageBody: copy.pageBody,
  };
}

export function fitName(name: string) {
  const encoder = new TextEncoder();
  let result = name.trim();
  while (encoder.encode(result).length > NAME_LIMIT)
    result = [...result].slice(0, -1).join("").trimEnd();
  return result;
}

function pageDocument(
  draft: LayoutDocument,
  canvas: LayoutDocument["canvas"],
  title: string,
  body: string,
): LayoutDocument {
  const { width, height } = canvas;
  const unit = Math.min(width, height) / 1080;
  const margin = 96 * unit;
  // The Player draws Back and Home in the bottom left corner of a page that
  // has no buttons of its own, so the text ends above them.
  return {
    ...draft,
    canvas,
    placements: [
      textPlacement(
        title,
        { x: margin, y: margin, width: width - 2 * margin, height: 180 * unit },
        1,
        { text: title, fontSize: 104 * unit },
      ),
      textPlacement(
        body,
        {
          x: margin,
          y: 340 * unit,
          width: width - 2 * margin,
          height: height - 600 * unit,
        },
        2,
        {
          text: body,
          fontSize: 48 * unit,
          fontWeight: 400,
          verticalAlign: "top",
          lineHeight: 1.4,
          maximumLines: 12,
        },
      ),
    ],
  };
}

/**
 * Creates the pages of a menu and links each card to its page. Each page keeps
 * its ID, so a retry continues where the last attempt stopped, also when the
 * answer of the Server was lost.
 */
export async function createTouchMenuPages(
  menu: TouchMenu,
  csrf: string,
): Promise<LayoutDocument> {
  // All of them finish before an error is reported, so a retry never runs
  // beside a request of the last attempt.
  const results = await Promise.allSettled(
    menu.pages.map((page) => createPage(menu, page, csrf)),
  );
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
  return {
    ...menu.document,
    placements: menu.document.placements.map((placement) => {
      const page = menu.pages.find((item) => item.cardId === placement.id);
      return page?.layoutId
        ? {
            ...placement,
            interaction: {
              label: page.title,
              on: {
                activate: { action: "open_layout", layoutId: page.layoutId },
              },
            },
          }
        : placement;
    }),
  };
}

async function createPage(menu: TouchMenu, page: TouchMenuPage, csrf: string) {
  if (page.layoutId) return;
  const { canvas } = menu.document;
  const layout = await api.createLayout(
    {
      id: page.id,
      name: page.name,
      description: "",
      orientation: canvas.orientation,
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
    },
    csrf,
  );
  // The Server can have saved the page although its answer was lost.
  if (layout.draft.placements.length === 0)
    await api.saveLayoutDraft(
      layout.id,
      layout.draftRevision,
      pageDocument(layout.draft, canvas, page.title, menu.pageBody),
      csrf,
    );
  page.layoutId = layout.id;
}
