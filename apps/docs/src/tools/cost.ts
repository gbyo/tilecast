import {
  formatMoney,
  formatNumber,
  num,
  type NumberField,
  type Note,
  type Tool,
} from "./model.ts";

const HOURS_PER_YEAR = 8760;
const WEEKS_PER_YEAR = 365 / 7;

const money = (
  id: string,
  label: string,
  value: number,
  help?: string,
): NumberField => ({
  kind: "number",
  id,
  label,
  help,
  default: value,
  min: 0,
  max: 100_000_000,
  step: 0.01,
});

const watts = (
  id: string,
  label: string,
  value: number,
  help?: string,
): NumberField => ({
  kind: "number",
  id,
  label,
  help,
  unit: "W",
  default: value,
  min: 0,
  max: 10000,
  step: 0.1,
});

export const cost: Tool = {
  id: "cost",
  title: "digital signage cost calculator",
  groups: [
    {
      title: "Fleet",
      fields: [
        {
          kind: "number",
          id: "screens",
          label: "Screens",
          default: 10,
          min: 1,
          max: 100000,
          step: 1,
          integer: true,
        },
        {
          kind: "number",
          id: "years",
          label: "Years to compare",
          help: "How long you expect to keep the hardware.",
          default: 5,
          min: 1,
          max: 20,
          step: 1,
          integer: true,
        },
      ],
    },
    {
      title: "Hardware per screen",
      fields: [
        money("display", "Display", 450, "Enter 0 for a TV you already own."),
        money(
          "player",
          "Player device",
          120,
          "A media player, mini PC, or nothing if the display runs the Player itself.",
        ),
        money("mount", "Mount and cabling", 80),
        money("install", "Installation labor", 60),
      ],
    },
    {
      title: "Software and hosting",
      fields: [
        money(
          "subscription",
          "Software fee per screen per month",
          0,
          "Enter a hosted service's price to compare. Self-hosted software such as Tilecast has no per-screen fee.",
        ),
        money(
          "server",
          "Server hardware",
          500,
          "One-time cost. Enter 0 if the server runs on a computer you already have or if a hosted service includes it.",
        ),
        money(
          "hosting",
          "Hosting and network per month",
          0,
          "A cloud server, domain, or extra connection used only for signage.",
        ),
      ],
    },
    {
      title: "Electricity",
      fields: [
        watts(
          "displayWatts",
          "Display power when on",
          90,
          "The rating label or specification sheet gives typical power. A 55-inch LED TV often uses 60 to 120 W.",
        ),
        watts("standbyWatts", "Display power in standby", 0.5),
        watts(
          "playerWatts",
          "Player power",
          8,
          "Players usually stay on all day, even while the display is off.",
        ),
        watts("serverWatts", "Server power", 25),
        {
          kind: "number",
          id: "hoursPerDay",
          label: "Display hours per day",
          unit: "h",
          default: 12,
          min: 0,
          max: 24,
          step: 0.5,
        },
        {
          kind: "number",
          id: "daysPerWeek",
          label: "Display days per week",
          default: 7,
          min: 0,
          max: 7,
          step: 1,
          integer: true,
        },
        {
          kind: "number",
          id: "price",
          label: "Electricity price per kWh",
          default: 0.15,
          min: 0,
          max: 10,
          step: 0.001,
        },
      ],
    },
    {
      title: "Upkeep",
      fields: [
        {
          kind: "number",
          id: "adminHours",
          label: "Staff time per month",
          help: "Updates, checks, and fixing screens. Not content creation.",
          unit: "h",
          default: 2,
          min: 0,
          max: 10000,
          step: 0.5,
        },
        money("hourlyRate", "Staff cost per hour", 30),
        {
          kind: "number",
          id: "replacement",
          label: "Replacements per year",
          help: "Hardware budget for failed displays and Players, as a share of their price.",
          unit: "%",
          default: 5,
          min: 0,
          max: 100,
          step: 0.5,
        },
      ],
    },
  ],
  calculate(values) {
    const screens = num(values, "screens");
    const years = num(values, "years");
    const display = num(values, "display");
    const player = num(values, "player");
    const server = num(values, "server");

    const hardware = screens * (display + player);
    const installation =
      screens * (num(values, "mount") + num(values, "install"));
    const upfront = hardware + installation + server;

    const onHours =
      num(values, "hoursPerDay") * num(values, "daysPerWeek") * WEEKS_PER_YEAR;
    const screenKwh =
      (num(values, "displayWatts") * onHours +
        num(values, "standbyWatts") * (HOURS_PER_YEAR - onHours) +
        num(values, "playerWatts") * HOURS_PER_YEAR) /
      1000;
    const serverKwh = (num(values, "serverWatts") * HOURS_PER_YEAR) / 1000;
    const kwh = screenKwh * screens + serverKwh;
    const electricity = kwh * num(values, "price");
    const software = num(values, "subscription") * 12 * screens;
    const hosting = num(values, "hosting") * 12;
    const staff = num(values, "adminHours") * 12 * num(values, "hourlyRate");
    const replacements =
      (num(values, "replacement") / 100) * (hardware + server);
    const yearly = electricity + software + hosting + staff + replacements;
    const total = upfront + yearly * years;
    const perScreenMonth = total / (screens * years * 12);

    const row = (label: string, once: number, perYear: number) => [
      label,
      formatMoney(once),
      formatMoney(perYear),
      formatMoney(once + perYear * years),
    ];

    const notes: Note[] = [
      {
        tone: "info",
        text: "Enter every price in the same currency. The results have no currency symbol, and they exclude taxes, financing, and the time spent making content.",
      },
    ];
    if (software > 0 && total > 0) {
      notes.push({
        tone: "info",
        text: `Software fees are ${formatNumber((software * years * 100) / total)}% of the total over ${years} ${years === 1 ? "year" : "years"}.`,
      });
    }

    return {
      headline: [
        {
          label: `Total over ${years} ${years === 1 ? "year" : "years"}`,
          value: formatMoney(total),
        },
        { label: "Per screen per month", value: formatMoney(perScreenMonth) },
        {
          label: "Up front",
          value: formatMoney(upfront),
          detail: `Then ${formatMoney(yearly)} per year`,
        },
      ],
      sections: [
        {
          title: "Cost breakdown",
          table: {
            caption: `Costs for ${formatNumber(screens)} ${screens === 1 ? "screen" : "screens"}.`,
            columns: [
              "Cost",
              "Up front",
              "Per year",
              `${years} ${years === 1 ? "year" : "years"}`,
            ],
            rows: [
              row("Displays and Players", hardware, 0),
              row("Mounting and installation", installation, 0),
              row("Server", server, 0),
              row("Software fees", 0, software),
              row("Hosting and network", 0, hosting),
              row("Electricity", 0, electricity),
              row("Staff time", 0, staff),
              row("Replacements", 0, replacements),
            ],
            total: row("Total", upfront, yearly),
          },
        },
        {
          title: "Electricity",
          metrics: [
            {
              label: "Each screen and Player",
              value: `${formatNumber(screenKwh)} kWh per year`,
            },
            {
              label: "Whole fleet with server",
              value: `${formatNumber(kwh)} kWh per year`,
            },
          ],
        },
      ],
      notes,
    };
  },
};
