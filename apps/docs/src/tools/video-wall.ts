import {
  aspectLabel,
  formatArea,
  formatLength,
  formatNumber,
  formatPixels,
  formatSize,
  num,
  screenFields,
  screenGeometry,
  type Note,
  type Tool,
} from "./model.ts";

export const videoWall: Tool = {
  id: "video-wall",
  title: "video wall calculator",
  groups: [
    {
      title: "Wall",
      fields: [
        {
          kind: "number",
          id: "columns",
          label: "Panels across",
          default: 2,
          min: 1,
          max: 16,
          step: 1,
          integer: true,
        },
        {
          kind: "number",
          id: "rows",
          label: "Panels down",
          default: 2,
          min: 1,
          max: 16,
          step: 1,
          integer: true,
        },
      ],
    },
    {
      title: "Each panel",
      fields: [
        ...screenFields({
          diagonalLabel: "Panel size",
          diagonalDefault: 55,
          orientationLabel: "Panel orientation",
        }),
        {
          kind: "number",
          id: "gap",
          label: "Gap between pictures",
          help: "From the edge of one panel's picture to the edge of the next: both bezels plus any mounting gap. Video wall panels are often 0.9 to 3.5 mm. Ordinary TVs are usually much wider.",
          unit: "mm",
          default: 3.5,
          min: 0,
          max: 200,
          step: 0.1,
        },
        {
          kind: "choice",
          id: "compensation",
          label: "Bezel compensation",
          help: "With compensation, the canvas includes the area behind each gap, so straight lines stay straight across panels. That part of the content is not shown.",
          default: "on",
          options: [
            { value: "on", label: "On" },
            { value: "off", label: "Off" },
          ],
          display: "radio",
        },
      ],
    },
  ],
  calculate(values) {
    const columns = num(values, "columns");
    const rows = num(values, "rows");
    const gapMm = num(values, "gap");
    const compensated = values.compensation === "on";
    const panel = screenGeometry(values);
    const gapPx = compensated ? Math.round(gapMm / panel.pixelPitchMm) : 0;
    const canvasWide = columns * panel.pixelsWide + (columns - 1) * gapPx;
    const canvasHigh = rows * panel.pixelsHigh + (rows - 1) * gapPx;
    const wallWidthMm = columns * panel.widthMm + (columns - 1) * gapMm;
    const wallHeightMm = rows * panel.heightMm + (rows - 1) * gapMm;
    const panels = columns * rows;
    const shownPixels = panels * panel.pixelsWide * panel.pixelsHigh;
    const seams = columns - 1 + rows - 1;

    const notes: Note[] = [
      {
        tone: "info",
        text: "The picture span excludes outer bezels and enclosures. Use the manufacturer’s outside dimensions and mounting clearances to check whether the wall fits.",
      },
    ];
    if (canvasWide > 4096 || canvasHigh > 4096) {
      notes.push({
        tone: "warning",
        text: "One video file at this canvas size is larger than most players can decode. Give each panel its own player and its own part of the content, for example with a Tilecast Span wall, or use a video wall controller.",
      });
    }
    if (compensated && seams > 0 && gapPx > 0) {
      notes.push({
        tone: "info",
        text: `Bezel compensation hides ${formatNumber(gapPx)} px of content behind each gap. Keep text, faces and logos away from the seams.`,
      });
    }
    if (seams > 0 && gapMm >= 10) {
      notes.push({
        tone: "info",
        text: "With gaps this wide, each panel reads best as its own zone. Use the panels for separate content or large images, not text that crosses a seam.",
      });
    }

    return {
      headline: [
        {
          label: "Content canvas",
          value: formatPixels(canvasWide, canvasHigh),
          detail:
            compensated && seams > 0
              ? "Including the area behind the gaps"
              : undefined,
        },
        { label: "Picture span width", value: formatLength(wallWidthMm) },
        { label: "Picture span height", value: formatLength(wallHeightMm) },
      ],
      sections: [
        {
          title: "Wall",
          metrics: [
            {
              label: "Panels",
              value: `${formatNumber(panels)} (${columns} × ${rows})`,
            },
            {
              label: "Picture span diagonal",
              value: formatLength(Math.hypot(wallWidthMm, wallHeightMm)),
            },
            {
              label: "Aspect ratio",
              value: aspectLabel(canvasWide, canvasHigh),
            },
            {
              label: "Picture area",
              value: formatArea(panels * panel.widthMm * panel.heightMm),
            },
            {
              label: "Pixels shown",
              value: `${formatNumber(shownPixels / 1_000_000, 1)} megapixels`,
              detail: `${formatPixels(columns * panel.pixelsWide, rows * panel.pixelsHigh)} without bezel compensation`,
            },
          ],
        },
        {
          title: "Each panel",
          metrics: [
            {
              label: "Resolution",
              value: formatPixels(panel.pixelsWide, panel.pixelsHigh),
            },
            {
              label: "Picture size",
              value: formatSize(panel.widthMm, panel.heightMm),
            },
            {
              label: "Pixel pitch",
              value: `${formatNumber(panel.pixelPitchMm, 3)} mm`,
            },
          ],
        },
      ],
      notes,
      figure: {
        kind: "panels",
        columns,
        rows,
        panelWidth: panel.widthMm,
        panelHeight: panel.heightMm,
        gap: gapMm,
        widthLabel: formatLength(wallWidthMm),
        heightLabel: formatLength(wallHeightMm),
        description: `The picture span of ${columns} by ${rows} panels, ${formatLength(wallWidthMm)} wide and ${formatLength(wallHeightMm)} high.`,
      },
    };
  },
};
