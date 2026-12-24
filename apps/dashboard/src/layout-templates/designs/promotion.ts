import { box, circle, text } from "../build";
import { rows } from "./boards";
import type { TemplateDesign, TemplateLayer } from "../types";

const ink = "#111111";
const lime = "#CDFB4A";
const role = (
  name: string,
  x: number,
  y: number,
  width: number,
  delay: number,
): TemplateLayer =>
  text(name, [x, y, width, 130], name, {
    font: "bricolage-grotesque",
    size: 64,
    weight: 600,
    color: lime,
    fill: ink,
    radius: 65,
    align: "center",
    valign: "center",
    enter: ["slide-left", delay],
  });

export const promotion: TemplateDesign[] = [
  {
    id: "half-off",
    category: "promotion",
    landscape: {
      background: "#F9331F",
      layers: [
        text("Headline", [90, 60, 1400, 780], "50%\noff", {
          font: "bowlby-one",
          size: 360,
          color: "#FFFFFF",
          leading: 1.04,
          enter: ["slide-right", 0],
        }),
        circle("Badge", [1350, 90, 470, 470], "#FFD60A", {
          enter: ["zoom", 400],
        }),
        text("Badge text", [1380, 180, 410, 290], "Ends\nSunday", {
          font: "bowlby-one",
          size: 92,
          color: "#B3170A",
          align: "center",
          valign: "center",
          leading: 1.1,
          rotate: 10,
          enter: ["zoom", 400],
        }),
        text(
          "Details",
          [100, 880, 1720, 110],
          "All winter coats, boots and scarves",
          {
            font: "archivo",
            size: 80,
            weight: 700,
            color: "#FFFFFF",
            enter: ["fade", 500],
          },
        ),
      ],
    },
    portrait: {
      background: "#F9331F",
      layers: [
        text("Headline", [70, 110, 960, 700], "50%\noff", {
          font: "bowlby-one",
          size: 320,
          color: "#FFFFFF",
          leading: 1.04,
          enter: ["slide-right", 0],
        }),
        circle("Badge", [400, 860, 610, 610], "#FFD60A", {
          enter: ["zoom", 400],
        }),
        text("Badge text", [440, 990, 530, 350], "Ends\nSunday", {
          font: "bowlby-one",
          size: 118,
          color: "#B3170A",
          align: "center",
          valign: "center",
          leading: 1.1,
          rotate: 10,
          enter: ["zoom", 400],
        }),
        text(
          "Details",
          [80, 1580, 920, 220],
          "All winter coats, boots and scarves",
          {
            font: "archivo",
            size: 84,
            weight: 700,
            color: "#FFFFFF",
            valign: "bottom",
            enter: ["fade", 500],
          },
        ),
      ],
    },
  },
  {
    id: "now-hiring",
    category: "promotion",
    landscape: {
      background: lime,
      layers: [
        text("Headline", [96, 100, 1200, 660], "We’re\nhiring", {
          font: "bricolage-grotesque",
          size: 340,
          weight: 800,
          color: ink,
          leading: 0.95,
          enter: ["slide-up", 0],
        }),
        role("Barista", 1390, 150, 420, 300),
        role("Shift lead", 1310, 320, 500, 420),
        role("Weekend baker", 1210, 490, 600, 540),
        text(
          "Details",
          [110, 860, 1700, 120],
          "Ask for an application at the counter.",
          {
            font: "bricolage-grotesque",
            size: 72,
            weight: 600,
            color: ink,
            enter: ["fade", 600],
          },
        ),
      ],
    },
    portrait: {
      background: lime,
      layers: [
        text("Headline", [66, 110, 980, 600], "We’re\nhiring", {
          font: "bricolage-grotesque",
          size: 300,
          weight: 800,
          color: ink,
          leading: 0.95,
          enter: ["slide-up", 0],
        }),
        role("Barista", 80, 860, 420, 300),
        role("Shift lead", 80, 1040, 500, 420),
        role("Weekend baker", 80, 1220, 600, 540),
        text(
          "Details",
          [80, 1600, 900, 220],
          "Ask for an application at the counter.",
          {
            font: "bricolage-grotesque",
            size: 76,
            weight: 600,
            color: ink,
            valign: "bottom",
            enter: ["fade", 600],
          },
        ),
      ],
    },
  },
  {
    id: "job-openings",
    category: "promotion",
    landscape: {
      background: "#FFFFFF",
      layers: [
        text("Headline", [110, 70, 1200, 190], "Open positions", {
          font: "rubik",
          size: 134,
          weight: 800,
          color: "#0A2A66",
          enter: ["slide-up", 0],
        }),
        ...rows(
          [110, 300, 1700],
          140,
          [
            {
              name: "Role",
              x: 0,
              width: 820,
              values: [
                "Bus driver",
                "Lunch server",
                "Classroom aide",
                "Evening custodian",
              ],
              font: "rubik",
              size: 62,
              weight: 700,
              color: "#0A2A66",
            },
            {
              name: "Hours",
              x: 840,
              width: 440,
              values: ["Part time", "Part time", "Full time", "Full time"],
              font: "rubik",
              size: 52,
              color: "#54657F",
            },
            {
              name: "Pay",
              x: 1280,
              width: 420,
              values: [
                "$24 an hour",
                "$17 an hour",
                "$19 an hour",
                "$20 an hour",
              ],
              font: "rubik",
              size: 52,
              weight: 600,
              color: "#0A2A66",
              align: "right",
            },
          ],
          { rule: "#D5DDEA" },
        ),
        box("Panel", [0, 900, 1920, 180], "#0A2A66", { fixed: true }),
        text(
          "Details",
          [110, 900, 1700, 180],
          "Apply in the main office or at northside.example/jobs",
          {
            font: "rubik",
            size: 58,
            weight: 600,
            color: "#FFFFFF",
            valign: "center",
          },
        ),
      ],
    },
  },
  {
    id: "food-drive",
    category: "promotion",
    landscape: {
      background: "#FFB627",
      layers: [
        text("Headline", [110, 90, 920, 540], "Food\ndrive", {
          font: "young-serif",
          size: 250,
          color: "#2C1A05",
          leading: 1,
          enter: ["slide-up", 0],
        }),
        text(
          "Details",
          [118, 740, 820, 240],
          "Leave donations in the bins\nby the front door\nuntil Friday, November 20.",
          {
            font: "figtree",
            size: 54,
            weight: 600,
            color: "#2C1A05",
            leading: 1.3,
            valign: "bottom",
            enter: ["fade", 400],
          },
        ),
        box("Panel", [1040, 0, 880, 1080], "#2F5D34", { fixed: true }),
        text("List title", [1130, 100, 700, 90], "Most needed", {
          font: "young-serif",
          size: 72,
          color: "#FFDD8F",
        }),
        ...rows(
          [1130, 230, 700],
          122,
          [
            {
              name: "Item",
              x: 0,
              width: 700,
              values: [
                "Canned vegetables",
                "Peanut butter",
                "Pasta and rice",
                "Cereal",
                "Canned tuna",
                "Baby food",
              ],
              font: "figtree",
              size: 60,
              weight: 600,
              color: "#FFFFFF",
            },
          ],
          { rule: "#4F7D53", delay: 300 },
        ),
      ],
    },
  },
];
