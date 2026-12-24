import { box, circle, line, photo, text } from "../build";
import { rows } from "./boards";
import type { TemplateDesign, TemplateLayer } from "../types";

const night = "#0B0B10";
const rings = (x: number, y: number, size: number): TemplateLayer[] =>
  (
    [
      [1, "#FF4B2E"],
      [0.76, "#FF7A2F"],
      [0.52, "#FFB13D"],
      [0.28, night],
    ] as const
  ).map(([scale, color], index) =>
    circle(
      `Ring ${index + 1}`,
      [
        x - (size * scale) / 2,
        y - (size * scale) / 2,
        size * scale,
        size * scale,
      ],
      color,
      // Turned, so the circle can reach past the edge of the page.
      { rotate: 90, fixed: true, enter: ["zoom", index * 120] },
    ),
  );

const cobalt = "#1B3DFF";
const day = (
  [x, y, width]: [number, number, number],
  [weekday, date, title, place]: [string, string, string, string],
  delay: number,
): TemplateLayer[] => {
  const enter: ["slide-left", number] = ["slide-left", delay];
  return [
    box(`${weekday} card`, [x, y, width, 205], "#FFFFFF", {
      radius: 28,
      enter,
    }),
    text(`${weekday} day`, [x + 30, y + 26, 150, 50], weekday, {
      font: "archivo",
      size: 40,
      weight: 700,
      color: cobalt,
      align: "center",
      enter,
    }),
    text(`${weekday} date`, [x + 30, y + 72, 150, 110], date, {
      font: "archivo",
      size: 96,
      weight: 800,
      color: "#12131A",
      align: "center",
      leading: 1.1,
      enter,
    }),
    text(`${weekday} event`, [x + 230, y + 34, width - 270, 76], title, {
      font: "archivo",
      size: 60,
      weight: 700,
      color: "#12131A",
      enter,
    }),
    text(`${weekday} place`, [x + 230, y + 112, width - 270, 60], place, {
      font: "archivo",
      size: 42,
      weight: 500,
      color: "#5C6070",
      enter,
    }),
  ];
};
const week: [string, string, string, string][] = [
  ["MON", "6", "Story time", "Children’s room, 10 am"],
  ["WED", "8", "Knitting circle", "Meeting room, 6 pm"],
  ["THU", "9", "Homework help", "Second floor, 3:30 pm"],
  ["SAT", "11", "Used book sale", "Main lobby, 9 am"],
];

/** A narrow page leaves out the places. */
const agenda = (width: number) => {
  const wide = width > 1200;
  return [
    {
      name: "Time",
      x: 0,
      width: 360,
      values: ["8:30 am", "9:00 am", "9:30 am", "12:00 pm", "1:00 pm"],
      font: "bricolage-grotesque" as const,
      size: wide ? 62 : 58,
      weight: 700 as const,
      color: "#FF5A36",
    },
    {
      name: "Session",
      x: wide ? 360 : 330,
      width: wide ? 860 : width - 330,
      values: [
        "Check in and coffee",
        "Welcome and teams",
        "Work in the garden",
        "Lunch",
        "Clean up and photos",
      ],
      font: "bricolage-grotesque" as const,
      size: wide ? 62 : 58,
      weight: 600 as const,
      color: "#2A1510",
    },
    ...(wide
      ? [
          {
            name: "Place",
            x: 1220,
            width: 480,
            values: [
              "Front door",
              "Main hall",
              "Back garden",
              "Kitchen",
              "Everywhere",
            ],
            font: "bricolage-grotesque" as const,
            size: 50,
            weight: 500 as const,
            color: "#8A6A61",
            align: "right" as const,
          },
        ]
      : []),
  ];
};

/** Arcs of light that rise from the bottom of the page. */
const dawn = (x: number, y: number, size: number): TemplateLayer[] =>
  [1, 0.74, 0.48, 0.22].map((scale, index) =>
    circle(
      `Light ${index + 1}`,
      [
        x - (size * scale) / 2,
        y - (size * scale) / 2,
        size * scale,
        size * scale,
      ],
      "#FF9E5E",
      {
        rotate: 180,
        opacity: 0.16 + index * 0.05,
        fixed: true,
        enter: ["fade", index * 200],
      },
    ),
  );

