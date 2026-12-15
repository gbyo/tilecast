import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseChangelog } from "../changelog.mjs";

test("canonical changelog contains every coordinated release and developmental period", () => {
  const markdown = readFileSync(
    new URL("../../../CHANGELOG.md", import.meta.url),
    "utf8",
  );
  const entries = parseChangelog(markdown);
  const versions = entries
    .filter((entry) => entry.channel !== "history")
    .map((entry) => entry.id);
  for (const version of [
    "1.0.0",
    "1.1.3",
    "1.3.1",
    "1.4.0",
    "1.5.0",
    "1.6.0",
    "0.26.0-beta.3",
    "0.26.0-beta.4",
    "0.26.0-beta.6",
    "0.27.0-beta.1",
    "0.27.0-beta.2",
    "0.27.0-beta.3",
    "0.27.0-beta.6",
  ]) {
    assert.ok(versions.includes(version), `Missing release ${version}`);
  }
  assert.ok(entries.some((entry) => entry.id === "history-2026-07-11"));
  assert.ok(entries.every((entry) => entry.body && entry.search));
  assert.ok(entries.every((entry) => !entry.body.includes("\n### ")));
  const stable = entries.find((entry) => entry.id === "1.6.0");
  assert.equal(stable.date, "2026-12-06");
  assert.ok(stable.body.includes("## Upgrade notes"));
  assert.ok(stable.search.includes("ML-DSA-65"));
  assert.ok(stable.pullRequests > 50);
});

test("parses versions, history, and markdown without duplicating links in search", () => {
  const entries = parseChangelog(
    "# Changelog\r\n\r\n## 2.0.0-beta.1 (2027-01-01)\r\n\r\n### Fixes\r\n\r\n- Fixed X ([#123](https://github.com/gbyo/tilecast/pull/123)).\r\n\r\n## 2026-12-01 to 2026-12-31 - History\r\n\r\nEarlier work",
  );
  assert.equal(entries[0].channel, "beta");
  assert.match(entries[0].body, /^## Fixes/);
  assert.equal(entries[0].pullRequests, 1);
  assert.doesNotMatch(entries[0].search, /https:/);
  assert.equal(entries[1].id, "history-2026-12-01");
  assert.equal(entries[1].startDate, "2026-12-01");
});

test("rejects duplicates, malformed headings, dates, and empty content", () => {
  const entry = "## 2.0.0 (2027-01-01)\n\nChanges";
  assert.throws(() => parseChangelog(`${entry}\n\n${entry}`), /duplicate/);
  assert.throws(
    () => parseChangelog("## Something else\n\nChanges"),
    /heading/,
  );
  assert.throws(
    () => parseChangelog("## 2.0.0 (2027-02-31)\n\nChanges"),
    /date/,
  );
  assert.throws(() => parseChangelog("## 2.0.0 (2027-01-01)\n"), /Empty/);
});
