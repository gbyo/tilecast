import {
  aspectLabel,
  formatArea,
  formatLength,
  formatNumber,
  formatPixels,
  pixelBlendDistanceMm,
  screenFields,
  screenGeometry,
  type Tool,
} from "./model.ts";

export const screenSize: Tool = {
  id: "screen-size",
  title: "screen size calculator",
  groups: [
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
    const { widthMm, heightMm, pixelsWide, pixelsHigh } = screen;
    const portrait = pixelsHigh > pixelsWide;
    return {
      headline: [
        { label: "Picture width", value: formatLength(widthMm) },
        { label: "Picture height", value: formatLength(heightMm) },
        {
          label: "Pixel density",
          value: `${formatNumber(screen.pixelsPerInch)} PPI`,
          detail: `${formatNumber(screen.pixelPitchMm, 3)} mm pixel pitch`,
        },
      ],
      sections: [
        {
          title: "Size",
          metrics: [
            {
              label: "Diagonal",
              value: formatLength(screen.diagonalIn * 25.4),
            },
            { label: "Picture area", value: formatArea(widthMm * heightMm) },
            {
              label: "Aspect ratio",
              value: aspectLabel(pixelsWide, pixelsHigh),
            },
          ],
        },
        {
          title: "Content",
          metrics: [
            {
              label: "Design canvas",
              value: formatPixels(pixelsWide, pixelsHigh),
              detail: portrait
                ? "Make portrait content at this size. The display itself may still report a landscape resolution."
                : "Make full-screen images and video at this size.",
            },
            {
              label: "Pixels stop being visible at",
              value: formatLength(pixelBlendDistanceMm(screen.pixelPitchMm)),
              detail:
                "For a viewer with typical vision. Closer than this, edges and small text can look jagged.",
            },
          ],
        },
      ],
      notes: [
        {
          tone: "info",
          text: "These are picture dimensions from the advertised diagonal. The visible area is often a little smaller, and the bezel and stand add to the outside size. Use the manufacturer's specification sheet before you build a frame or a recess.",
        },
      ],
      figure: {
        kind: "panels",
        columns: 1,
        rows: 1,
        panelWidth: widthMm,
        panelHeight: heightMm,
        gap: 0,
        widthLabel: formatLength(widthMm),
        heightLabel: formatLength(heightMm),
        description: `A ${formatNumber(screen.diagonalIn, 1)}-inch ${portrait ? "portrait" : "landscape"} screen, ${formatLength(widthMm)} wide and ${formatLength(heightMm)} high.`,
      },
    };
  },
};