const service = (
  x: number,
  y: number,
  width: number,
  time: string,
  name: string,
  delay: number,
): TemplateLayer[] => [
  text(`${name} time`, [x, y, width, 130], time, {
    font: "marcellus",
    size: 100,
    color: "#FFE3B3",
    align: "center",
    enter: ["fade", delay],
  }),
  text(name, [x, y + 130, width, 70], name, {
    font: "figtree",
    size: 46,
    weight: 500,
    color: "#F3E9F7",
    align: "center",
    enter: ["fade", delay],
  }),
];

export const event: TemplateDesign[] = [
  {
    id: "fall-festival",
    category: "event",
    landscape: {
      background: "#1C0B02",
      layers: [
        photo("Photo", [0, 0, 1920, 1080], "pumpkin-patch", "#5A2A0C", {
          crop: { x: 1, y: 0.7, zoom: 1.05 },
        }),
        box("Shade", [0, 0, 1920, 1080], "#1C0B02F5", {
          to: { type: "linear", color: "#1C0B0210", angle: 90 },
          fixed: true,
        }),
        text("Headline", [110, 130, 1300, 600], "Fall\nfestival", {
          font: "alfa-slab-one",
          size: 250,
          color: "#FFE9C9",
          leading: 1.1,
          enter: ["slide-up", 0],
        }),
        text("Date", [110, 760, 780, 116], "Saturday, October 17", {
          font: "figtree",
          size: 60,
          weight: 800,
          color: "#FFFFFF",
          fill: "#E85D12",
          radius: 18,
          align: "center",
          valign: "center",
          enter: ["fade", 400],
        }),
        text(
          "Details",
          [114, 905, 1000, 80],
          "10 am to 4 pm at Miller Farm. Free entry.",
          {
            font: "figtree",
            size: 50,
            weight: 600,
            color: "#FFE9C9",
            enter: ["fade", 550],
          },
        ),
      ],
    },
    portrait: {
      background: "#1C0B02",
      layers: [
        photo("Photo", [0, 0, 1080, 1920], "pumpkin-patch", "#5A2A0C", {
          crop: { x: 0.36, y: 0.5, zoom: 1 },
        }),
        box("Shade", [0, 0, 1080, 1400], "#1C0B02F5", {
          to: { type: "linear", color: "#1C0B0200", angle: 180 },
          fixed: true,
        }),
        text("Headline", [80, 110, 960, 480], "Fall\nfestival", {
          font: "alfa-slab-one",
          size: 200,
          color: "#FFE9C9",
          leading: 1.1,
          enter: ["slide-up", 0],
        }),
        text("Date", [80, 620, 780, 116], "Saturday, October 17", {
          font: "figtree",
          size: 60,
          weight: 800,
          color: "#FFFFFF",
          fill: "#E85D12",
          radius: 18,
          align: "center",
          valign: "center",
          enter: ["fade", 400],
        }),
        text(
          "Details",
          [84, 765, 900, 140],
          "10 am to 4 pm at Miller Farm.\nFree entry.",
          {
            font: "figtree",
            size: 50,
            weight: 600,
            color: "#FFE9C9",
            enter: ["fade", 550],
          },
        ),
      ],
    },
  },
  {
    id: "live-music",
    category: "event",
    landscape: {
      background: night,
      layers: [
        ...rings(1440, 540, 1180),
        text("Headline", [96, 120, 1300, 700], "Live\nmusic", {
          font: "syne",
          size: 252,
          weight: 800,
          color: "#FFFFFF",
          leading: 0.98,
          enter: ["slide-right", 300],
        }),
        text("Details", [110, 850, 1000, 150], "Friday, 8 pm\nThe River Trio", {
          font: "dm-sans",
          size: 58,
          weight: 700,
          color: "#FFFFFF",
          leading: 1.25,
          enter: ["fade", 700],
        }),
      ],
    },
    portrait: {
      background: night,
      layers: [
        ...rings(540, 1130, 960),
        text("Headline", [70, 110, 990, 560], "Live\nmusic", {
          font: "syne",
          size: 188,
          weight: 800,
          color: "#FFFFFF",
          leading: 0.98,
          enter: ["slide-right", 300],
        }),
        text("Details", [84, 1700, 900, 150], "Friday, 8 pm\nThe River Trio", {
          font: "dm-sans",
          size: 58,
          weight: 700,
          color: "#FFFFFF",
          leading: 1.25,
          enter: ["fade", 700],
        }),
      ],
    },
  },
  {
    id: "save-the-date",
    category: "event",
    landscape: {
      background: "#FAF6EE",
      layers: [
        box("Outer frame", [56, 56, 1808, 968], "#00000000", {
          stroke: ["#B08D57", 5],
          fixed: true,
        }),
        box("Inner frame", [80, 80, 1760, 920], "#00000000", {
          stroke: ["#B08D57", 2],
          fixed: true,
        }),
        text("Host", [260, 190, 1400, 60], "NORTHSIDE FOUNDATION", {
          font: "figtree",
          size: 40,
          weight: 600,
          color: "#8A6A3A",
          align: "center",
          spacing: 10,
          enter: ["fade", 200],
        }),
        text("Headline", [160, 280, 1600, 300], "Save the date", {
          font: "cormorant-garamond",
          size: 250,
          weight: 500,
          italic: true,
          color: "#2B2620",
          align: "center",
          enter: ["fade", 0],
        }),
        line("Rule", [860, 610, 200, 8], "#B08D57", 3, {
          enter: ["fade", 400],
        }),
        text("Event", [260, 650, 1400, 130], "Spring gala dinner", {
          font: "cormorant-garamond",
          size: 100,
          weight: 600,
          color: "#2B2620",
          align: "center",
          enter: ["fade", 500],
        }),
        text(
          "Details",
          [260, 800, 1400, 80],
          "Saturday, May 8 at 6 pm in the Grand Hall",
          {
            font: "figtree",
            size: 48,
            weight: 500,
            color: "#5D5346",
            align: "center",
            enter: ["fade", 600],
          },
        ),
      ],
    },
  },
  {
    id: "this-week",
    category: "event",
    landscape: {
      background: "#ECEEF5",
      layers: [
        box("Panel", [0, 0, 600, 1080], cobalt, { fixed: true }),
        text("Headline", [80, 80, 500, 480], "This\nweek", {
          font: "archivo",
          size: 182,
          weight: 800,
          color: "#FFFFFF",
          leading: 1,
          enter: ["slide-up", 0],
        }),
        text("Place", [84, 850, 470, 160], "Northside\nLibrary", {
          font: "archivo",
          size: 58,
          weight: 600,
          color: "#C9D2FF",
          valign: "bottom",
          enter: ["fade", 300],
        }),
        ...week.flatMap((item, index) =>
          day([680, 85 + index * 235, 1160], item, 150 + index * 130),
        ),
      ],
    },
    portrait: {
      background: "#ECEEF5",
      layers: [
        box("Panel", [0, 0, 1080, 720], cobalt, { fixed: true }),
        text("Place", [80, 90, 900, 80], "Northside Library", {
          font: "archivo",
          size: 54,
          weight: 600,
          color: "#C9D2FF",
          enter: ["fade", 300],
        }),
        text("Headline", [74, 200, 920, 470], "This\nweek", {
          font: "archivo",
          size: 220,
          weight: 800,
          color: "#FFFFFF",
          leading: 1,
          enter: ["slide-up", 0],
        }),
        ...week.flatMap((item, index) =>
          day([70, 800 + index * 260, 940], item, 150 + index * 130),
        ),
      ],
    },
  },
  {
    id: "game-day",
    category: "event",
    landscape: {
      background: "#0B1F4B",
      layers: [
        photo("Photo", [860, 0, 1060, 1080], "bobcat", "#1C3A7A", {
          crop: { x: 0.42, y: 0.72, zoom: 1.35 },
          enter: ["fade", 0],
        }),
        box("Gold stripe", [905, -160, 60, 1400], "#FFC72C", {
          rotate: 9,
          fixed: true,
        }),
        box("Panel edge", [500, -160, 420, 1400], "#0B1F4B", {
          rotate: 9,
          fixed: true,
        }),
        text("Headline", [100, 80, 860, 760], "GAME\nDAY", {
          font: "bebas-neue",
          size: 420,
          color: "#FFFFFF",
          leading: 0.9,
          enter: ["slide-right", 100],
        }),
        text("Teams", [106, 830, 700, 90], "Bobcats vs Hawks", {
          font: "barlow",
          size: 72,
          weight: 700,
          color: "#FFC72C",
          enter: ["fade", 400],
        }),
        text("Details", [106, 925, 700, 70], "Friday, 7 pm in the main gym", {
          font: "barlow",
          size: 48,
          weight: 500,
          color: "#FFFFFF",
          enter: ["fade", 500],
        }),
      ],
    },
  },
  {
    id: "art-club",
    category: "event",
    landscape: {
      background: "#F2A7AA",
      layers: [
        photo("Photo", [0, 0, 1920, 1080], "colored-pencils", "#F2A7AA", {}),
        text("Headline", [1130, 150, 720, 480], "Art\nclub", {
          font: "rubik",
          size: 250,
          weight: 800,
          color: "#4A0F1E",
          leading: 0.95,
          enter: ["slide-left", 100],
        }),
        text(
          "Details",
          [1140, 660, 660, 220],
          "Tuesdays after school in Room 12. All grades are welcome.",
          {
            font: "rubik",
            size: 54,
            weight: 500,
            color: "#4A0F1E",
            leading: 1.3,
            enter: ["fade", 400],
          },
        ),
      ],
    },
  },
  {
    id: "sunday-service",
    category: "event",
    landscape: {
      background: "#0F1838",
      gradient: { type: "linear", color: "#4B2E63", angle: 180 },
      layers: [
        ...dawn(960, 1080, 1600),
        text("Welcome", [260, 170, 1400, 70], "You are welcome here", {
          font: "figtree",
          size: 50,
          weight: 500,
          color: "#E6D4F0",
          align: "center",
          enter: ["fade", 200],
        }),
        text("Headline", [110, 280, 1700, 270], "Sunday services", {
          font: "marcellus",
          size: 200,
          color: "#FFF3DF",
          align: "center",
          enter: ["slide-up", 100],
        }),
        ...service(210, 700, 480, "8:30 am", "Traditional", 400),
        ...service(720, 700, 480, "10 am", "Family", 550),
        ...service(1230, 700, 480, "11:30 am", "Contemporary", 700),
      ],
    },
    portrait: {
      background: "#0F1838",
      gradient: { type: "linear", color: "#4B2E63", angle: 180 },
      layers: [
        ...dawn(540, 1920, 1900),
        text("Welcome", [90, 220, 900, 70], "You are welcome here", {
          font: "figtree",
          size: 50,
          weight: 500,
          color: "#E6D4F0",
          align: "center",
          enter: ["fade", 200],
        }),
        text("Headline", [60, 330, 960, 460], "Sunday\nservices", {
          font: "marcellus",
          size: 200,
          color: "#FFF3DF",
          align: "center",
          leading: 1.1,
          enter: ["slide-up", 100],
        }),
        ...service(140, 940, 800, "8:30 am", "Traditional", 400),
        ...service(140, 1220, 800, "10 am", "Family", 550),
        ...service(140, 1500, 800, "11:30 am", "Contemporary", 700),
      ],
    },
  },
  {
    id: "event-agenda",
    category: "event",
    landscape: {
      background: "#FFFFFF",
      layers: [
        box("Panel", [0, 0, 1920, 300], "#FF5A36", { fixed: true }),
        text("Headline", [110, 60, 1200, 180], "Volunteer day", {
          font: "bricolage-grotesque",
          size: 142,
          weight: 800,
          color: "#FFFFFF",
          valign: "center",
          enter: ["slide-up", 0],
        }),
        text("Date", [1250, 60, 560, 180], "Saturday, June 6\nMain hall", {
          font: "bricolage-grotesque",
          size: 48,
          weight: 600,
          color: "#FFFFFF",
          align: "right",
          valign: "center",
          leading: 1.3,
        }),
        ...rows([110, 340, 1700], 136, agenda(1700), { rule: "#F0D9D2" }),
      ],
    },
    portrait: {
      background: "#FFFFFF",
      layers: [
        box("Panel", [0, 0, 1080, 640], "#FF5A36", { fixed: true }),
        text("Headline", [76, 110, 940, 330], "Volunteer\nday", {
          font: "bricolage-grotesque",
          size: 160,
          weight: 800,
          color: "#FFFFFF",
          leading: 1,
          enter: ["slide-up", 0],
        }),
        text("Date", [80, 480, 920, 90], "Saturday, June 6 in the main hall", {
          font: "bricolage-grotesque",
          size: 50,
          weight: 600,
          color: "#FFFFFF",
        }),
        ...rows([80, 710, 920], 222, agenda(920), { rule: "#F0D9D2" }),
      ],
    },
  },
];
