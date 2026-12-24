import { box, circle, line, photo, text } from "../build";
import { rows } from "./boards";
import type { TemplateDesign, TemplateLayer } from "../types";

const espresso = "#3B2217";

const menuColumn = (
  x: number,
  y: number,
  width: number,
  heading: string,
  items: [string, string][],
  delay: number,
): TemplateLayer[] => {
  const priceWidth = 200;
  const enter: ["fade", number] = ["fade", delay];
  return [
    text(`${heading} heading`, [x, y, width, 100], heading, {
      font: "dm-serif-display",
      size: 80,
      color: "#B5532A",
      enter,
    }),
    ...rows(
      [x, y + 120, width],
      104,
      [
        {
          name: heading,
          x: 0,
          width: width - priceWidth,
          values: items.map(([item]) => item),
          font: "dm-sans",
          size: 56,
          color: espresso,
        },
        {
          name: `${heading} price`,
          x: width - priceWidth,
          width: priceWidth,
          values: items.map(([, price]) => price),
          font: "dm-sans",
          size: 56,
          weight: 700,
          color: espresso,
          align: "right",
        },
      ],
      { delay },
    ),
  ];
};
const coffee: [string, string][] = [
  ["Espresso", "3.00"],
  ["Americano", "3.50"],
  ["Latte", "4.50"],
  ["Cappuccino", "4.50"],
  ["Mocha", "5.00"],
];
const tea: [string, string][] = [
  ["Breakfast tea", "3.00"],
  ["Earl Grey", "3.00"],
  ["Green tea", "3.25"],
  ["Chai latte", "4.75"],
  ["Mint tea", "3.25"],
];

const lunchWeek = (width: number) => [
  {
    name: "Day",
    x: 0,
    width: 260,
    values: ["Mon", "Tue", "Wed", "Thu", "Fri"],
    font: "fraunces" as const,
    size: 84,
    weight: 700 as const,
    color: "#F26B3A",
  },
  {
    name: "Lunch",
    x: 250,
    width: width - 250,
    values: [
      "Chicken tacos and rice",
      "Pasta with tomato sauce",
      "Turkey chili, cornbread",
      "Cheeseburger and salad",
      "Fish sticks and peas",
    ],
    font: "dm-sans" as const,
    size: 60,
    weight: 600 as const,
    color: "#3A2418",
  },
];

const services: [string, string][] = [
  ["Haircut", "$38"],
  ["Kids’ cut", "$24"],
  ["Beard trim", "$18"],
  ["Wash and style", "$32"],
  ["Deep conditioning", "$25"],
  ["Root color", "$75"],
  ["Full color", "$110"],
  ["Highlights", "$140"],
  ["Balayage", "$190"],
  ["Toner", "$45"],
];
const prices = (width: number, items: [string, string][]) => [
  {
    name: "Service",
    x: 0,
    width: width - 190,
    values: items.map(([name]) => name),
    font: "figtree" as const,
    size: 56,
    weight: 500 as const,
    color: "#3B2A2A",
  },
  {
    name: "Price",
    x: width - 190,
    width: 190,
    values: items.map(([, price]) => price),
    font: "figtree" as const,
    size: 56,
    weight: 700 as const,
    color: "#9C5B4C",
    align: "right" as const,
  },
];

/** x and y from the center, and size, as parts of the pizza's width. */
const pepperoni = [
  [-0.2, -0.06, 0.13],
  [-0.31, 0.12, 0.11],
  [-0.12, 0.17, 0.14],
  [-0.05, -0.2, 0.12],
  [0.1, 0.24, 0.12],
  [0.17, -0.14, 0.14],
  [0.25, 0.08, 0.12],
  [-0.2, 0.31, 0.1],
  [-0.24, -0.25, 0.1],
  [0.3, -0.25, 0.1],
] as const;
const pizza = (x: number, y: number, size: number): TemplateLayer[] => {
  const round = (
    name: string,
    [dx, dy, scale]: readonly [number, number, number],
    color: string,
    delay: number,
  ) =>
    circle(
      name,
      [
        x + (dx - scale / 2) * size,
        y + (dy - scale / 2) * size,
        scale * size,
        scale * size,
      ],
      color,
      // Turned, so the pizza can reach past the edge of the page.
      { rotate: 90, fixed: true, enter: ["zoom", delay] },
    );
  return [
    round("Crust", [0, 0, 1], "#D98A3D", 0),
    round("Sauce", [0, 0, 0.9], "#C5321F", 80),
    round("Cheese", [0, 0, 0.86], "#FFC94D", 160),
    ...pepperoni.map((spot, index) =>
      round(`Pepperoni ${index + 1}`, spot, "#B82A1C", 240 + index * 40),
    ),
    ...[15, 75, 135].map((rotate, index) =>
      box(`Cut ${index + 1}`, [x - 5, y - size / 2, 10, size], "#FFF1DC", {
        rotate,
        fixed: true,
        enter: ["fade", 700],
      }),
    ),
  ];
};

