// @ts-check
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const source = new URL("../../CHANGELOG.md", import.meta.url);

/** Split the canonical repository history into independently addressable pages. */
/** @param {string} markdown */
export function parseChangelog(markdown) {
  const sections = markdown.replace(/\r\n/g, "\n").split(/^## /m).slice(1);
  const ids = new Set();
  return sections.flatMap((section) => {
    const newline = section.indexOf("\n");
    const heading = section.slice(0, newline).trim();
    if (heading === "How to read this file" || heading === "Release lines")
      return [];
    const release =
      /^(\d+\.\d+\.\d+(?:-beta\.\d+)?) \((\d{4}-\d{2}-\d{2})\)$/.exec(heading);
    const history = /^(\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2}) - (.+)$/.exec(
      heading,
    );
    if (!release && !history)
      throw new Error(`Invalid changelog heading: ${heading}`);
    const id = release ? release[1] : `history-${history?.[1]}`;
    const date = release?.[2] ?? history?.[2];
    const startDate = history?.[1];
    if (!id || !date || ids.has(id) || (startDate && startDate > date))
      throw new Error(`Invalid or duplicate changelog entry: ${heading}`);
    for (const value of [date, startDate].filter(Boolean)) {
      if (
        !value ||
        !Number.isFinite(Date.parse(value)) ||
        new Date(value).toISOString().slice(0, 10) !== value
      )
        throw new Error(`Invalid changelog date: ${value}`);
    }
    ids.add(id);
    const body = section
      .slice(newline + 1)
      .trim()
      .replace(/^### /gm, "## ");
    if (!body) throw new Error(`Empty changelog entry: ${heading}`);
    const search = body
      .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, "$1")
      .replace(/[*`#]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return [
      {
        id,
        title: release ? `Tilecast ${id}` : (history?.[3] ?? heading),
        date,
        ...(startDate ? { startDate } : {}),
        channel: /** @type {"stable" | "beta" | "history"} */ (
          release ? (id.includes("-beta.") ? "beta" : "stable") : "history"
        ),
        pullRequests: new Set(
          [
            ...body.matchAll(
              /https:\/\/github\.com\/gbyo\/tilecast\/pull\/(\d+)/g,
            ),
          ].map((match) => match[1]),
        ).size,
        body,
        search,
      },
    ];
  });
}

/** Use Astro's Markdown renderer, rather than maintaining a second HTML renderer. */
export function changelogLoader() {
  return /** @type {import("astro/loaders").Loader} */ ({
    name: "tilecast-changelog",
    async load({ store, parseData, renderMarkdown, generateDigest, watcher }) {
      async function refresh() {
        const entries = parseChangelog(readFileSync(source, "utf8"));
        const next = await Promise.all(
          entries.map(async ({ id, body, ...metadata }) => ({
            id,
            data: await parseData({ id, data: metadata }),
            body,
            rendered: await renderMarkdown(body, { fileURL: source }),
            digest: generateDigest({ ...metadata, body }),
          })),
        );
        store.clear();
        for (const entry of next) store.set(entry);
      }
      await refresh();
      if (watcher) {
        const path = fileURLToPath(source);
        watcher.add(path);
        watcher.on("change", async (changed) => {
          if (changed === path) await refresh();
        });
      }
    },
  });
}
