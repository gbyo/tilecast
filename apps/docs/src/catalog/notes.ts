/**
 * What the website says about a Widget or a plugin beyond its manifest: what
 * people use it for, which Data Sources suit it, and where to read more.
 * Catalog tests keep every entry pointed at something that exists.
 */

export interface DocLink {
  label: string;
  /** A path on this website. */
  href: string;
}

export interface WidgetNotes {
  /** What people put it on a screen for. */
  uses: readonly string[];
  /** IDs of the Data Sources people usually connect, best first. */
  sources?: readonly string[];
  /** When a source is optional, explain when to connect one. */
  optionalDataSetup?: string;
  guides?: readonly DocLink[];
}

/** Guides of plugins that publish none of their own, as docs slugs. */
export const pluginGuides: Readonly<Record<string, string>> = {
  forms: "studio/review-and-forms",
};

const calendarGuide = {
  label: "Show a calendar on a TV",
  href: "/guides/calendar-display/",
};

const dashboardGuide = {
  label: "Show a dashboard on a TV",
  href: "/guides/tv-dashboard/",
};

export const widgetNotes: Readonly<Record<string, WidgetNotes>> = {
  clock: {
    uses: [
      "The time in a lobby, hallway, or waiting room",
      "World clocks for an office that works across time zones",
      "A clock in the corner of a Layout",
    ],
    guides: [
      {
        label: "Choose a Clock style",
        href: "/studio/widgets/#choose-a-clock-style",
      },
    ],
  },
  countdown: {
    uses: [
      "Days until graduation, a launch, or opening day",
      "The minutes left before a service or class starts",
      "Days since an event, such as a safety record",
    ],
    guides: [
      {
        label: "Countdown recurrence",
        href: "/studio/widgets/#countdown-recurrence",
      },
      {
        label: "Countdown appearance",
        href: "/studio/widgets/#countdown-appearance",
      },
    ],
  },
  "qr-code": {
    uses: [
      "A link to a sign-up form or menu",
      "A donation page beside an appeal",
      "Guest Wi-Fi or event details to open on a phone",
    ],
    guides: [
      {
        label: "Use QR codes on signage",
        href: "/guides/qr-code-digital-signage/",
      },
    ],
  },
  text: {
    uses: [
      "A welcome message or notice",
      "A heading above other content in a Layout",
      "A short reminder between Playlist items",
    ],
    guides: [
      { label: "Make a welcome screen", href: "/guides/welcome-screen/" },
    ],
  },
  agenda: {
    uses: [
      "Today's events in a church, library, or community center",
      "What is on now and what comes next in a room",
      "A school bell schedule, with the Schedule board style",
    ],
    sources: ["calendar", "events", "google-sheet", "manual"],
    guides: [calendarGuide],
  },
  "bell_schedule_bell-schedule": {
    uses: [
      "The current class and the time left, in a hallway or a commons",
      "The next bell between classes",
      "The day's periods in a front office, including days that run late",
    ],
  },
  "now_serving_now-serving": {
    uses: [
      "The next number at a front office or a service desk",
      "One row for each window at a pharmacy, clinic, or permit office",
      "Order numbers at a pickup counter",
    ],
  },
  "alert-banner": {
    uses: [
      "A closing or delay across the top of a screen",
      "A severe weather message above normal content",
      "A short safety notice that must stay visible",
    ],
    sources: ["emergency-message", "status-message"],
  },
  "calendar-grid": {
    uses: [
      "This month's events in a school or church lobby",
      "The week's bookings outside a room",
      "A wall calendar with no Data Source at all",
    ],
    sources: ["calendar", "events", "google-sheet", "manual"],
    guides: [calendarGuide],
  },
  celebrations: {
    uses: [
      "Staff birthdays in a break room",
      "Work anniversaries on an office screen",
      "A welcome for someone in their first week",
    ],
    sources: ["celebrations", "google-sheet", "csv", "manual"],
  },
  "daily-quote": {
    uses: [
      "A thought for the day in a classroom",
      "A daily fact in a waiting room",
      "Your own list of tips or verses, one each day",
    ],
    sources: ["manual", "google-sheet", "csv"],
  },
  departures: {
    uses: [
      "The next buses from the stop outside",
      "Trains and platforms in a hotel or campus lobby",
      "A shuttle timetable kept in a spreadsheet",
    ],
    sources: ["transit", "google-sheet", "csv", "manual"],
  },
  "opening-hours": {
    uses: [
      "Hours beside the front door of a shop or library",
      "Holiday closures, listed ahead of time",
      "Office hours outside a reception desk",
    ],
    sources: ["opening-hours", "google-sheet", "csv", "manual"],
  },
  directory: {
    uses: [
      "Tenants by floor in a building lobby",
      "Staff by department in a school office",
      "Rooms and who to call for each one",
    ],
    sources: ["directory-entries", "google-sheet", "csv", "manual"],
    guides: [
      {
        label: "Build a digital directory",
        href: "/guides/digital-building-directory/",
      },
    ],
  },
  wifi: {
    uses: [
      "Guest Wi-Fi in a lobby or café",
      "The visitor network in a meeting room",
      "Library Wi-Fi beside opening hours",
    ],
  },
  "word-clock": {
    uses: [
      "A clock that suits a lobby or a reading room",
      "Telling time in a Spanish or French class",
    ],
  },
  "event-scroller": {
    uses: [
      "A season of games on a gym or front-office screen",
      "A long list of meetings or services on one board",
      "A rail of upcoming events along the bottom of a Layout",
    ],
    sources: ["calendar", "events", "google-sheet", "manual"],
    guides: [
      {
        label: "Show a scrolling event board",
        href: "/studio/widgets/#show-a-scrolling-event-board",
      },
      calendarGuide,
    ],
  },
  news: {
    uses: [
      "Headlines from a news outlet in a waiting area",
      "Posts from your organization's own site",
      "Campus or city news between announcements",
    ],
    sources: ["feed"],
    guides: [
      {
        label: "Show an RSS feed on a screen",
        href: "/guides/rss-feed-digital-signage/",
      },
    ],
  },
  status: {
    uses: [
      "Open or closed at a front desk",
      "School status on a delay or closing day",
      "The state of a service or facility",
    ],
    sources: ["status-message", "todays-hours"],
  },
  weather: {
    uses: [
      "Today's conditions in a lobby",
      "The week's forecast for outdoor staff",
      "A weather panel beside announcements",
    ],
    sources: ["weather"],
    guides: [
      {
        label: "Show the weather on a screen",
        href: "/guides/weather-digital-signage/",
      },
    ],
  },
  timeline: {
    uses: [
      "Milestones of a building project",
      "The history of an organization on a lobby screen",
      "Dates and deadlines of a campaign",
    ],
    sources: ["events", "google-sheet", "manual", "csv"],
  },
  cards: {
    uses: [
      "Staff, students, or members with a picture and a title",
      "Shout-outs and recognition",
      "Announcements that each stand on their own",
    ],
    sources: ["shout-outs", "directory-entries", "announcements", "form"],
  },
  chart: {
    uses: [
      "Sales, attendance, or donations by month",
      "Sensor or air-quality readings over time",
      "A comparison of up to four groups",
    ],
    sources: ["google-sheet", "csv", "json", "air_quality"],
    guides: [
      {
        label: "Chart values and axes",
        href: "/studio/widgets/#chart-values-and-axes",
      },
    ],
  },
  list: {
    uses: [
      "A building or department directory",
      "Announcements in order of importance",
      "A roster or a short schedule",
    ],
    sources: ["announcements", "directory-entries", "google-sheet", "manual"],
    guides: [
      {
        label: "Build a digital directory",
        href: "/guides/digital-building-directory/",
      },
    ],
  },
  menu: {
    uses: [
      "A café or concession menu with prices",
      "A lunch menu by day",
      "A price list for services",
    ],
    sources: ["menu-items", "google-sheet", "manual"],
    guides: [
      {
        label: "Build a restaurant menu board",
        href: "/guides/restaurant-menu-board/",
      },
    ],
  },
  metric: {
    uses: [
      "One number that a team watches",
      "Up to six values side by side",
      "A count against a capacity",
    ],
    sources: ["occupancy-count", "google-sheet", "json"],
  },
  progress: {
    uses: [
      "A fundraising goal",
      "Progress toward a reading or safety target",
      "How full a space is",
    ],
    sources: ["fundraising-goal", "occupancy-count", "google-sheet"],
  },
  spotlight: {
    uses: [
      "An employee, student, or volunteer of the month",
      "A featured event or book",
      "One announcement at full size",
    ],
    sources: ["shout-outs", "announcements", "form"],
  },
  table: {
    uses: [
      "Bus or train departures",
      "Scores and standings",
      "A timetable people read across",
    ],
    sources: ["google-sheet", "csv", "transit", "manual"],
    guides: [
      {
        label: "Show a Google Sheet on a screen",
        href: "/guides/google-sheets-digital-signage/",
      },
    ],
  },
  ticker: {
    uses: [
      "Headlines along the bottom of a screen",
      "Closings and delays",
      "Short reminders that don't interrupt other content",
    ],
    sources: ["announcements", "feed", "closures", "google-sheet"],
  },
  menu_board_menu: {
    uses: [
      "A café counter menu that matches the register",
      "A menu that marks sold-out items on its own",
      "Pictures beside featured items",
    ],
  },
  "room_sign_room-sign": {
    uses: [
      "A sign beside a meeting room door",
      "One lobby screen with a sign for each room",
      "Whether a study or practice room is free",
    ],
  },
  website: {
    optionalDataSetup:
      "if the web address uses Data Source values, enable URL variables and choose a Data Source.",
    uses: [
      "A page your organization already publishes",
      "An internal dashboard with a public address",
      "A map or booking page",
    ],
    guides: [
      { label: "Website Apps", href: "/website-content/" },
      {
        label: "Show a website on a TV",
        href: "/guides/website-on-tv-digital-signage/",
      },
    ],
  },
  youtube: {
    uses: [
      "A video or a playlist in a lobby",
      "A live stream of a service or event",
      "Training clips on a loop",
    ],
  },
  grafana: {
    uses: ["Service health on a team wall", "Sensor and building dashboards"],
    guides: [dashboardGuide],
  },
  "power-bi": {
    uses: [
      "A published report on an office screen",
      "Sales or service numbers",
    ],
    guides: [dashboardGuide],
  },
  "tableau-public": {
    uses: ["A public visualization in a lobby", "Open data on a civic screen"],
  },
  "looker-studio": {
    uses: ["A website or campaign report", "Team numbers on an office screen"],
    guides: [dashboardGuide],
  },
  airtable: {
    uses: ["A shared project view", "A list of events or inventory"],
  },
  smartsheet: {
    uses: ["A project schedule on a site screen", "A published dashboard"],
  },
  canva: {
    uses: ["A poster your team edits in Canva", "A slideshow from a template"],
    guides: [
      {
        label: "Add a Canva design",
        href: "/website-content/#add-a-canva-design",
      },
    ],
  },
  "google-sheets-display": {
    uses: [
      "A spreadsheet as it looks in Google Sheets",
      "A shared sign-up list",
    ],
    guides: [
      {
        label: "Show a Google Sheet on a screen",
        href: "/guides/google-sheets-digital-signage/",
      },
    ],
  },
  "google-slides": {
    uses: ["Announcements your team edits in Slides", "A looping presentation"],
    guides: [
      {
        label: "Show slides on a TV",
        href: "/guides/presentation-slides-on-tv/",
      },
    ],
  },
};