export const menu: TemplateDesign[] = [
  {
    id: "cafe-menu",
    category: "menu",
    landscape: {
      background: "#F7EFE3",
      layers: [
        text("Headline", [120, 70, 1200, 220], "Coffee & tea", {
          font: "dm-serif-display",
          size: 176,
          color: espresso,
          enter: ["slide-up", 0],
        }),
        text("Note", [1240, 130, 560, 130], "Any drink comes\niced, too.", {
          font: "dm-serif-display",
          size: 52,
          italic: true,
          color: "#8C6A55",
          align: "right",
          leading: 1.15,
          enter: ["fade", 400],
        }),
        line("Rule", [120, 315, 1680, 8], espresso, 6),
        ...menuColumn(120, 370, 760, "Coffee", coffee, 300),
        ...menuColumn(1040, 370, 760, "Tea", tea, 450),
      ],
    },
    portrait: {
      background: "#F7EFE3",
      layers: [
        text("Headline", [90, 90, 900, 190], "Coffee & tea", {
          font: "dm-serif-display",
          size: 158,
          color: espresso,
          enter: ["slide-up", 0],
        }),
        line("Rule", [90, 310, 900, 8], espresso, 6),
        ...menuColumn(90, 370, 900, "Coffee", coffee, 300),
        ...menuColumn(90, 1080, 900, "Tea", tea, 450),
        text("Note", [90, 1790, 900, 70], "Any drink comes iced, too.", {
          font: "dm-serif-display",
          size: 50,
          italic: true,
          color: "#8C6A55",
          enter: ["fade", 600],
        }),
      ],
    },
  },
  {
    id: "pizza-friday",
    category: "menu",
    landscape: {
      background: "#FFF1DC",
      layers: [
        ...pizza(1500, 450, 1120),
        text("Headline", [90, 80, 900, 830], "PIZZA\nFRIDAY", {
          font: "anton",
          size: 330,
          color: "#C5221A",
          leading: 1.14,
          enter: ["slide-right", 100],
        }),
        circle("Price circle", [970, 620, 290, 290], "#23613F", {
          enter: ["zoom", 700],
        }),
        text("Price", [990, 660, 250, 210], "$3\na slice", {
          font: "anton",
          size: 72,
          color: "#FFF1DC",
          align: "center",
          valign: "center",
          leading: 1.2,
          rotate: -10,
          enter: ["zoom", 700],
        }),
        box("Band", [0, 930, 1920, 150], "#C5221A", { fixed: true }),
        text(
          "Details",
          [90, 930, 1740, 150],
          "Every Friday in the cafeteria, 11:30 am to 1 pm",
          {
            font: "barlow",
            size: 66,
            weight: 700,
            color: "#FFF1DC",
            valign: "center",
          },
        ),
      ],
    },
  },
  {
    id: "lunch-today",
    category: "menu",
    landscape: {
      background: "#FFFFFF",
      layers: [
        photo("Photo", [780, 130, 1140, 760], "lunch-tray", "#CFE3F1", {
          crop: { x: 0.5, y: 0.5, zoom: 1.1 },
          enter: ["fade", 0],
        }),
        text("Day", [110, 90, 330, 96], "Monday", {
          font: "baloo-2",
          size: 56,
          weight: 700,
          color: "#0B4A42",
          fill: "#FFCF56",
          radius: 48,
          align: "center",
          valign: "center",
          enter: ["fade", 300],
        }),
        text("Headline", [104, 210, 900, 400], "Today’s\nlunch", {
          font: "baloo-2",
          size: 200,
          weight: 800,
          color: "#0B6E62",
          leading: 0.92,
          enter: ["slide-up", 100],
        }),
        text(
          "Items",
          [110, 640, 720, 300],
          "Turkey sandwich\nVegetable chili\nFresh fruit and milk",
          {
            font: "nunito",
            size: 62,
            weight: 700,
            color: "#274744",
            leading: 1.4,
            enter: ["fade", 400],
          },
        ),
        box("Band", [0, 1010, 1920, 70], "#0B6E62", { fixed: true }),
      ],
    },
  },
  {
    id: "local-berries",
    category: "menu",
    landscape: {
      background: "#FBF3EA",
      layers: [
        photo("Photo", [960, 0, 960, 1080], "strawberry-basket", "#C0272D", {
          crop: { x: 0.52, y: 0.62, zoom: 1.12 },
          enter: ["fade", 0],
        }),
        text("Season", [110, 110, 760, 70], "In season now", {
          font: "figtree",
          size: 50,
          weight: 700,
          color: "#C0272D",
          enter: ["fade", 300],
        }),
        text("Headline", [100, 210, 840, 520], "Local\nberries", {
          font: "playfair-display",
          size: 240,
          weight: 700,
          italic: true,
          color: "#3A1212",
          leading: 1.05,
          enter: ["slide-up", 100],
        }),
        text("Price", [110, 780, 800, 100], "$4.50 a basket", {
          font: "figtree",
          size: 80,
          weight: 800,
          color: "#C0272D",
          enter: ["fade", 500],
        }),
        text(
          "Details",
          [110, 890, 800, 80],
          "Picked this morning at Miller Farm",
          {
            font: "figtree",
            size: 44,
            weight: 500,
            color: "#6E4A44",
            enter: ["fade", 500],
          },
        ),
      ],
    },
    portrait: {
      background: "#FBF3EA",
      layers: [
        photo("Photo", [0, 0, 1080, 1000], "strawberry-basket", "#C0272D", {
          crop: { x: 0.5, y: 0.6, zoom: 1.15 },
          enter: ["fade", 0],
        }),
        text("Season", [90, 1080, 760, 70], "In season now", {
          font: "figtree",
          size: 50,
          weight: 700,
          color: "#C0272D",
          enter: ["fade", 300],
        }),
        text("Headline", [80, 1160, 960, 480], "Local\nberries", {
          font: "playfair-display",
          size: 220,
          weight: 700,
          italic: true,
          color: "#3A1212",
          leading: 1.05,
          enter: ["slide-up", 100],
        }),
        text("Price", [90, 1670, 900, 100], "$4.50 a basket", {
          font: "figtree",
          size: 80,
          weight: 800,
          color: "#C0272D",
          enter: ["fade", 500],
        }),
        text(
          "Details",
          [90, 1780, 900, 70],
          "Picked this morning at Miller Farm",
          {
            font: "figtree",
            size: 44,
            weight: 500,
            color: "#6E4A44",
            enter: ["fade", 500],
          },
        ),
      ],
    },
  },
  {
    id: "weekly-lunch",
    category: "menu",
    landscape: {
      background: "#FFFDF6",
      layers: [
        box("Panel", [0, 0, 620, 1080], "#F26B3A", { fixed: true }),
        text("Headline", [80, 90, 520, 480], "Lunch\nthis\nweek", {
          font: "fraunces",
          size: 154,
          weight: 700,
          color: "#FFF6E5",
          leading: 1,
          enter: ["slide-up", 0],
        }),
        text(
          "Note",
          [84, 800, 470, 190],
          "Milk and fresh fruit come with every lunch.",
          {
            font: "dm-sans",
            size: 42,
            weight: 500,
            color: "#FFF6E5",
            leading: 1.3,
            valign: "bottom",
          },
        ),
        ...rows([710, 70, 1110], 188, lunchWeek(1110), { rule: "#EFE3CC" }),
      ],
    },
    portrait: {
      background: "#FFFDF6",
      layers: [
        box("Panel", [0, 0, 1080, 560], "#F26B3A", { fixed: true }),
        text("Headline", [80, 90, 920, 400], "Lunch\nthis week", {
          font: "fraunces",
          size: 180,
          weight: 700,
          color: "#FFF6E5",
          leading: 1,
          enter: ["slide-up", 0],
        }),
        ...rows([80, 620, 920], 210, lunchWeek(920), { rule: "#EFE3CC" }),
        text(
          "Note",
          [80, 1750, 920, 80],
          "Milk and fresh fruit come with every lunch.",
          { font: "dm-sans", size: 42, weight: 500, color: "#A0522D" },
        ),
      ],
    },
  },
  {
    id: "price-list",
    category: "menu",
    landscape: {
      background: "#EFE6E1",
      layers: [
        text("Headline", [130, 80, 1100, 190], "Cuts and color", {
          font: "marcellus",
          size: 140,
          color: "#3B2A2A",
          enter: ["fade", 0],
        }),
        text("Note", [1230, 140, 560, 90], "Walk-ins until 5 pm", {
          font: "figtree",
          size: 48,
          weight: 500,
          color: "#9C5B4C",
          align: "right",
        }),
        ...rows([130, 340, 760], 120, prices(760, services.slice(0, 5)), {
          rule: "#D9C8C0",
        }),
        ...rows([1030, 340, 760], 120, prices(760, services.slice(5)), {
          rule: "#D9C8C0",
          delay: 350,
        }),
      ],
    },
    portrait: {
      background: "#EFE6E1",
      layers: [
        text("Headline", [80, 110, 920, 190], "Cuts and color", {
          font: "marcellus",
          size: 134,
          color: "#3B2A2A",
          enter: ["fade", 0],
        }),
        text("Note", [84, 300, 900, 80], "Walk-ins until 5 pm", {
          font: "figtree",
          size: 50,
          weight: 500,
          color: "#9C5B4C",
        }),
        ...rows([80, 440, 920], 136, prices(920, services), {
          rule: "#D9C8C0",
        }),
      ],
    },
  },
];
