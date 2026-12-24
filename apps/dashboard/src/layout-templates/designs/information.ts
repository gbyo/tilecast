import { box, circle, line, text } from "../build";
import { arrow, rows } from "./boards";
import type { TemplateDesign, TemplateLayer } from "../types";

const floors: [string, string, string][] = [
  ["4", "Offices and meeting rooms", "#FF8A5C"],
  ["3", "Imaging and laboratory", "#FFD166"],
  ["2", "Family medicine", "#6EE7B7"],
  ["1", "Reception, pharmacy and café", "#8AB8FF"],
];
const floor = (
  x: number,
  y: number,
  width: number,
  height: number,
  [number, content, color]: [string, string, string],
  delay: number,
): TemplateLayer[] => [
  line(`Floor ${number} rule`, [x, y - 4, width, 8], "#343944", 3),
  text(`Floor ${number} number`, [x, y, 170, height], number, {
    font: "manrope",
    size: 128,
    weight: 800,
    color,
    valign: "center",
    enter: ["fade", delay],
  }),
  text(`Floor ${number}`, [x + 190, y, width - 190, height], content, {
    font: "manrope",
    size: 68,
    weight: 600,
    color: "#FFFFFF",
    valign: "center",
    leading: 1.15,
    enter: ["slide-left", delay],
  }),
];

const forest = "#12402F";
const hours: [string, string][] = [
  ["Monday", "9 am – 6 pm"],
  ["Tuesday", "9 am – 6 pm"],
  ["Wednesday", "9 am – 8 pm"],
  ["Thursday", "9 am – 8 pm"],
  ["Friday", "9 am – 5 pm"],
  ["Saturday", "10 am – 4 pm"],
  ["Sunday", "Closed"],
];
const hoursCard = (x: number, y: number, width: number): TemplateLayer[] => [
  box("Card", [x, y, width, 880], "#FFFFFF", {
    radius: 48,
    enter: ["slide-up", 150],
  }),
  ...rows([x + 80, y + 70, width - 160], 106, [
    {
      name: "Day",
      x: 0,
      width: 350,
      values: hours.map(([weekday]) => weekday),
      font: "outfit",
      size: 54,
      weight: 600,
      color: forest,
    },
    {
      name: "Hours",
      x: 350,
      width: width - 510,
      values: hours.map(([, time]) => time),
      font: "outfit",
      size: 54,
      color: "#3F5E52",
      align: "right",
    },
  ]),
];

const roomBookings = (width: number) => [
  {
    name: "Time",
    x: 0,
    width: 330,
    values: ["9:00", "10:30", "12:00", "2:00", "4:00"],
    font: "figtree" as const,
    size: 68,
    weight: 700 as const,
    color: "#6B3FD1",
  },
  {
    name: "Booking",
    x: 300,
    width: width - 300,
    values: [
      "Staff meeting",
      "Budget review",
      "Lunch and learn",
      "Parent group",
      "Board meeting",
    ],
    font: "figtree" as const,
    size: 60,
    weight: 600 as const,
    color: "#24123F",
  },
];

const direction = (
  x: number,
  y: number,
  width: number,
  place: string,
  angle: 0 | 90 | 180 | 270,
  delay: number,
): TemplateLayer[] => {
  const tall = width < 1200;
  return [
    ...arrow(`${place.split("\n")[0]} arrow`, x, y + 30, 210, angle, "#FFD23F"),
    text(
      place.split("\n")[0]!,
      tall ? [x, y + 260, width, 260] : [x + 330, y, width - 330, 270],
      place,
      {
        font: "manrope",
        size: tall ? 120 : 140,
        weight: 800,
        color: "#FFFFFF",
        leading: 1.05,
        valign: tall ? "top" : "center",
        enter: ["fade", delay],
      },
    ),
  ];
};

