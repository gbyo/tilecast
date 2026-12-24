import { box, circle, text } from "../build";
import type { TemplateDesign, TemplateLayer } from "../types";

const cocoa = "#4A1A0C";
const pine = "#16382D";
const cream = "#F3EDE2";

const step = (
  number: number,
  x: number,
  y: number,
  width: number,
  content: string,
): TemplateLayer[] => [
  circle(`Step ${number} circle`, [x, y, 120, 120], pine, {
    enter: ["fade", 300 + number * 200],
  }),
  text(`Step ${number} number`, [x, y, 120, 120], String(number), {
    font: "instrument-serif",
    size: 76,
    color: cream,
    align: "center",
    valign: "center",
    enter: ["fade", 300 + number * 200],
  }),
  text(`Step ${number}`, [x + 160, y - 10, width, 140], content, {
    font: "instrument-sans",
    size: 52,
    weight: 600,
    color: pine,
    valign: "center",
    leading: 1.15,
    enter: ["slide-left", 300 + number * 200],
  }),
];

const wifiCard = (
  rect: [number, number, number, number],
  label: string,
  value: string,
  delay: number,
): TemplateLayer[] => {
  const [x, y, width, height] = rect;
  return [
    box(`${label} card`, rect, "#FFFFFF", {
      radius: 44,
      enter: ["slide-up", delay],
    }),
    text(`${label} label`, [x + 60, y + 52, width - 120, 60], label, {
      font: "outfit",
      size: 44,
      weight: 600,
      color: "#8A6A00",
      enter: ["slide-up", delay],
    }),
    text(label, [x + 60, y + 120, width - 120, height - 170], value, {
      font: "outfit",
      size: 80,
      weight: 700,
      color: "#17140A",
      valign: "center",
      enter: ["slide-up", delay],
    }),
  ];
};

export const welcome: TemplateDesign[] = [
  {
    id: "good-morning",
    category: "welcome",
    landscape: {
      background: "#FFE9CC",
      gradient: { type: "linear", color: "#FFAE7D", angle: 160 },
      layers: [
        circle("Sun", [980, 400, 1240, 1240], "#FF6A3D", {
          to: { type: "linear", color: "#FFD07A", angle: 180 },
          rotate: 180,
          fixed: true,
          enter: ["slide-up", 0],
        }),
        text("Place", [140, 120, 1000, 70], "Northside Library", {
          font: "dm-sans",
          size: 48,
          weight: 600,
          color: "#8A3415",
          enter: ["fade", 300],
        }),
        text("Headline", [130, 210, 1300, 620], "Good\nmorning", {
          font: "fraunces",
          size: 270,
          weight: 600,
          color: cocoa,
          leading: 1,
          enter: ["slide-up", 200],
        }),
        text("Details", [140, 850, 900, 130], "Open today until 8 pm", {
          font: "dm-sans",
          size: 60,
          weight: 500,
          color: cocoa,
          enter: ["fade", 600],
        }),
      ],
    },
    portrait: {
      background: "#FFE9CC",
      gradient: { type: "linear", color: "#FFAE7D", angle: 170 },
      layers: [
        circle("Sun", [90, 1130, 1400, 1400], "#FF6A3D", {
          to: { type: "linear", color: "#FFD07A", angle: 180 },
          rotate: 180,
          fixed: true,
          enter: ["slide-up", 0],
        }),
        text("Place", [90, 130, 900, 70], "Northside Library", {
          font: "dm-sans",
          size: 48,
          weight: 600,
          color: "#8A3415",
          enter: ["fade", 300],
        }),
        text("Headline", [80, 250, 960, 500], "Good\nmorning", {
          font: "fraunces",
          size: 208,
          weight: 600,
          color: cocoa,
          leading: 1,
          enter: ["slide-up", 200],
        }),
        text("Details", [90, 790, 900, 90], "Open today until 8 pm", {
          font: "dm-sans",
          size: 60,
          weight: 500,
          color: cocoa,
          enter: ["fade", 600],
        }),
      ],
    },
  },
  {
    id: "visitor-check-in",
    category: "welcome",
    landscape: {
      background: cream,
      layers: [
        box("Panel", [0, 0, 960, 1080], pine, { fixed: true }),
        text("Place", [100, 100, 760, 60], "Front desk", {
          font: "instrument-sans",
          size: 44,
          weight: 600,
          color: "#9DC4B0",
        }),
        text("Headline", [96, 330, 820, 660], "Visitors,\nplease\ncheck in", {
          font: "instrument-serif",
          size: 214,
          color: cream,
          leading: 1,
          valign: "bottom",
          enter: ["slide-up", 0],
        }),
        ...step(1, 1080, 200, 640, "Sign in at the front desk"),
        ...step(2, 1080, 480, 640, "Take a visitor badge"),
        ...step(3, 1080, 760, 640, "Wait here for your host"),
      ],
    },
    portrait: {
      background: cream,
      layers: [
        box("Panel", [0, 0, 1080, 960], pine, { fixed: true }),
        text("Place", [90, 100, 760, 60], "Front desk", {
          font: "instrument-sans",
          size: 44,
          weight: 600,
          color: "#9DC4B0",
        }),
        text("Headline", [86, 210, 920, 670], "Visitors,\nplease\ncheck in", {
          font: "instrument-serif",
          size: 218,
          color: cream,
          leading: 1,
          valign: "bottom",
          enter: ["slide-up", 0],
        }),
        ...step(1, 90, 1080, 740, "Sign in at the front desk"),
        ...step(2, 90, 1340, 740, "Take a visitor badge"),
        ...step(3, 90, 1600, 740, "Wait here for your host"),
      ],
    },
  },
  {
    id: "guest-wifi",
    category: "welcome",
    landscape: {
      background: "#FFD43B",
      layers: [
        text("Headline", [110, 110, 820, 680], "Free\nWi-Fi", {
          font: "outfit",
          size: 300,
          weight: 800,
          color: "#17140A",
          leading: 0.98,
          enter: ["slide-up", 0],
        }),
        text(
          "Details",
          [118, 860, 780, 130],
          "Need a hand? Ask anyone\nat the front desk.",
          {
            font: "outfit",
            size: 48,
            weight: 500,
            color: "#4D3E00",
            leading: 1.25,
            enter: ["fade", 500],
          },
        ),
        ...wifiCard([980, 130, 820, 390], "Network", "Northside-Guest", 200),
        ...wifiCard([980, 560, 820, 390], "Password", "welcome2day", 350),
      ],
    },
  },
];
