import {
  formatLength,
  formatNumber,
  num,
  pixelBlendDistanceMm,
  screenFields,
  screenGeometry,
  type Note,
  type Tool,
} from "./model.ts";

/**
 * Text sizes by role, as the visual angle of a capital letter at the
 * farthest viewer. 30 arcminutes is the sign-industry rule of about 1 inch
 * of letter height for every 10 feet of distance.
 */
export const TEXT_ROLES = [
  { id: "heading", label: "Headings", arcminutes: 60 },
  { id: "body", label: "Body text", arcminutes: 30 },
  { id: "small", label: "Smallest text", arcminutes: 20 },
] as const;

/** Capital height as a share of the font size, typical of sans-serif fonts. */
export const CAP_HEIGHT_RATIO = 0.7;
/** Line spacing used to count lines. */
export const LINE_HEIGHT = 1.25;
/** Average character width as a share of the font size. */
export const CHARACTER_WIDTH = 0.5;
/** Content area after a 5% margin on each side. */
export const SAFE_AREA = 0.9;

export const capHeightMm = (distanceMm: number, arcminutes: number) =>
  2 * distanceMm * Math.tan((arcminutes / 60 / 2) * (Math.PI / 180));

export const fontSize: Tool = {
  id: "font-size",
  title: "viewing distance and font size calculator",
  groups: [
    {
      title: "Viewer",
      fields: [
        {
          kind: "number",
          id: "distance",
          label: "Farthest viewing distance",
          help: "Where the farthest person who needs to read the screen stands or sits.",
          default: 5,
          min: 0.3,
          max: 300,
          step: 0.1,
        },
        {
          kind: "choice",
          id: "distanceUnit",
          label: "Distance unit",
          default: "m",
          options: [
            { value: "m", label: "Meters" },
            { value: "ft", label: "Feet" },
          ],
          display: "radio",
        },
      ],
    },
    {
      title: "Screen",
      fields: screenFields({
        diagonalLabel: "Screen size",
        diagonalDefault: 55,
      }),
    },
  ],
  calculate(values) {
    const screen = screenGeometry(values);
    const distance = num(values, "distance");
    const distanceMm = distance * (values.distanceUnit === "ft" ? 304.8 : 1000);
    const canvas = `${formatNumber(screen.pixelsWide)} × ${formatNumber(screen.pixelsHigh)} canvas`;

    const roles = TEXT_ROLES.map((role) => {
      const capMm = capHeightMm(distanceMm, role.arcminutes);
      const capPx = capMm / screen.pixelPitchMm;
      return { ...role, capMm, capPx, fontPx: capPx / CAP_HEIGHT_RATIO };
    });
    const body = roles.find((role) => role.id === "body")!;
    const lines = Math.floor(
      (screen.pixelsHigh * SAFE_AREA) / (body.fontPx * LINE_HEIGHT),
    );
    const characters = Math.floor(
      (screen.pixelsWide * SAFE_AREA) / (body.fontPx * CHARACTER_WIDTH),
    );
    const blendMm = pixelBlendDistanceMm(screen.pixelPitchMm);
    // How far away body text stays readable when five lines fill the screen.
    const fiveLineFontPx = (screen.pixelsHigh * SAFE_AREA) / (5 * LINE_HEIGHT);
    const fiveLineCapMm =
      fiveLineFontPx * CAP_HEIGHT_RATIO * screen.pixelPitchMm;
    const fiveLineDistanceMm =
      fiveLineCapMm /
      (2 * Math.tan((body.arcminutes / 60 / 2) * (Math.PI / 180)));

    const notes: Note[] = [];
    if (lines < 3) {
      notes.push({
        tone: "warning",
        text: `Body text readable from ${formatNumber(distance, 1)} ${values.distanceUnit === "ft" ? "ft" : "m"} fits only ${lines === 1 ? "1 line" : `${Math.max(lines, 0)} lines`} on this screen. Use a larger screen, move the viewing area closer, or show one short message at a time.`,
      });
    } else if (lines < 6) {
      notes.push({
        tone: "info",
        text: `About ${lines} lines of body text fit. Keep each item to a headline and one or two short lines.`,
      });
    }
    if (distanceMm < blendMm) {
      notes.push({
        tone: "info",
        text: `Viewers closer than ${formatLength(blendMm)} can see individual pixels on this screen. A higher resolution keeps small text sharp at that distance.`,
      });
    }
    notes.push({
      tone: "info",
      text: "These sizes assume typical vision and a quick read. People with low vision need larger text, and essential information such as directions or emergency notices should be larger still. Check the accessibility rules that apply where you are.",
    });

    return {
      headline: [
        {
          label: "Body text",
          value: `${formatNumber(body.fontPx)} px`,
          detail: `Font size on a ${canvas}`,
        },
        {
          label: "Body text fits",
          value: `${formatNumber(Math.max(lines, 0))} lines`,
          detail: `About ${formatNumber(Math.max(characters, 0))} characters per line`,
        },
        {
          label: "Headings",
          value: `${formatNumber(roles[0].fontPx)} px`,
        },
      ],
      sections: [
        {
          title: "Minimum text sizes",
          table: {
            caption: `Font sizes in pixels on a ${canvas}, and the height of a capital letter on the screen.`,
            columns: ["Text", "Font size", "Capital height"],
            rows: roles.map((role) => [
              role.label,
              `${formatNumber(role.fontPx)} px`,
              formatLength(role.capMm),
            ]),
          },
        },
        {
          title: "This screen",
          metrics: [
            {
              label: "Farthest distance for five lines of body text",
              value: formatLength(fiveLineDistanceMm),
            },
            {
              label: "Pixels stop being visible at",
              value: formatLength(blendMm),
            },
          ],
        },
      ],
      notes,
      figure: {
        kind: "text",
        width: screen.widthMm,
        height: screen.heightMm,
        samples: roles.map((role) => ({
          label: role.label,
          size: role.fontPx / screen.pixelsHigh,
        })),
        description: `A preview of heading, body, and smallest text at their minimum sizes on a ${formatNumber(screen.diagonalIn, 1)}-inch screen.`,
      },
    };
  },
};
