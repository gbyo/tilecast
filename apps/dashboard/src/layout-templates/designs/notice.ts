import { box, circle, line, text } from "../build";
import type { TemplateDesign, TemplateLayer } from "../types";
import { arrow, rows, waves } from "./boards";

const updates: [string, string, string][] = [
  [
    "New parking passes",
    "Pick yours up from HR by Friday. Old passes stop working on Monday.",
    "#0E7C86",
  ],
  [
    "Benefits sign-up",
    "Open enrollment ends March 20. Bring questions to the lunchroom at noon.",
    "#D9542B",
  ],
  [
    "Welcome, Dana",
    "Dana Ortiz joins the night shift as a team lead. Say hello.",
    "#5A3FC0",
  ],
];
const update = (
  [x, y, width, height]: [number, number, number, number],
  [title, body, color]: [string, string, string],
  index: number,
): TemplateLayer[] => {
  const tall = height > width;
  const enter: ["slide-up", number] = ["slide-up", 150 + index * 150];
  const titleHeight = tall ? 230 : 110;
  return [
    box(`Update ${index + 1} card`, [x, y, width, height], color, {
      radius: 24,
      enter,
    }),
    text(
      `Update ${index + 1} title`,
      [x + 48, y + 48, width - 96, titleHeight],
      title,
      {
        font: "archivo",
        size: tall ? 66 : 76,
        weight: 800,
        color: "#FFFFFF",
        leading: 1.1,
        enter,
      },
    ),
    text(
      `Update ${index + 1} text`,
      [
        x + 48,
        y + 48 + titleHeight + 30,
        width - 96,
        height - titleHeight - 110,
      ],
      body,
      {
        font: "archivo",
        size: 46,
        weight: 500,
        color: "#FFFFFF",
        leading: 1.35,
        enter,
      },
    ),
  ];
};

const announcements = [
  ["Lunch", "Pasta with tomato sauce,\ngreen beans and fruit"],
  ["Birthdays", "Ella in Room 4\nMarcus in Room 11"],
  ["After school", "Chess club, 3:15 in the library\nChoir, 3:30 in the gym"],
  ["Remember", "Picture day is Thursday.\nBring your order form."],
] as const;
const school = (
  [x, y, width, height]: [number, number, number, number],
  color: string,
  ink: string,
  index: number,
): TemplateLayer[] => {
  const [title, body] = announcements[index]!;
  const enter: ["slide-up", number] = ["slide-up", 100 + index * 120];
  return [
    box(`${title} card`, [x, y, width, height], color, { radius: 32, enter }),
    text(`${title} title`, [x + 50, y + 44, width - 100, 90], title, {
      font: "rubik",
      size: 70,
      weight: 800,
      color: ink,
      enter,
    }),
    text(title, [x + 50, y + 148, width - 90, height - 180], body, {
      font: "rubik",
      size: 50,
      weight: 500,
      color: ink,
      leading: 1.35,
      enter,
    }),
  ];
};

const evacuation = [
  "Leave by the nearest exit",
  "Use the stairs only",
  "Meet at the flagpole",
  "Wait there for the all-clear",
];
const poolRules = [
  "Shower before you swim",
  "Walk, do not run",
  "No glass near the water",
  "Children need an adult",
  "Stay out if you feel sick",
];
/** Numbered lines, with the numbers in a column of their own. */
const numbered = (
  area: [number, number, number],
  rowHeight: number,
  values: string[],
  look: {
    font: "archivo" | "outfit";
    size: number;
    number: string;
    color: string;
    rule: string;
  },
) =>
  rows(
    area,
    rowHeight,
    [
      {
        name: "Number",
        x: 0,
        width: 130,
        values: values.map((_, index) => String(index + 1)),
        font: look.font,
        size: look.size * 1.35,
        weight: 800,
        color: look.number,
      },
      {
        name: "Step",
        x: 140,
        width: area[2] - 140,
        values,
        font: look.font,
        size: look.size,
        weight: 600,
        color: look.color,
      },
    ],
    { rule: look.rule },
  );

