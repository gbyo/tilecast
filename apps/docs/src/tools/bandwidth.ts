import {
  formatData,
  formatDuration,
  formatNumber,
  formatRate,
  num,
  type Metric,
  type Note,
  type Tool,
} from "./model.ts";

const WEEKS_PER_MONTH = 52 / 12;

export const bandwidth: Tool = {
  id: "bandwidth",
  title: "bandwidth calculator",
  groups: [
    {
      title: "Downloaded content",
      fields: [
        {
          kind: "number",
          id: "screens",
          label: "Screens",
          help: "Players that download the content, at this site or across the whole fleet.",
          default: 20,
          min: 1,
          max: 100000,
          step: 1,
          integer: true,
        },
        {
          kind: "number",
          id: "updateSize",
          label: "Size of each update",
          help: "New or changed media each screen downloads. For a first installation, enter the whole presentation.",
          unit: "MB",
          default: 200,
          min: 0,
          max: 1000000,
          step: 1,
        },
        {
          kind: "number",
          id: "updatesPerWeek",
          label: "Updates per week",
          default: 3,
          min: 0,
          max: 1000,
          step: 1,
        },
      ],
    },
    {
      title: "Live streams",
      fields: [
        {
          kind: "number",
          id: "streams",
          label: "Screens streaming at the same time",
          help: "Live video, such as a broadcast or camera feed, that plays while it downloads. Enter 0 if every screen plays downloaded files.",
          default: 0,
          min: 0,
          max: 100000,
          step: 1,
          integer: true,
        },
        {
          kind: "number",
          id: "additionalStreams",
          label: "Additional screens streaming in other shifts",
          help: "Count each streaming screen beyond the peak simultaneous count once. Enter 0 if the same screens stream throughout the day.",
          default: 0,
          min: 0,
          max: 100000,
          step: 1,
          integer: true,
          when: (values) => (values.streams as number) > 0,
        },
        {
          kind: "number",
          id: "bitrate",
          label: "Stream bitrate",
          help: "1080p streams are often 4 to 8 Mbit/s. 4K streams are often 15 to 25 Mbit/s.",
          unit: "Mbit/s",
          default: 6,
          min: 0.1,
          max: 200,
          step: 0.1,
          when: (values) => (values.streams as number) > 0,
        },
        {
          kind: "number",
          id: "streamHours",
          label: "Streaming hours per screen per day",
          unit: "h",
          default: 8,
          min: 0,
          max: 24,
          step: 0.5,
          when: (values) => (values.streams as number) > 0,
        },
        {
          kind: "number",
          id: "streamDays",
          label: "Streaming days per week",
          default: 5,
          min: 0,
          max: 7,
          step: 1,
          integer: true,
          when: (values) => (values.streams as number) > 0,
        },
      ],
    },
    {
      title: "Connection",
      fields: [
        {
          kind: "number",
          id: "link",
          label: "Connection speed",
          help: "The slowest link the content crosses: the server's upload speed, or a site's download speed.",
          unit: "Mbit/s",
          default: 50,
          min: 0.1,
          max: 100000,
          step: 0.1,
        },
        {
          kind: "number",
          id: "share",
          label: "Share available for signage",
          help: "Leave room for everything else that uses the same connection.",
          unit: "%",
          default: 50,
          min: 1,
          max: 100,
          step: 1,
        },
      ],
    },
  ],
  calculate(values) {
    const screens = num(values, "screens");
    const updateMb = num(values, "updateSize");
    const updatesPerWeek = num(values, "updatesPerWeek");
    const streams = num(values, "streams");
    const usableMbps = (num(values, "link") * num(values, "share")) / 100;

    const perUpdateMb = updateMb * screens;
    const updateSeconds = (perUpdateMb * 8) / usableMbps;
    const downloadsPerMonthMb = perUpdateMb * updatesPerWeek * WEEKS_PER_MONTH;

    const streamMbps = streams > 0 ? streams * num(values, "bitrate") : 0;
    const streamingScreens =
      streams > 0 ? streams + num(values, "additionalStreams") : 0;
    const streamSecondsPerMonth =
      streams > 0
        ? num(values, "streamHours") *
          3600 *
          num(values, "streamDays") *
          WEEKS_PER_MONTH
        : 0;
    const streamPerMonthMb =
      (streamingScreens * num(values, "bitrate") * streamSecondsPerMonth) / 8;
    // Downloads share the connection with any streams that are playing.
    // Arithmetic on decimal bitrates can leave an infinitesimal residual
    // when streams exactly fill the connection. Treat roundoff as zero,
    // without rounding away real remaining capacity.
    const difference = usableMbps - streamMbps;
    const tolerance = Math.max(usableMbps, streamMbps) * Number.EPSILON * 4;
    const spareForDownloads =
      Math.abs(difference) <= tolerance ? 0 : difference;

    const notes: Note[] = [];
    if (spareForDownloads < 0) {
      notes.push({
        tone: "warning",
        text: `The streams need ${formatRate(streamMbps)}, more than the ${formatRate(usableMbps)} available for signage. Streams will stall. Reduce the number of streaming screens or the bitrate, or play downloaded copies instead.`,
      });
    } else if (streamMbps > 0 && spareForDownloads < usableMbps * 0.25) {
      notes.push({
        tone: "warning",
        text: `While the streams play, only ${formatRate(spareForDownloads)} is left for downloads. Schedule large updates outside streaming hours.`,
      });
    }
    if (updateSeconds > 3600) {
      notes.push({
        tone: "info",
        text: "An update takes more than an hour to reach every screen. Publish large changes outside opening hours, stagger them by site, or make the media files smaller.",
      });
    }
    notes.push({
      tone: "info",
      text: "These are minimum times from the connection speed. Retries, other traffic, and server load make real transfers slower. Players that cache content download each file once; each streaming screen receives its own copy of the stream.",
    });

    const headline: Metric[] = [
      {
        label:
          streams > 0
            ? "Update time without streams"
            : "One update reaches every screen in",
        value: formatDuration(updateSeconds),
        detail: `${formatData(perUpdateMb)} at ${formatRate(usableMbps)}`,
      },
      {
        label: "Data per month",
        value: formatData(downloadsPerMonthMb + streamPerMonthMb),
        detail: streams > 0 ? "Downloads and streams" : "Downloads",
      },
    ];
    if (streams > 0) {
      headline.push({
        label: "Bandwidth for streams",
        value: formatRate(streamMbps),
        detail: `${formatNumber(streams)} × ${formatRate(num(values, "bitrate"))}`,
      });
    }

    return {
      headline,
      sections: [
        {
          title: "Monthly data",
          table: {
            caption:
              "Data transferred in an average month of 4.33 weeks. Stream figures include all streaming screens, even in different shifts.",
            columns: ["Traffic", "Per month", "Per screen"],
            rows: [
              [
                "Content downloads",
                formatData(downloadsPerMonthMb),
                formatData(downloadsPerMonthMb / screens),
              ],
              ...(streams > 0
                ? [
                    [
                      "Live streams",
                      formatData(streamPerMonthMb),
                      formatData(streamPerMonthMb / streamingScreens),
                    ],
                  ]
                : []),
            ],
            total:
              streams > 0
                ? [
                    "Total",
                    formatData(downloadsPerMonthMb + streamPerMonthMb),
                    "—",
                  ]
                : undefined,
          },
        },
        {
          title: "Connection",
          metrics: [
            ...(streams > 0
              ? [
                  {
                    label: "Update time while streams play",
                    value:
                      perUpdateMb === 0
                        ? formatDuration(0)
                        : spareForDownloads > 0
                          ? formatDuration(
                              (perUpdateMb * 8) / spareForDownloads,
                            )
                          : "No bandwidth left for downloads",
                    detail:
                      spareForDownloads > 0
                        ? `${formatRate(spareForDownloads)} available for downloads`
                        : undefined,
                  },
                ]
              : []),
            { label: "Available for signage", value: formatRate(usableMbps) },
            {
              label: "Data in each update, all screens",
              value: formatData(perUpdateMb),
            },
          ],
        },
      ],
      notes,
    };
  },
};
