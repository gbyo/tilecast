import { devices } from "@playwright/test";

// TC_BROWSER_CHANNELS=chrome,msedge keeps branded evidence separate from Chromium.
export const browsers = [
  { name: "chromium", use: { ...devices["Desktop Chrome"] } },
  ...(process.env.TC_BROWSER_CHANNELS ?? "")
    .split(",")
    .filter(Boolean)
    .map((channel) => ({
      name: channel,
      use: { ...devices["Desktop Chrome"], channel },
    })),
];
