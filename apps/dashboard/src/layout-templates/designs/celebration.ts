import { box, circle, line, text } from "../build";
import type { TemplateDesign } from "../types";

const confetti = [
  [90, 110, 40],
  [330, 60, -25],
  [210, 250, 70],
  [1180, 70, 15],
  [1420, 150, -50],
  [1690, 70, 30],
  [1800, 330, 80],
  [60, 430, -15],
  [130, 760, 60],
  [270, 960, 20],
  [1640, 610, -35],
  [1790, 900, 10],
  [1560, 980, 65],
  [900, 40, -70],
] as const;
const confettiColors = ["#FFE156", "#4DE0D0", "#FFFFFF", "#3A4CFF"];

const donors = [
  "The Alvarez family\nBeacon Hardware\nGrace Chen\nRosa Diaz",
  "Eastside Dental\nJames Okafor\nThe Patel family\nNora Quinn",
  "River City Bank\nSam and Lee Tran\nVictor Webb\nFriends of the Library",
];

export const celebration: TemplateDesign[] = [
  {
    id: "happy-birthday",
    category: "celebration",
    landscape: {
      background: "#FF5D8F",
      layers: [
        ...confetti.map(([x, y, rotate], index) =>
          box(
            `Confetti ${index + 1}`,
            [x, y, 64, 26],
            confettiColors[index % confettiColors.length]!,
            {
              rotate,
              radius: 6,
              fixed: true,
              enter: ["slide-down", (index % 5) * 120],
            },
          ),
        ),
        text("Headline", [260, 150, 1400, 620], "Happy\nbirthday!", {
          font: "lilita-one",
          size: 300,
          color: "#FFFFFF",
          align: "center",
          leading: 1,
          enter: ["zoom", 0],
        }),
        text("Names", [330, 800, 1260, 160], "Maya, Luis and Grandpa Joe", {
          font: "nunito",
          size: 76,
          weight: 800,
          color: "#C2185B",
          fill: "#FFFFFF",
          radius: 80,
          align: "center",
          valign: "center",
          enter: ["slide-up", 400],
        }),
      ],
    },
  },
  {
    id: "thank-you",
    category: "celebration",
    landscape: {
      background: "#5B1A2E",
      layers: [
        text("Headline", [120, 80, 1680, 330], "Thank you", {
          font: "young-serif",
          size: 270,
          color: "#F8E4CF",
          enter: ["slide-up", 0],
        }),
        text(
          "Details",
          [128, 420, 1600, 80],
          "to everyone who gave to our new reading room",
          {
            font: "figtree",
            size: 58,
            weight: 500,
            color: "#E9B9A0",
            enter: ["fade", 300],
          },
        ),
        line("Rule", [128, 560, 1664, 8], "#A8566A", 3),
        ...donors.map((names, index) =>
          text(
            `Names ${index + 1}`,
            [128 + index * 560, 620, 540, 360],
            names,
            {
              font: "figtree",
              size: 50,
              weight: 600,
              color: "#F8E4CF",
              leading: 1.65,
              enter: ["fade", 500 + index * 150],
            },
          ),
        ),
      ],
    },
  },
  {
    id: "employee-of-the-month",
    category: "celebration",
    landscape: {
      background: "#FDE8D7",
      layers: [
        circle("Portrait frame", [120, 160, 760, 760], "#E4572E", {
          enter: ["zoom", 0],
        }),
        text("Initials", [120, 160, 760, 760], "MR", {
          font: "young-serif",
          size: 330,
          color: "#FDE8D7",
          align: "center",
          valign: "center",
          enter: ["zoom", 0],
        }),
        text("Label", [980, 210, 840, 70], "Employee of the month", {
          font: "figtree",
          size: 50,
          weight: 700,
          color: "#B23A17",
          enter: ["fade", 200],
        }),
        text("Name", [974, 290, 860, 330], "Maria\nRodriguez", {
          font: "young-serif",
          size: 150,
          color: "#3A1509",
          leading: 1.08,
          enter: ["slide-up", 200],
        }),
        text(
          "Reason",
          [980, 660, 820, 250],
          "Maria trained four new cashiers and kept the front line moving all through the holidays.",
          {
            font: "figtree",
            size: 52,
            weight: 500,
            color: "#5E3324",
            leading: 1.35,
            enter: ["fade", 400],
          },
        ),
      ],
    },
  },
  {
    id: "fundraising-goal",
    category: "celebration",
    landscape: {
      background: "#0C4A3E",
      layers: [
        text("Label", [130, 120, 1660, 80], "New playground fund", {
          font: "figtree",
          size: 60,
          weight: 600,
          color: "#9BE3C5",
          enter: ["fade", 0],
        }),
        text("Raised", [122, 210, 1660, 330], "$18,400", {
          font: "gloock",
          size: 300,
          color: "#FFFFFF",
          leading: 1.05,
          enter: ["slide-up", 100],
        }),
        box("Goal bar", [130, 620, 1660, 90], "#1D6555", { radius: 45 }),
        box("Progress bar", [130, 620, 1222, 90], "#FFC94D", {
          radius: 45,
          enter: ["slide-right", 300],
        }),
        text("Goal", [130, 750, 1660, 90], "raised of our $25,000 goal", {
          font: "figtree",
          size: 66,
          weight: 700,
          color: "#FFFFFF",
          enter: ["fade", 500],
        }),
        text(
          "Details",
          [130, 860, 1660, 80],
          "Give at the office or online at northside.example/give",
          {
            font: "figtree",
            size: 50,
            weight: 500,
            color: "#9BE3C5",
            enter: ["fade", 600],
          },
        ),
      ],
    },
  },
];