const waste: [string, string, string, string][] = [
  ["Recycling", "Paper\nCardboard\nCans\nBottles", "#1F6FEB", "#FFFFFF"],
  [
    "Compost",
    "Food scraps\nNapkins\nCoffee grounds\nTea bags",
    "#2E8B4A",
    "#FFFFFF",
  ],
  [
    "Landfill",
    "Wrappers\nPlastic forks\nFoam cups\nChip bags",
    "#2B2B2B",
    "#FFFFFF",
  ],
];
const wasteBin = (
  [x, y, width, height]: [number, number, number, number],
  [name, items, color, ink]: [string, string, string, string],
  delay: number,
): TemplateLayer[] => {
  const tall = height > width;
  const top = tall ? y + 130 : y + 60;
  return [
    box(`${name} panel`, [x, y, width, height], color, { fixed: true }),
    text(name, [x + 70, top, width - 120, 150], name, {
      font: "baloo-2",
      size: tall ? 112 : 124,
      weight: 800,
      color: ink,
      leading: 1.1,
      enter: ["slide-up", delay],
    }),
    line(`${name} rule`, [x + 70, top + 160, width - 140, 10], ink, 6, {
      opacity: 0.5,
    }),
    text(
      `${name} items`,
      [x + 70, top + 205, width - 110, tall ? 600 : 340],
      items,
      {
        font: "nunito",
        size: tall ? 68 : 54,
        weight: 700,
        color: ink,
        leading: tall ? 1.7 : 1.45,
        enter: ["fade", delay + 200],
      },
    ),
  ];
};

const classes: [string, [string, string][]][] = [
  [
    "Mon",
    [
      ["6:00 am", "Spin"],
      ["9:00 am", "Yoga"],
      ["5:30 pm", "Strength"],
    ],
  ],
  [
    "Tue",
    [
      ["7:00 am", "Pilates"],
      ["12:00 pm", "Stretch"],
      ["6:00 pm", "Boxing"],
    ],
  ],
  [
    "Wed",
    [
      ["6:00 am", "Spin"],
      ["9:00 am", "Barre"],
      ["5:30 pm", "Strength"],
    ],
  ],
  [
    "Thu",
    [
      ["7:00 am", "Pilates"],
      ["12:00 pm", "Yoga"],
      ["6:00 pm", "Dance"],
    ],
  ],
  [
    "Fri",
    [
      ["6:00 am", "Spin"],
      ["9:00 am", "Stretch"],
      ["4:30 pm", "Open gym"],
    ],
  ],
];
const classDay = (
  x: number,
  y: number,
  weekday: string,
  items: [string, string][],
  index: number,
): TemplateLayer[] => {
  const color = ["#FFB000", "#FF6B4A", "#4DD0A7", "#58A6FF", "#C58BFF"][index]!;
  return [
    text(weekday, [x, y, 328, 100], weekday, {
      font: "barlow-condensed",
      size: 64,
      weight: 800,
      color: "#101820",
      fill: color,
      align: "center",
      valign: "center",
      enter: ["fade", index * 100],
    }),
    ...items.flatMap(([time, name], slot): TemplateLayer[] => {
      const top = y + 116 + slot * 216;
      return [
        box(
          `${weekday} class ${slot + 1} panel`,
          [x, top, 328, 200],
          "#1D2833",
          {
            enter: ["fade", 150 + index * 100],
          },
        ),
        text(`${weekday} time ${slot + 1}`, [x + 28, top + 34, 280, 56], time, {
          font: "barlow-condensed",
          size: 44,
          weight: 500,
          color,
          enter: ["fade", 150 + index * 100],
        }),
        text(
          `${weekday} class ${slot + 1}`,
          [x + 28, top + 88, 280, 84],
          name,
          {
            font: "barlow-condensed",
            size: 66,
            weight: 700,
            color: "#FFFFFF",
            enter: ["fade", 150 + index * 100],
          },
        ),
      ];
    }),
  ];
};

const buses: [string, string, string][] = [
  ["12", "Oak Hill", "3:05"],
  ["7", "Riverside", "3:05"],
  ["21", "Downtown", "3:10"],
  ["4", "Maple Street", "3:15"],
  ["16", "West End", "3:20"],
];
const busRows = (width: number) => [
  {
    name: "Bus",
    x: 0,
    width: 230,
    values: buses.map(([bus]) => bus),
    font: "barlow-condensed" as const,
    size: 110,
    weight: 800 as const,
    color: "#FFC400",
  },
  {
    name: "Route",
    x: 240,
    width: width - 500,
    values: buses.map(([, route]) => route),
    font: "barlow-condensed" as const,
    size: 82,
    weight: 700 as const,
    color: "#FFFFFF",
  },
  {
    name: "Leaves",
    x: width - 250,
    width: 250,
    values: buses.map(([, , time]) => time),
    font: "barlow-condensed" as const,
    size: 82,
    weight: 700 as const,
    color: "#FFFFFF",
    align: "right" as const,
  },
];

