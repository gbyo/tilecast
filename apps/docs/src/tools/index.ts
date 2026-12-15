import { bandwidth } from "./bandwidth.ts";
import { cost } from "./cost.ts";
import { fontSize } from "./font-size.ts";
import type { Tool } from "./model.ts";
import { screenSize } from "./screen-size.ts";
import { storage } from "./storage.ts";
import { videoWall } from "./video-wall.ts";

export const TOOLS: Record<string, Tool> = Object.fromEntries(
  [cost, bandwidth, storage, screenSize, videoWall, fontSize].map((tool) => [
    tool.id,
    tool,
  ]),
);
