import { formatData, num, type Note, type Tool } from "./model.ts";

const CONVERTED_SHARE: Record<string, number> = { all: 1, half: 0.5, none: 0 };

export const storage: Tool = {
  id: "storage",
  title: "storage calculator",
  groups: [
    {
      title: "Media library",
      fields: [
        {
          kind: "number",
          id: "images",
          label: "Images",
          default: 300,
          min: 0,
          max: 1000000,
          step: 1,
          integer: true,
        },
        {
          kind: "number",
          id: "imageSize",
          label: "Average image size",
          help: "A 1920 × 1080 JPEG is often 0.5 to 2 MB.",
          unit: "MB",
          default: 1.5,
          min: 0.01,
          max: 1000,
          step: 0.01,
          when: (values) => (values.images as number) > 0,
        },
        {
          kind: "number",
          id: "videos",
          label: "Videos",
          default: 40,
          min: 0,
          max: 1000000,
          step: 1,
          integer: true,
        },
        {
          kind: "number",
          id: "videoMinutes",
          label: "Average video length",
          unit: "min",
          default: 1,
          min: 0.05,
          max: 1000,
          step: 0.05,
          when: (values) => (values.videos as number) > 0,
        },
        {
          kind: "number",
          id: "videoBitrate",
          label: "Video bitrate",
          help: "1080p H.264 video is often 5 to 10 Mbit/s. 4K is often 20 to 40 Mbit/s.",
          unit: "Mbit/s",
          default: 8,
          min: 0.1,
          max: 500,
          step: 0.1,
          when: (values) => (values.videos as number) > 0,
        },
      ],
    },
    {
      title: "Server",
      fields: [
        {
          kind: "choice",
          id: "converted",
          label: "Videos with a separate playback copy",
          help: "Many servers keep the original upload and convert a copy for playback. Tilecast reuses the original when it already matches the playback format.",
          default: "all",
          options: [
            { value: "all", label: "Every video" },
            { value: "half", label: "About half" },
            { value: "none", label: "None" },
          ],
          display: "radio",
        },
        {
          kind: "number",
          id: "growth",
          label: "Growth to plan for",
          help: "How much the library will grow before you replace the disk.",
          unit: "%",
          default: 100,
          min: 0,
          max: 2000,
          step: 5,
        },
        {
          kind: "number",
          id: "backups",
          label: "Full backups kept on the same disk",
          help: "Backups that include media, such as Tilecast backups, are about as large as the media. Keep at least one copy somewhere else as well.",
          default: 2,
          min: 0,
          max: 60,
          step: 1,
          integer: true,
        },
        {
          kind: "number",
          id: "system",
          label: "Operating system and software",
          unit: "GB",
          default: 20,
          min: 0,
          max: 1000,
          step: 1,
        },
        {
          kind: "number",
          id: "freeSpace",
          label: "Free space to keep",
          help: "Room for uploads, processing, and creating backups.",
          unit: "%",
          default: 25,
          min: 0,
          max: 80,
          step: 1,
        },
      ],
    },
    {
      title: "Player",
      fields: [
        {
          kind: "number",
          id: "playerShare",
          label: "Share of the library on the busiest screen",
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
    const imagesMb = num(values, "images") * num(values, "imageSize");
    const videosMb =
      (num(values, "videos") *
        num(values, "videoMinutes") *
        60 *
        num(values, "videoBitrate")) /
      8;
    const libraryMb = imagesMb + videosMb;
    const growth = 1 + num(values, "growth") / 100;
    const convertedMb =
      videosMb * (CONVERTED_SHARE[values.converted as string] ?? 1);
    const mediaMb = (libraryMb + convertedMb) * growth;
    const backupsMb = mediaMb * num(values, "backups");
    const systemMb = num(values, "system") * 1000;
    const usedMb = mediaMb + backupsMb + systemMb;
    const freeShare = num(values, "freeSpace") / 100;
    const diskMb = usedMb / (1 - freeShare);
    const freeMb = diskMb - usedMb;
    const playerContentMb =
      libraryMb * growth * (num(values, "playerShare") / 100);
    // While a presentation changes, old and new files can be on the Player
    // at the same time.
    const playerMb = playerContentMb * 2;

    const notes: Note[] = [
      {
        tone: "info",
        text: "Sizes use decimal units: 1 GB is 1000 MB. Operating systems often show binary units, so a 500 GB disk appears as about 465 GB. Database records and thumbnails are usually small next to the media.",
      },
    ];
    if (num(values, "backups") > 0) {
      notes.push({
        tone: "info",
        text: "Backups on the server's own disk protect against mistakes, not against losing the disk. Copy at least one backup to other storage.",
      });
    }

    return {
      headline: [
        { label: "Server disk to plan for", value: formatData(diskMb) },
        {
          label: "Media library today",
          value: formatData(libraryMb),
          detail: "Original uploads",
        },
        {
          label: "Free space on the busiest Player",
          value: formatData(playerMb),
          detail: "Its content twice, for updates",
        },
      ],
      sections: [
        {
          title: "Server disk",
          table: {
            caption: "Disk space after the planned growth.",
            columns: ["Use", "Size"],
            rows: [
              ["Original media", formatData(libraryMb * growth)],
              ["Playback copies", formatData(convertedMb * growth)],
              ["Backups on this disk", formatData(backupsMb)],
              ["Operating system and software", formatData(systemMb)],
              ["Free space", formatData(freeMb)],
            ],
            total: ["Total", formatData(diskMb)],
          },
        },
        {
          title: "Media library",
          metrics: [
            { label: "Images", value: formatData(imagesMb) },
            { label: "Videos", value: formatData(videosMb) },
            {
              label: "Content on the busiest Player",
              value: formatData(playerContentMb),
            },
          ],
        },
      ],
      notes,
    };
  },
};