const staff: [string, string, string, string][] = [
  ["AC", "Ana Cruz", "Principal, Room 100", "#2F6BFF"],
  ["BT", "Ben Tran", "Front office, Room 101", "#E4572E"],
  ["LW", "Lena Wolf", "Counselor, Room 104", "#1F8A70"],
  ["OD", "Omar Diallo", "Nurse, Room 106", "#B5338A"],
  ["PK", "Priya Kumar", "Librarian, Room 210", "#7A4CE0"],
  ["SM", "Sam Miller", "Athletics, Gym", "#C98500"],
];
const person = (
  [x, y, width]: [number, number, number],
  [initials, name, role, color]: [string, string, string, string],
  index: number,
): TemplateLayer[] => {
  const enter: ["fade", number] = ["fade", 150 + index * 90];
  return [
    circle(`${name} circle`, [x, y, 170, 170], color, { enter }),
    text(`${name} initials`, [x, y, 170, 170], initials, {
      font: "manrope",
      size: 66,
      weight: 800,
      color: "#FFFFFF",
      align: "center",
      valign: "center",
      enter,
    }),
    text(name, [x + 205, y + 18, width - 205, 76], name, {
      font: "manrope",
      size: 56,
      weight: 800,
      color: "#14171F",
      enter,
    }),
    text(`${name} role`, [x + 205, y + 94, width - 205, 60], role, {
      font: "manrope",
      size: 40,
      weight: 500,
      color: "#565C6B",
      enter,
    }),
  ];
};

const holidays: [string, string][] = [
  ["Thu, Dec 24", "9 am – 1 pm"],
  ["Fri, Dec 25", "Closed"],
  ["Sat, Dec 26", "10 am – 5 pm"],
  ["Thu, Dec 31", "9 am – 3 pm"],
  ["Fri, Jan 1", "Closed"],
];
const holidayRows = (width: number) => [
  {
    name: "Date",
    x: 0,
    width: width * 0.52,
    values: holidays.map(([date]) => date),
    font: "dm-sans" as const,
    size: 62,
    weight: 700 as const,
    color: "#F9EAD0",
  },
  {
    name: "Hours",
    x: width * 0.52,
    width: width * 0.48,
    values: holidays.map(([, time]) => time),
    font: "dm-sans" as const,
    size: 62,
    weight: 500 as const,
    color: "#F9EAD0",
    align: "right" as const,
  },
];

