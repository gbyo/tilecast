/** Parts that several of the everyday boards share. */
import { box, circle, line, text } from "../build";
import type { TemplateFont } from "../fonts";
import type { TemplateLayer } from "../types";

interface Column {
  name: string;
  /** From the left edge of the rows. */
  x: number;
  width: number;
  /** One value for each row. */
  values: readonly string[];
  font: TemplateFont;
  size: number;
  color: string;
  weight?: 400 | 500 | 600 | 700 | 800;
  align?: "left" | "center" | "right";
}

/**
 * Rows of information, with a rule between them. Each cell is a text of its
 * own, so a long one shrinks without moving the rows apart.
 */
export function rows(
  [x, y, width]: [number, number, number],
  rowHeight: number,
  columns: Column[],
  look: { rule?: string; delay?: number } = {},
): TemplateLayer[] {
  return columns[0]!.values.flatMap((_, index) => {
    const top = y + rowHeight * index;
    const enter: ["fade", number] = ["fade", (look.delay ?? 200) + index * 80];
    return [
      ...(look.rule && index > 0
        ? [
            line(`Rule ${index}`, [x, top - 4, width, 8], look.rule, 3, {
              fixed: true,
            }),
          ]
        : []),
      ...columns.map((column) =>
        text(
          `${column.name} ${index + 1}`,
          [x + column.x, top + 4, column.width, rowHeight - 8],
          column.values[index]!,
          {
            font: column.font,
            size: column.size,
            weight: column.weight ?? 500,
            color: column.color,
            align: column.align ?? "left",
            valign: "center",
            leading: 1.15,
            enter,
          },
        ),
      ),
    ];
  });
}

/** An arrow made of three bars. 0 points right, 90 points down. */
export function arrow(
  name: string,
  x: number,
  y: number,
  size: number,
  angle: 0 | 90 | 180 | 270,
  color: string,
): TemplateLayer[] {
  const thick = size * 0.17;
  const turn = (angle * Math.PI) / 180;
  const bar = (
    part: string,
    dx: number,
    dy: number,
    length: number,
    rotate: number,
  ) => {
    const cx = x + size / 2 + dx * Math.cos(turn) - dy * Math.sin(turn);
    const cy = y + size / 2 + dx * Math.sin(turn) + dy * Math.cos(turn);
    const total = angle + rotate;
    return box(
      `${name} ${part}`,
      [cx - length / 2, cy - thick / 2, length, thick],
      color,
      { rotate: total > 180 ? total - 360 : total },
    );
  };
  const head = size * 0.58;
  const reach = (head / 2 - thick / 2) * Math.SQRT1_2;
  return [
    bar("shaft", 0, 0, size * 0.92, 0),
    bar("upper", size * 0.42 - reach, -reach, head, 45),
    bar("lower", size * 0.42 - reach, reach, head, -45),
  ];
}

/** Water along the bottom of the page, from a row of overlapping circles. */
export function waves(
  [x, y, width]: [number, number, number],
  bottom: number,
): TemplateLayer[] {
  const count = Math.round(width / 160);
  const step = width / count;
  const size = step * 1.25;
  return [
    ...Array.from({ length: count }, (_, index) =>
      circle(
        `Wave ${index + 1}`,
        [x + step * (index + 0.5) - size / 2, y, size, size],
        "#0085C7",
        // Turned, so the outer waves can reach past the edge of the page.
        { rotate: 90, fixed: true },
      ),
    ),
    box(
      "Water",
      [x, y + size * 0.45, width, bottom - y - size * 0.45],
      "#0085C7",
      { fixed: true },
    ),
  ];
}