const ticket = (x: number, y: number, size: number): TemplateLayer[] => [
  box("Ticket", [x, y, size, size * 1.16], "#FFFFFF", {
    rotate: 6,
    radius: 28,
    shadow: { color: "#00000038", x: 0, y: 16, blur: 40 },
    enter: ["slide-up", 200],
  }),
  text(
    "Ticket label",
    [x + size * 0.17, y + size * 0.11, size * 0.76, 80],
    "Your number",
    {
      font: "outfit",
      size: 50,
      weight: 600,
      color: "#5B6470",
      align: "center",
      rotate: 6,
      enter: ["slide-up", 200],
    },
  ),
  text(
    "Ticket number",
    [x + size * 0.05, y + size * 0.26, size * 0.9, size * 0.72],
    "42",
    {
      font: "outfit",
      size: size * 0.58,
      weight: 800,
      color: "#101418",
      align: "center",
      valign: "center",
      leading: 1,
      rotate: 6,
      enter: ["slide-up", 200],
    },
  ),
];

export const notice: TemplateDesign[] = [
  {
    id: "closed-today",
    category: "notice",
    landscape: {
      background: "#FFC917",
      layers: [
        box("Panel", [1360, 0, 560, 1080], "#111111", { fixed: true }),
        text("Mark", [1360, 160, 560, 760], "!", {
          font: "archivo-black",
          size: 600,
          color: "#FFC917",
          align: "center",
          valign: "center",
          leading: 1.1,
          enter: ["zoom", 200],
        }),
        text("Headline", [100, 110, 1240, 620], "Closed\ntoday", {
          font: "archivo-black",
          size: 280,
          color: "#111111",
          leading: 1.05,
          enter: ["slide-up", 0],
        }),
        text(
          "Details",
          [110, 780, 1180, 190],
          "Because of winter weather.\nWe open again tomorrow at 9 am.",
          {
            font: "archivo",
            size: 64,
            weight: 600,
            color: "#111111",
            leading: 1.3,
            enter: ["fade", 400],
          },
        ),
      ],
    },
  },
  {
    id: "quiet-please",
    category: "notice",
    landscape: {
      background: "#DDE6DC",
      layers: [
        ...[120, 88, 62, 42, 26].map((size, index) =>
          circle(
            `Dot ${index + 1}`,
            [
              150 + [0, 170, 304, 410, 494][index]!,
              190 - size / 2 + 60,
              size,
              size,
            ],
            "#3C6B55",
            { opacity: 1 - index * 0.14, enter: ["fade", index * 180] },
          ),
        ),
        text("Headline", [140, 400, 1640, 320], "Quiet, please", {
          font: "gloock",
          size: 256,
          color: "#22352B",
          enter: ["fade", 200],
        }),
        text("Details", [150, 780, 1500, 90], "People are studying here.", {
          font: "figtree",
          size: 66,
          weight: 500,
          color: "#3C6B55",
          enter: ["fade", 700],
        }),
      ],
    },
  },
  {
    id: "days-without-injury",
    category: "notice",
    landscape: {
      background: "#0E1B2A",
      layers: [
        box("Stripe", [0, 0, 40, 1080], "#5BE49B", { fixed: true }),
        text("Days", [130, 150, 900, 660], "236", {
          font: "barlow-condensed",
          size: 540,
          weight: 800,
          color: "#5BE49B",
          leading: 1.05,
          valign: "center",
          enter: ["zoom", 0],
        }),
        text("Headline", [1060, 280, 780, 420], "days without\nan injury", {
          font: "barlow-condensed",
          size: 148,
          weight: 700,
          color: "#FFFFFF",
          leading: 1.05,
          valign: "center",
          enter: ["slide-left", 200],
        }),
        line("Rule", [130, 850, 1660, 8], "#2B4058", 4),
        text(
          "Details",
          [130, 890, 1660, 90],
          "Our record is 412 days. Report a hazard to your shift lead.",
          {
            font: "barlow-condensed",
            size: 62,
            weight: 500,
            color: "#A9BDD2",
            enter: ["fade", 500],
          },
        ),
      ],
    },
  },
  {
    id: "thought-for-the-week",
    category: "notice",
    landscape: {
      background: "#C4573A",
      layers: [
        text("Quote mark", [110, 60, 500, 460], "“", {
          font: "newsreader",
          size: 360,
          weight: 600,
          color: "#E59B80",
          leading: 1.2,
          fixed: true,
          enter: ["fade", 0],
        }),
        text(
          "Quote",
          [140, 350, 1360, 490],
          "A small kindness can carry someone through the whole day.",
          {
            font: "newsreader",
            size: 132,
            weight: 500,
            italic: true,
            color: "#FFF4EA",
            leading: 1.15,
            enter: ["words", 200],
          },
        ),
        text("Label", [146, 890, 1500, 80], "Thought for the week", {
          font: "figtree",
          size: 50,
          weight: 600,
          color: "#FFD9C7",
          enter: ["fade", 900],
        }),
      ],
    },
  },
  {
    id: "staff-updates",
    category: "notice",
    landscape: {
      background: "#F3F5F7",
      layers: [
        text("Headline", [110, 80, 1300, 150], "Team updates", {
          font: "archivo",
          size: 118,
          weight: 800,
          color: "#0F2B33",
          enter: ["fade", 0],
        }),
        text("Date", [1310, 120, 500, 80], "Week of March 9", {
          font: "archivo",
          size: 46,
          weight: 500,
          color: "#5B7078",
          align: "right",
        }),
        ...updates.flatMap((item, index) =>
          update([110 + index * 580, 290, 540, 690], item, index),
        ),
      ],
    },
    portrait: {
      background: "#F3F5F7",
      layers: [
        text("Headline", [80, 110, 920, 150], "Team updates", {
          font: "archivo",
          size: 126,
          weight: 800,
          color: "#0F2B33",
          enter: ["fade", 0],
        }),
        text("Date", [84, 260, 900, 70], "Week of March 9", {
          font: "archivo",
          size: 48,
          weight: 500,
          color: "#5B7078",
        }),
        ...updates.flatMap((item, index) =>
          update([80, 400 + index * 480, 920, 440], item, index),
        ),
      ],
    },
  },
  {
    id: "morning-announcements",
    category: "notice",
    landscape: {
      background: "#FFF7E0",
      layers: [
        text("Headline", [100, 70, 1200, 150], "Good morning, Bobcats", {
          font: "rubik",
          size: 100,
          weight: 800,
          color: "#1E2A5A",
          valign: "center",
          enter: ["fade", 0],
        }),
        text("Date", [1300, 70, 520, 150], "Tuesday, B day", {
          font: "rubik",
          size: 52,
          weight: 500,
          color: "#1E2A5A",
          align: "right",
          valign: "center",
        }),
        ...school([100, 260, 850, 350], "#1E2A5A", "#FFFFFF", 0),
        ...school([970, 260, 850, 350], "#F4A300", "#2B1D00", 1),
        ...school([100, 630, 850, 350], "#E2574C", "#FFFFFF", 2),
        ...school([970, 630, 850, 350], "#17806D", "#FFFFFF", 3),
      ],
    },
  },
  {
    id: "please-wait",
    category: "notice",
    landscape: {
      background: "#1F3A2E",
      layers: [
        box("Frame", [60, 60, 1800, 960], "#00000000", {
          stroke: ["#D8B974", 4],
          fixed: true,
        }),
        text("Headline", [160, 210, 1600, 470], "Please wait\nto be seated", {
          font: "playfair-display",
          size: 190,
          weight: 600,
          italic: true,
          color: "#FBF4E2",
          align: "center",
          leading: 1.15,
          enter: ["fade", 0],
        }),
        text(
          "Details",
          [260, 770, 1400, 80],
          "A host will be with you in a moment.",
          {
            font: "figtree",
            size: 52,
            weight: 500,
            color: "#D8B974",
            align: "center",
            enter: ["fade", 400],
          },
        ),
      ],
    },
    portrait: {
      background: "#1F3A2E",
      layers: [
        box("Frame", [50, 50, 980, 1820], "#00000000", {
          stroke: ["#D8B974", 4],
          fixed: true,
        }),
        text("Headline", [100, 480, 880, 780], "Please\nwait to be\nseated", {
          font: "playfair-display",
          size: 190,
          weight: 600,
          italic: true,
          color: "#FBF4E2",
          align: "center",
          valign: "center",
          leading: 1.15,
          enter: ["fade", 0],
        }),
        text(
          "Details",
          [120, 1390, 840, 160],
          "A host will be with you\nin a moment.",
          {
            font: "figtree",
            size: 54,
            weight: 500,
            color: "#D8B974",
            align: "center",
            leading: 1.3,
            enter: ["fade", 400],
          },
        ),
      ],
    },
  },
  {
    id: "out-of-order",
    category: "notice",
    landscape: {
      background: "#FFFFFF",
      layers: [
        box("Panel", [0, 0, 1920, 640], "#D92B1F", { fixed: true }),
        text("Headline", [110, 90, 1700, 480], "Elevator\nout of order", {
          font: "archivo-black",
          size: 208,
          color: "#FFFFFF",
          leading: 1.08,
          enter: ["slide-up", 0],
        }),
        ...arrow("Stairs arrow", 110, 745, 230, 0, "#D92B1F"),
        text(
          "Details",
          [420, 700, 1390, 320],
          "Please use the stairs on the right.\nNeed help? Call 555-0123.",
          {
            font: "archivo",
            size: 74,
            weight: 700,
            color: "#1A1A1A",
            leading: 1.4,
            valign: "center",
            enter: ["fade", 300],
          },
        ),
      ],
    },
  },
  {
    id: "take-a-number",
    category: "notice",
    landscape: {
      background: "#00A6A6",
      layers: [
        text("Headline", [110, 130, 1060, 520], "Take a\nnumber", {
          font: "outfit",
          size: 230,
          weight: 800,
          color: "#FFFFFF",
          leading: 1,
          enter: ["slide-up", 0],
        }),
        text(
          "Details",
          [116, 710, 960, 220],
          "Have a seat. We will call you\nto counter 1, 2 or 3.",
          {
            font: "outfit",
            size: 62,
            weight: 500,
            color: "#FFFFFF",
            leading: 1.3,
            enter: ["fade", 400],
          },
        ),
        ...ticket(1200, 180, 580),
      ],
    },
    portrait: {
      background: "#00A6A6",
      layers: [
        text("Headline", [80, 130, 920, 500], "Take a\nnumber", {
          font: "outfit",
          size: 220,
          weight: 800,
          color: "#FFFFFF",
          leading: 1,
          enter: ["slide-up", 0],
        }),
        ...ticket(230, 740, 620),
        text(
          "Details",
          [80, 1620, 920, 200],
          "Have a seat. We will call you\nto counter 1, 2 or 3.",
          {
            font: "outfit",
            size: 60,
            weight: 500,
            color: "#FFFFFF",
            leading: 1.3,
            enter: ["fade", 400],
          },
        ),
      ],
    },
  },
  {
    id: "fire-evacuation",
    category: "notice",
    landscape: {
      background: "#FFFFFF",
      layers: [
        box("Panel", [0, 0, 700, 1080], "#C8102E", { fixed: true }),
        text("Headline", [90, 100, 580, 460], "In case\nof fire", {
          font: "archivo",
          size: 160,
          weight: 800,
          color: "#FFFFFF",
          leading: 1.02,
        }),
        text(
          "Emergency number",
          [94, 760, 560, 230],
          "Call 911 once\nyou are outside.",
          {
            font: "archivo",
            size: 60,
            weight: 700,
            color: "#FFFFFF",
            leading: 1.25,
            valign: "bottom",
          },
        ),
        ...numbered([790, 90, 1030], 225, evacuation, {
          font: "archivo",
          size: 66,
          number: "#C8102E",
          color: "#161616",
          rule: "#E4D5D7",
        }),
      ],
    },
    portrait: {
      background: "#FFFFFF",
      layers: [
        box("Panel", [0, 0, 1080, 620], "#C8102E", { fixed: true }),
        text("Headline", [80, 120, 920, 420], "In case\nof fire", {
          font: "archivo",
          size: 190,
          weight: 800,
          color: "#FFFFFF",
          leading: 1.02,
          valign: "center",
        }),
        ...numbered([80, 680, 920], 230, evacuation, {
          font: "archivo",
          size: 66,
          number: "#C8102E",
          color: "#161616",
          rule: "#E4D5D7",
        }),
        text(
          "Emergency number",
          [80, 1680, 920, 140],
          "Call 911 once you are outside.",
          {
            font: "archivo",
            size: 54,
            weight: 700,
            color: "#FFFFFF",
            fill: "#161616",
            align: "center",
            valign: "center",
            radius: 20,
          },
        ),
      ],
    },
  },
  {
    id: "pool-rules",
    category: "notice",
    landscape: {
      background: "#D7F3FB",
      layers: [
        ...waves([0, 860, 1920], 1080),
        text("Headline", [110, 80, 640, 420], "Pool\nrules", {
          font: "outfit",
          size: 210,
          weight: 800,
          color: "#063B5C",
          leading: 0.98,
          enter: ["slide-up", 0],
        }),
        ...numbered([800, 80, 1010], 150, poolRules, {
          font: "outfit",
          size: 56,
          number: "#0085C7",
          color: "#063B5C",
          rule: "#A5DDF0",
        }),
      ],
    },
    portrait: {
      background: "#D7F3FB",
      layers: [
        ...waves([0, 1660, 1080], 1920),
        text("Headline", [80, 120, 920, 440], "Pool\nrules", {
          font: "outfit",
          size: 220,
          weight: 800,
          color: "#063B5C",
          leading: 0.98,
          enter: ["slide-up", 0],
        }),
        ...numbered([80, 620, 920], 190, poolRules, {
          font: "outfit",
          size: 60,
          number: "#0085C7",
          color: "#063B5C",
          rule: "#A5DDF0",
        }),
      ],
    },
  },
  {
    id: "lost-and-found",
    category: "notice",
    landscape: {
      background: "#F7C6D9",
      layers: [
        text("Headline", [110, 90, 1000, 640], "Lost\nand\nfound", {
          font: "gloock",
          size: 220,
          color: "#5A1033",
          leading: 0.95,
          enter: ["slide-up", 0],
        }),
        text(
          "Details",
          [116, 800, 860, 190],
          "Ask at the front desk.\nWe keep items for 30 days.",
          {
            font: "figtree",
            size: 54,
            weight: 600,
            color: "#5A1033",
            leading: 1.35,
            enter: ["fade", 400],
          },
        ),
        box("Card", [1050, 110, 760, 860], "#5A1033", {
          radius: 40,
          enter: ["slide-up", 150],
        }),
        text("Card title", [1120, 170, 640, 80], "Found this week", {
          font: "figtree",
          size: 54,
          weight: 700,
          color: "#F7C6D9",
        }),
        ...rows(
          [1120, 280, 620],
          128,
          [
            {
              name: "Item",
              x: 0,
              width: 620,
              values: [
                "Blue water bottle",
                "Child’s red mitten",
                "Reading glasses",
                "Black umbrella",
                "Silver earring",
              ],
              font: "figtree",
              size: 58,
              weight: 600,
              color: "#FFFFFF",
            },
          ],
          { rule: "#8A3A60", delay: 350 },
        ),
      ],
    },
  },
];
