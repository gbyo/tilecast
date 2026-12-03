// Addresses and the setup code shared by the accessibility suite's Server,
// Studio preview, and tests. The code is a test value for a disposable
// local installation.
export const serverPort = Number(
  process.env.TILECAST_A11Y_SERVER_PORT ?? 18093,
);
export const studioPort = Number(process.env.TILECAST_A11Y_STUDIO_PORT ?? 4175);
export const studioOrigin = `http://127.0.0.1:${studioPort}`;
export const setupCode = "A11Y-TEST-CODE";
