import { readFile, writeFile } from "node:fs/promises";
import { selectDownloads } from "./download-releases.mjs";
import { managedStatus } from "../src/managed/status.mjs";

const headers = {
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "tilecast-docs",
};
if (process.env.GH_TOKEN)
  headers.Authorization = `Bearer ${process.env.GH_TOKEN}`;
const releases = [];
for (let page = 1; page <= 10; page++) {
  const response = await fetch(
    `https://api.github.com/repos/gbyo/tilecast/releases?per_page=100&page=${page}`,
    {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    },
  );
  if (!response.ok)
    throw new Error(`GitHub release listing: HTTP ${response.status}`);
  const batch = await response.json();
  if (!Array.isArray(batch)) throw new Error("Invalid GitHub release listing");
  releases.push(...batch);
  if (batch.length < 100) break;
  if (page === 10) throw new Error("Release listing exceeded pagination limit");
}
const readiness = JSON.parse(
  await readFile(
    new URL("../../../deploy/managed/readiness.json", import.meta.url),
    "utf8",
  ),
);
const status = managedStatus(readiness);
const catalog = selectDownloads(releases, status.launch?.version);
await writeFile(
  new URL("../src/downloads.json", import.meta.url),
  JSON.stringify(catalog, null, 2) + "\n",
);
console.log(
  `Download catalog: ${catalog.stable.tag}, beta: ${catalog.beta?.tag ?? "none"}, managed: ${catalog.managed?.tag ?? "none"}`,
);