export const information: TemplateDesign[] = [
  {
    id: "building-directory",
    category: "information",
    landscape: {
      background: "#15171C",
      layers: [
        text("Headline", [110, 80, 1300, 170], "Directory", {
          font: "manrope",
          size: 128,
          weight: 800,
          color: "#FFFFFF",
          enter: ["fade", 0],
        }),
        ...floors.flatMap((item, index) =>
          floor(110, 290 + index * 180, 1700, 180, item, 200 + index * 120),
        ),
      ],
    },
    portrait: {
      background: "#15171C",
      layers: [
        text("Headline", [80, 120, 920, 170], "Directory", {
          font: "manrope",
          size: 140,
          weight: 800,
          color: "#FFFFFF",
          enter: ["fade", 0],
        }),
        ...floors.flatMap((item, index) =>
          floor(80, 420 + index * 340, 920, 340, item, 200 + index * 120),
        ),
      ],
    },
  },
  {
    id: "opening-hours",
    category: "information",
    landscape: {
      background: "#CFE6D6",
      layers: [
        text("Headline", [110, 230, 820, 520], "We’re\nopen", {
          font: "outfit",
          size: 240,
          weight: 800,
          color: forest,
          leading: 0.98,
          enter: ["slide-up", 0],
        }),
        text(
          "Details",
          [118, 790, 700, 160],
          "Last entry is 30 minutes before we close.",
          {
            font: "outfit",
            size: 50,
            weight: 500,
            color: "#2D6650",
            leading: 1.3,
            enter: ["fade", 500],
          },
        ),
        ...hoursCard(920, 100, 890),
      ],
    },
    portrait: {
      background: "#CFE6D6",
      layers: [
        text("Headline", [80, 130, 920, 520], "We’re\nopen", {
          font: "outfit",
          size: 240,
          weight: 800,
          color: forest,
          leading: 0.98,
          enter: ["slide-up", 0],
        }),
        ...hoursCard(80, 740, 920),
        text(
          "Details",
          [90, 1680, 900, 140],
          "Last entry is 30 minutes before we close.",
          {
            font: "outfit",
            size: 50,
            weight: 500,
            color: "#2D6650",
            leading: 1.3,
            enter: ["fade", 500],
          },
        ),
      ],
    },
  },
  {
    id: "room-schedule",
    category: "information",
    landscape: {
      background: "#FFFFFF",
      layers: [
        box("Panel", [0, 0, 680, 1080], "#4B2A8C", { fixed: true }),
        text("Label", [90, 100, 520, 60], "Meeting room", {
          font: "figtree",
          size: 44,
          weight: 600,
          color: "#D6C4FF",
        }),
        text("Room", [86, 170, 540, 420], "Maple\nRoom", {
          font: "figtree",
          size: 170,
          weight: 800,
          color: "#FFFFFF",
          leading: 1.02,
          enter: ["slide-up", 0],
        }),
        text(
          "Details",
          [90, 830, 520, 150],
          "Seats 12. Book a time\nat the front desk.",
          {
            font: "figtree",
            size: 42,
            weight: 500,
            color: "#D6C4FF",
            leading: 1.35,
            valign: "bottom",
          },
        ),
        text("Day", [780, 96, 1040, 90], "Today", {
          font: "figtree",
          size: 68,
          weight: 800,
          color: "#24123F",
        }),
        ...rows([780, 220, 1040], 152, roomBookings(1040), {
          rule: "#E3DBF2",
        }),
      ],
    },
    portrait: {
      background: "#FFFFFF",
      layers: [
        box("Panel", [0, 0, 1080, 680], "#4B2A8C", { fixed: true }),
        text("Label", [80, 100, 900, 60], "Meeting room", {
          font: "figtree",
          size: 46,
          weight: 600,
          color: "#D6C4FF",
        }),
        text("Room", [74, 170, 940, 250], "Maple Room", {
          font: "figtree",
          size: 150,
          weight: 800,
          color: "#FFFFFF",
          leading: 1.1,
          enter: ["slide-up", 0],
        }),
        text(
          "Details",
          [80, 480, 900, 120],
          "Seats 12. Book a time at the front desk.",
          {
            font: "figtree",
            size: 44,
            weight: 500,
            color: "#D6C4FF",
            valign: "bottom",
          },
        ),
        text("Day", [80, 760, 900, 90], "Today", {
          font: "figtree",
          size: 72,
          weight: 800,
          color: "#24123F",
        }),
        ...rows([80, 880, 920], 180, roomBookings(920), { rule: "#E3DBF2" }),
      ],
    },
  },
  {
    id: "way-in",
    category: "information",
    landscape: {
      background: "#0B3D91",
      layers: [
        ...direction(110, 90, 1700, "Reception", 180, 0),
        ...direction(110, 390, 1700, "Gym and pool", 0, 150),
        ...direction(110, 690, 1700, "Classrooms 1 to 12", 270, 300),
      ],
    },
    portrait: {
      background: "#0B3D91",
      layers: [
        ...direction(80, 160, 920, "Reception", 180, 0),
        ...direction(80, 710, 920, "Gym and pool", 0, 150),
        ...direction(80, 1260, 920, "Classrooms\n1 to 12", 270, 300),
      ],
    },
  },
  {
    id: "sort-your-waste",
    category: "information",
    landscape: {
      background: "#F4F1E8",
      layers: waste.flatMap((bin, index) =>
        wasteBin([index * 640, 0, 640, 1080], bin, index * 150),
      ),
    },
    portrait: {
      background: "#F4F1E8",
      layers: waste.flatMap((bin, index) =>
        wasteBin([0, index * 640, 1080, 640], bin, index * 150),
      ),
    },
  },
  {
    id: "class-timetable",
    category: "information",
    landscape: {
      background: "#101820",
      layers: [
        text("Headline", [100, 60, 1300, 150], "Classes this week", {
          font: "barlow-condensed",
          size: 124,
          weight: 800,
          color: "#FFFFFF",
          enter: ["fade", 0],
        }),
        text("Place", [1400, 100, 420, 80], "Studio A", {
          font: "barlow-condensed",
          size: 60,
          weight: 500,
          color: "#8FA3B5",
          align: "right",
        }),
        ...classes.flatMap(([weekday, items], index) =>
          classDay(100 + index * 348, 250, weekday, items, index),
        ),
      ],
    },
  },
  {
    id: "holiday-hours",
    category: "information",
    landscape: {
      background: "#7A1424",
      layers: [
        text("Headline", [110, 120, 720, 460], "Holiday\nhours", {
          font: "fraunces",
          size: 180,
          weight: 600,
          color: "#F9EAD0",
          leading: 1.02,
          enter: ["slide-up", 0],
        }),
        text(
          "Details",
          [116, 780, 640, 180],
          "Regular hours start again on Saturday, January 2.",
          {
            font: "dm-sans",
            size: 50,
            weight: 500,
            color: "#E9B08F",
            leading: 1.3,
            valign: "bottom",
          },
        ),
        ...rows([860, 110, 950], 172, holidayRows(950), { rule: "#A34A54" }),
      ],
    },
    portrait: {
      background: "#7A1424",
      layers: [
        text("Headline", [80, 140, 920, 460], "Holiday\nhours", {
          font: "fraunces",
          size: 200,
          weight: 600,
          color: "#F9EAD0",
          leading: 1.02,
          enter: ["slide-up", 0],
        }),
        ...rows([80, 690, 920], 180, holidayRows(920), { rule: "#A34A54" }),
        text(
          "Details",
          [80, 1660, 920, 160],
          "Regular hours start again on Saturday, January 2.",
          {
            font: "dm-sans",
            size: 50,
            weight: 500,
            color: "#E9B08F",
            leading: 1.3,
            valign: "bottom",
          },
        ),
      ],
    },
  },
  {
    id: "bus-times",
    category: "information",
    landscape: {
      background: "#17191C",
      layers: [
        box("Panel", [0, 0, 1920, 230], "#FFC400", { fixed: true }),
        text("Headline", [100, 0, 1100, 230], "Buses today", {
          font: "barlow-condensed",
          size: 150,
          weight: 800,
          color: "#17191C",
          valign: "center",
        }),
        text("Place", [1200, 0, 620, 230], "North loop", {
          font: "barlow-condensed",
          size: 76,
          weight: 700,
          color: "#17191C",
          align: "right",
          valign: "center",
        }),
        ...rows([100, 255, 1720], 158, busRows(1720), { rule: "#3A3E44" }),
      ],
    },
    portrait: {
      background: "#17191C",
      layers: [
        box("Panel", [0, 0, 1080, 420], "#FFC400", { fixed: true }),
        text("Headline", [80, 90, 920, 180], "Buses today", {
          font: "barlow-condensed",
          size: 170,
          weight: 800,
          color: "#17191C",
          leading: 1,
        }),
        text("Place", [84, 280, 920, 90], "North loop", {
          font: "barlow-condensed",
          size: 72,
          weight: 700,
          color: "#17191C",
        }),
        ...rows([80, 470, 920], 270, busRows(920), { rule: "#3A3E44" }),
      ],
    },
  },
  {
    id: "staff-directory",
    category: "information",
    landscape: {
      background: "#F1F2F6",
      layers: [
        text("Headline", [110, 80, 1700, 170], "Who to ask", {
          font: "manrope",
          size: 132,
          weight: 800,
          color: "#14171F",
          enter: ["fade", 0],
        }),
        ...staff.flatMap((one, index) =>
          person(
            [110 + (index % 2) * 880, 320 + Math.floor(index / 2) * 235, 820],
            one,
            index,
          ),
        ),
      ],
    },
    portrait: {
      background: "#F1F2F6",
      layers: [
        text("Headline", [80, 120, 920, 180], "Who to ask", {
          font: "manrope",
          size: 144,
          weight: 800,
          color: "#14171F",
          enter: ["fade", 0],
        }),
        ...staff.flatMap((one, index) =>
          person([80, 370 + index * 245, 920], one, index),
        ),
      ],
    },
  },
];
