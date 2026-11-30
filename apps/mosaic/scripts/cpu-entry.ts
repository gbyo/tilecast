// CPU estimate for one cron slice. workerd's clock does not advance during
// execution, so the per-slice CPU is measured here in Node on the same code.
import { contribute, emptyAggregate } from "../src/aggregate";
import { buildPublished } from "../src/statistics";

declare const process: { argv: string[]; hrtime: { bigint(): bigint } };

function timeIt(label: string, iterations: number, work: () => void) {
  for (let i = 0; i < 20; i += 1) work();
  const start = process.hrtime.bigint();
  for (let i = 0; i < iterations; i += 1) work();
  const perRun = Number(process.hrtime.bigint() - start) / iterations / 1e6;
  console.log(`${label}: ${perRun.toFixed(2)} ms`);
}

const snapshot = JSON.stringify({
  installation: {
    server: {
      version: "0.27.0",
      channel: "stable",
      os: "linux",
      architecture: "amd64",
      cpus: "3-4",
      memory: "4-8",
      databaseMajor: 16,
      age: "30-90d",
    },
    screens: {
      registered: 12,
      active1d: 11,
      active7d: 12,
      active30d: 12,
      groups: 2,
      size: "6-20",
    },
    players: {
      families: { edge: 8, android: 4 },
      versions: [
        { family: "edge", version: "0.27.0", screens: 8 },
        { family: "android", version: "0.26.1", screens: 4 },
      ],
      resolutions: { "1920-2559": 12 },
      capabilities: { "display.power": 6 },
    },
  },
  features: {
    content: {
      layouts: 8,
      playlists: 12,
      assets: { image: 220, video: 18, widget: 9 },
      mediaSizes: [100, 50, 10, 1, 0],
      videoCodecs: { h264: 17, hevc: 1 },
      schedules: { weekly: 4 },
    },
    widgets: { clock: 3, weather: 2, ticker: 1 },
    dataSources: { rss: 2, weather: 1 },
    usage: {
      commands: { playback: 3 },
      publications: 5,
      liveView: 1,
      takeovers: 0,
      proofOfPlay: 12,
      updateDeployments: 0,
    },
  },
});
const window = JSON.stringify({
  coverage: { screens: 12, partial: false },
  playback: [
    {
      family: "edge",
      version: "0.27.0",
      screens: 8,
      observed: 691200,
      healthy: 690000,
      stalled: 1200,
      black: 0,
      droppedFrames: 120,
      jankFrames: 900,
      rendererCrashes: 0,
      events: { "connection.lost": 2 },
    },
  ],
  connectivity: {
    connected: 1036800,
    disconnected: 60,
    requests: 10368,
    roundTrip: [2000, 800, 8, 0, 0, 0],
    dns: [2500, 30, 8, 0, 0, 0],
  },
  cache: { hits: 1200, misses: 4, downloadedMiB: 800 },
  devices: [
    {
      family: "edge",
      screens: 8,
      rendererReporting: 8,
      safeMode: 0,
      rendererRestarted: 0,
      unexpectedReboots: 0,
      thermal: { nominal: 691200 },
      networkLinks: { ethernet: 8 },
      decoderPaths: { hardware: 8 },
      refreshRates: { "50-61": 8 },
      shutdownReasons: { clean: 8 },
      startupFirstFrame: [0, 8, 0, 0, 0, 0],
    },
  ],
  updates: [
    {
      family: "edge",
      target: "0.27.0",
      channel: "stable",
      outcomes: { succeeded: 8 },
    },
  ],
});

const snapshotBatch = Number(process.argv[2] ?? 100);
const windowBatch = Number(process.argv[3] ?? 200);
let partial = JSON.stringify({
  snapshot: emptyAggregate(),
  reliability: emptyAggregate(),
});

timeIt(
  `snapshot slice (${snapshotBatch} installations, parse + merge + save)`,
  200,
  () => {
    const state = JSON.parse(partial);
    for (let i = 0; i < snapshotBatch; i += 1) {
      const sections = JSON.parse(snapshot);
      contribute(state.snapshot, "installation", sections.installation, [
        "installation",
        "features",
      ]);
      contribute(
        state.snapshot,
        "features",
        sections.features,
        ["installation", "features"],
        false,
      );
    }
    partial = JSON.stringify(state);
  },
);
timeIt(
  `window slice (${windowBatch} windows, parse + merge + save)`,
  200,
  () => {
    const state = JSON.parse(partial);
    for (let i = 0; i < windowBatch; i += 1)
      contribute(state.reliability, "reliability", JSON.parse(window), [
        "reliability",
      ]);
    partial = JSON.stringify(state);
  },
);
timeIt("finalize (build published statistics)", 200, () => {
  const state = JSON.parse(partial);
  buildPublished({
    day: 20000,
    snapshot: state.snapshot,
    reliability: state.reliability,
    history: [],
    k: 10,
    activeWithinDays: 7,
    now: new Date(),
  });
});
